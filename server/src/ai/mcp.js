// MCP server (Model Context Protocol, Streamable HTTP transport, stateless): JSON-RPC 2.0
// over POST /api/mcp, answered with application/json. Outside agents get in two ways:
//   - a person connects Claude, ChatGPT or another MCP client and signs in (docs/ai/connectors.md):
//     the tools are that person's role, narrowed to the access they chose, audited as an agent;
//   - a company API key: the tools are limited to the key's scopes, audited as the key.
// Two protocol eras share the tools: the initialize handshake (2025-11-25 and older) and the
// 2026-07-28 transport, where every request says its version and there is no handshake.
//
// To add a tool: push it in mcpTools() with one of the HINTS and a scope, and handle its name in callTool().
//
// Agents can read, search, create and update records, run the CEC calculators and draft
// estimates. They cannot delete, record payments, change settings, send anything or move a
// document out of draft: those need a person in the app.
import { COLLECTIONS, AUDIT_COLLECTION, collectionDef, filterFields } from '../collections.js';
import { canRead, canWrite } from '../auth/access.js';
import { ApiError } from '../errors.js';
import { appendAudit } from '../services/audit.js';
import { loadMoneyAccess } from '../services/records.js';
import { sha256 } from '../lib/crypto.js';
import { SCOPE_READ, SCOPE_WRITE } from '../connectors/oauth.js';
import { CEC_TOOLS } from './tools/cec.js';
import { PARTS_TOOLS, canUseParts } from './tools/parts.js';
import { LINE_SCHEMA, proposeEstimate } from './drafts.js';
import { compact, readRecord, searchRecords, summarize } from './data.js';
import { validateInput } from './validate.js';
import { TREATMENTS } from '../../../electrical-app/js/lib/tax.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = PROTOCOL_VERSIONS[0];
/** The version without a handshake: each request carries its version, method and tool name in headers too. */
export const MODERN_VERSION = '2026-07-28';
export const SUPPORTED_VERSIONS = [MODERN_VERSION, ...PROTOCOL_VERSIONS];
const META = 'io.modelcontextprotocol/';
const TOOLS_TTL_MS = 5 * 60_000;

/** Collections agents never write, whatever the key's scopes. */
export const AGENT_READ_ONLY = new Set(['payments', 'settings', AUDIT_COLLECTION, 'auditLog']);
/** Statuses an agent may set; anything else is a person's decision. */
const AGENT_STATUS = { estimates: ['draft'], invoices: ['draft'], outbox: ['draft'] };

/**
 * What a connected app may read but not write: what a person does with their own hand, company rules and
 * payroll, and follow-up sequences (enrolling a lead queues its emails and texts, and an app never sends).
 */
const PERSON_ONLY = new Set(['signatures', 'flhas', 'toolboxTalks', 'locationConsents', 'locationPoints', 'rules', 'payrollRuns', 'sequences', 'enrolments']);
/** Also for a connected app: a refused ticket emails its written notice by itself. */
const CONNECTOR_STATUS = { ...AGENT_STATUS, fieldTickets: ['draft'] };
const statusRules = (p) => (p?.kind === 'connector' ? CONNECTOR_STATUS : AGENT_STATUS);

/**
 * Tool annotations. Every tool states all of them: the Claude and ChatGPT directories check, and the
 * client decides from them when to ask the person first. Nothing here reaches outside Fishtape.
 */
export const HINTS = {
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  /** adds something, never changes what is there */
  create: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  /** overwrites stored values */
  change: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603, headerMismatch: -32020, unsupportedVersion: -32022 };

const idString = { type: 'string', minLength: 1, maxLength: 128 };
const json = (v) => JSON.stringify(v, null, 1);

/** Agent policy on top of the key's scopes. Returns an error message or null. */
export function agentWriteRule(coll, existing, next, p = null) {
  if (AGENT_READ_ONLY.has(coll)) return `Agents cannot change ${coll}. A person does that in the app.`;
  const allowed = statusRules(p)[coll];
  if (allowed && next && 'status' in next) {
    const before = existing?.status ?? null;
    if (next.status !== before && !allowed.includes(next.status)) {
      return `Agents can only keep ${coll} in ${allowed.join(' or ')}; a person sends or finalises it in the app.`;
    }
  }
  if (allowed && existing && existing.status && !allowed.includes(existing.status)) {
    return `This ${coll.replace(/s$/, '')} is ${existing.status}; only a person can change it now.`;
  }
  return null;
}

export const agentReadable = (p, c) => c !== AUDIT_COLLECTION && canRead(p, c);
export const agentWritable = (p, c) => !AGENT_READ_ONLY.has(c) && !(p.kind === 'connector' && PERSON_ONLY.has(c)) && canWrite(p, c);
function readable(p) { return COLLECTIONS.filter((c) => agentReadable(p, c)); }
function writable(p) { return COLLECTIONS.filter((c) => agentWritable(p, c)); }

/** Which person and company a connection is for: lets ChatGPT and Claude label several connections. */
function profileOf(p) {
  return {
    // Opaque and stable: the same person in the same company, across reconnections.
    id: `prf_${sha256(`fishtape-profile:${p.tenantId}:${p.userId}`).toString('base64url').slice(0, 32)}`,
    ...(p.person.name ? { name: p.person.name } : {}), email: p.person.email, nickname: p.person.company,
  };
}

/** The tools this key or connection may use, with collection enums narrowed to what it can reach. */
export function mcpTools(p) {
  const r = readable(p);
  const w = writable(p);
  const tools = [];
  if (r.length) {
    tools.push({
      name: 'list_records',
      title: 'List records',
      description: `List one collection, newest first, with optional exact filters (record ids, statuses, numbers). Collections you can read: ${r.join(', ')}. Money is integer cents (CAD), lengths metres, dates YYYY-MM-DD.`,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['collection'],
        properties: {
          collection: { type: 'string', enum: r },
          filters: { type: 'object', additionalProperties: { type: 'string', maxLength: 128 }, description: 'Exact-match filters, e.g. { "status": "sent" } or { "jobId": "..." }. Fields per collection are in the API docs (/api/v1/openapi.json).' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
          cursor: { type: 'string', maxLength: 1000 },
        },
      },
      annotations: HINTS.read,
      scope: 'read',
    });
    tools.push({
      name: 'search_records',
      title: 'Search records',
      description: 'Find records in one collection by words in names, titles, numbers, SKUs, addresses and emails. Returns short summaries with ids.',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['collection', 'query'],
        properties: { collection: { type: 'string', enum: r }, query: { type: 'string', minLength: 1, maxLength: 100 }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 } },
      },
      annotations: HINTS.read,
      scope: 'read',
    });
    tools.push({
      name: 'get_record',
      title: 'Get a record',
      description: 'Get one record by collection and id, with its version (send the version back to update_record).',
      inputSchema: { type: 'object', additionalProperties: false, required: ['collection', 'id'], properties: { collection: { type: 'string', enum: r }, id: idString } },
      annotations: HINTS.read,
      scope: 'read',
    });
  }
  if (w.length) {
    tools.push({
      name: 'create_record',
      title: 'Create a record',
      description: `Create a record. Collections you can write: ${w.join(', ')}. Estimates, invoices and outbox messages are created as drafts; a person sends them from the app. Validated against the collection's JSON Schema.`,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['collection', 'record'],
        properties: { collection: { type: 'string', enum: w }, record: { type: 'object', description: 'The record body; id optional.' } },
      },
      annotations: HINTS.create,
      scope: 'write',
    });
    tools.push({
      name: 'update_record',
      title: 'Update a record',
      description: 'Shallow-merge fields into a record. Pass ifVersion (from get_record) to fail instead of overwriting someone else\'s change. Agents cannot change status beyond draft or delete records.',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['collection', 'id', 'patch'],
        properties: { collection: { type: 'string', enum: w }, id: idString, patch: { type: 'object' }, ifVersion: { type: 'integer', minimum: 1 } },
      },
      annotations: HINTS.change,
      scope: 'write',
    });
  }
  if (canWrite(p, 'estimates') && canRead(p, 'items')) {
    tools.push({
      name: 'draft_estimate',
      title: 'Draft estimate lines',
      description: 'Propose estimate lines for a person to review in the app: a new draft estimate or lines added to an existing one. Price-book items are priced from the price book, labour lines from the company labour rate; tax follows the company\'s province. Returns the proposal and a draft id; nothing changes until a person accepts it.',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['lines'],
        properties: {
          estimateId: idString, title: { type: 'string', maxLength: 200 }, clientId: idString, jobId: idString,
          notes: { type: 'string', maxLength: 5000 }, treatment: { type: 'string', enum: Object.keys(TREATMENTS) },
          lines: { type: 'array', minItems: 1, maxItems: 200, items: LINE_SCHEMA },
        },
      },
      annotations: HINTS.create,
      scope: 'draft',
    });
  }
  if (canUseParts(p)) for (const t of PARTS_TOOLS) if (t.name !== 'job_parts' || canRead(p, 'jobs')) tools.push({ name: t.name, title: t.title, description: t.description, inputSchema: t.input_schema, annotations: HINTS.read, scope: 'read', records: t.run });
  for (const t of CEC_TOOLS) {
    tools.push({ name: t.name, title: t.name.replace(/^cec_/, 'CEC ').replace(/_/g, ' '), description: t.description, inputSchema: t.input_schema, annotations: HINTS.read, scope: 'none', run: t.run });
  }
  if (p.kind === 'connector') {
    tools.push({
      name: 'get_profile',
      title: 'Who is connected',
      description: 'The person and company this connection is signed in as.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      outputSchema: {
        type: 'object', additionalProperties: false, required: ['id'],
        properties: { id: { type: 'string', minLength: 1 }, name: { type: 'string' }, email: { type: 'string' }, nickname: { type: 'string', description: 'The company' } },
      },
      annotations: HINTS.read,
      scope: 'none',
      meta: { 'openai/profile': true },
      run: () => profileOf(p),
    });
  }
  return tools.sort((a, b) => (a.name < b.name ? -1 : 1));
}

const needsWrite = (t) => t.scope === 'write' || t.scope === 'draft';

/** A tool as clients see it. Connected apps also get the sign-in each tool needs (ChatGPT reads it). */
function publicTool(p, t) {
  const out = { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}), annotations: t.annotations };
  if (p.kind !== 'connector') return out;
  const securitySchemes = [{ type: 'oauth2', scopes: needsWrite(t) ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ] }];
  return { ...out, securitySchemes, _meta: { ...(t.meta || {}), securitySchemes } };
}

/** The value of an Mcp-Name header: plain, or base64 when the name isn't plain ASCII. */
function headerValue(v) {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(String(v ?? ''));
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : v;
}

/**
 * @param {{ db: import('../db.js').Db, records: object, config: object }} deps
 */
export function createMcp({ db, records, config }) {
  async function callTool(p, tool, args, who) {
    const ctx = { tenantId: p.tenantId, userId: p.userId || null };
    // A foreman sees prices only when the company allows it: ask once, before any record is read.
    if (p.kind === 'connector') await db.withTenant(ctx, (tx) => loadMoneyAccess(tx, p));
    switch (tool.name) {
      case 'list_records': {
        const def = collectionDef(args.collection);
        const allowed = new Set(filterFields(def));
        const filters = Object.fromEntries(Object.entries(args.filters || {}).filter(([k]) => allowed.has(k)));
        const out = await db.withTenant(ctx, (tx) => records.listRecords(tx, p, args.collection, { limit: args.limit, cursor: args.cursor, filters }));
        return { collection: args.collection, records: compact(out.data), cursor: out.cursor, more: out.more };
      }
      case 'search_records': {
        const rows = await db.withTenant(ctx, (tx) => searchRecords(tx, p, args.collection, { query: args.query, limit: args.limit }));
        return { collection: args.collection, count: rows.length, records: rows.map((r) => summarize(args.collection, r)) };
      }
      case 'get_record':
        return { collection: args.collection, record: compact(await db.withTenant(ctx, (tx) => readRecord(tx, p, args.collection, args.id))) };
      case 'create_record': {
        const body = { ...args.record };
        if (statusRules(p)[args.collection] && body.status == null) body.status = 'draft';
        const rule = agentWriteRule(args.collection, null, body, p);
        if (rule) throw new ApiError(403, 'forbidden', rule);
        const rec = await db.withTenant(ctx, (tx) => records.createRecord(tx, p, args.collection, body, who), { write: true });
        return { collection: args.collection, record: compact(rec) };
      }
      case 'update_record': {
        const rec = await db.withTenant(ctx, async (tx) => {
          const cur = await readRecord(tx, p, args.collection, args.id);
          const rule = agentWriteRule(args.collection, cur, { ...cur, ...args.patch }, p);
          if (rule) throw new ApiError(403, 'forbidden', rule);
          return records.patchRecord(tx, p, args.collection, args.id, args.patch, { ifVersion: args.ifVersion ?? null }, who);
        }, { write: true });
        return { collection: args.collection, record: compact(rec) };
      }
      case 'draft_estimate':
        return db.withTenant(ctx, (tx) => proposeEstimate(tx, p, args, who), { write: true });
      default:
        if (tool.records) return tool.records({ tenant: (fn) => db.withTenant(ctx, fn), principal: p }, args);
        if (tool.run) return tool.run({ context: {} }, args);
        throw new ApiError(400, 'bad_request', 'Unknown tool.');
    }
  }

  async function audit(p, request, name, ok, extra = {}) {
    await db.withTenant({ tenantId: p.tenantId }, (tx) => appendAudit(tx, tx.tenantId, {
      actor: p.actor, action: 'mcp.tool_call', collection: extra.collection || null, recordId: extra.id || null,
      summary: `${name}${ok ? '' : ' (refused)'}`, meta: { via: 'mcp', tool: name, ok }, request,
    }), { write: true });
  }

  const serverInfo = { name: 'fishtape', title: 'Fishtape', version: config.version };
  const CAPABILITIES = { tools: { listChanged: false } };
  const INSTRUCTIONS = 'Fishtape is job-management software for a Canadian electrical contractor. The tools work on one company\'s data, within the access of the person or API key that connected. Money is integer cents (CAD); lengths are metres. Records can be read, searched, created and updated, CEC 2024 calculators run and estimates drafted; a person approves drafts, sends documents and deletes records in the app. CEC results are advisory: verify with the authority having jurisdiction.';

  /** One JSON-RPC request -> result or error object. */
  async function handle(p, msg, request) {
    const { method } = msg;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    switch (method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
        return {
          protocolVersion: asked && PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST,
          capabilities: CAPABILITIES,
          serverInfo,
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: mcpTools(p).map((t) => publicTool(p, t)) };
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        const tool = mcpTools(p).find((t) => t.name === name);
        if (!tool) {
          await audit(p, request, name.slice(0, 60) || '(none)', false);
          // The person's role allows it but the connection is read only: say which access is missing, so the
          // app can ask the person again (MCP authorization, "insufficient_scope").
          if (p.kind === 'connector' && !p.scopes.includes('*:write') && mcpTools({ ...p, scopes: ['*:write'] }).some((t) => t.name === name && needsWrite(t))) {
            return { insufficientScope: true, rpcError: { code: RPC.invalidRequest, message: 'This connection is read only. Connect again and choose "Read and write" to make changes.' } };
          }
          return { rpcError: { code: RPC.invalidParams, message: `Unknown tool or not allowed here: ${name.slice(0, 60)}` } };
        }
        const args = params.arguments && typeof params.arguments === 'object' ? structuredClone(params.arguments) : {};
        const bad = validateInput(tool.inputSchema, args);
        if (bad) {
          await audit(p, request, name, false);
          return { content: [{ type: 'text', text: bad }], isError: true };
        }
        try {
          const out = await callTool(p, tool, args, { actor: p.actor, request: { ...request }, conversationId: null });
          const isError = Boolean(out?.error);
          await audit(p, request, name, !isError, { collection: args.collection, id: args.id || out?.record?.id || out?.id });
          return { content: [{ type: 'text', text: json(out) }], structuredContent: out, ...(isError ? { isError: true } : {}) };
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          await audit(p, request, name, false, { collection: args.collection, id: args.id });
          return { content: [{ type: 'text', text: `${e.code}: ${e.message}` }], isError: true };
        }
      }
      default:
        return { rpcError: { code: RPC.methodNotFound, message: `Method not found: ${String(method).slice(0, 60)}` } };
    }
  }

  /** A request in the 2026-07-28 transport: one message, version and method repeated in headers. */
  async function postModern(p, msg, request, headers) {
    const id = msg?.id ?? null;
    const refuse = (status, code, message, data) => ({ status, body: { jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } } });
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return refuse(400, RPC.invalidRequest, 'Send one JSON-RPC 2.0 message.');
    if (headers['mcp-method'] !== msg.method) return refuse(400, RPC.headerMismatch, 'The Mcp-Method header must match the method.');
    if (msg.method === 'tools/call' && headerValue(headers['mcp-name']) !== msg.params?.name) return refuse(400, RPC.headerMismatch, 'The Mcp-Name header must match the tool name.');
    if (msg.id === undefined || msg.id === null) return { status: 202 };
    const meta = msg.params?._meta;
    if (meta?.[`${META}protocolVersion`] === undefined) return refuse(400, RPC.invalidParams, `Missing _meta["${META}protocolVersion"].`);
    const caps = meta[`${META}clientCapabilities`];
    if (!caps || typeof caps !== 'object') return refuse(400, RPC.invalidParams, `Missing _meta["${META}clientCapabilities"].`);

    const about = { [`${META}serverInfo`]: serverInfo };
    let result;
    if (msg.method === 'server/discover') {
      result = { supportedVersions: SUPPORTED_VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ttlMs: TOOLS_TTL_MS, cacheScope: 'private' };
    } else if (msg.method === 'tools/list' || msg.method === 'tools/call') {
      result = await handle(p, msg, request);
      if (result.rpcError) return { ...refuse(result.insufficientScope ? 403 : 400, result.rpcError.code, result.rpcError.message), insufficientScope: result.insufficientScope };
      if (msg.method === 'tools/list') result = { ...result, ttlMs: TOOLS_TTL_MS, cacheScope: 'private' };
    } else return refuse(404, RPC.methodNotFound, `Method not found: ${msg.method.slice(0, 60)}`);
    return { status: 200, body: { jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...(result._meta || {}), ...about } } } };
  }

  /**
   * A POST body: one JSON-RPC message or (protocol 2025-03-26) a batch.
   * @param {object} [headers] the request's headers: the protocol version, and for 2026-07-28 the method and tool name
   * @returns {Promise<{ status: number, body?: unknown, insufficientScope?: boolean }>}
   */
  async function post(p, body, request, headers = {}) {
    const inHeader = headers['mcp-protocol-version'];
    const inBody = Array.isArray(body) ? undefined : body?.params?._meta?.[`${META}protocolVersion`];
    const error = (code, message, data) => ({ status: 400, body: { jsonrpc: '2.0', id: body?.id ?? null, error: { code, message, ...(data ? { data } : {}) } } });
    if (inBody !== undefined && inBody !== inHeader) return error(RPC.headerMismatch, 'The MCP-Protocol-Version header must match the version in _meta.');
    if (inHeader !== undefined && !SUPPORTED_VERSIONS.includes(inHeader)) {
      return error(RPC.unsupportedVersion, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: String(inHeader).slice(0, 40) });
    }
    if (inHeader === MODERN_VERSION) {
      try { return await postModern(p, body, request, headers); } catch (e) {
        if (e instanceof ApiError && e.statusCode === 403 && e.code === 'feature_not_in_plan') throw e;
        return { status: 500, body: { jsonrpc: '2.0', id: body?.id ?? null, error: { code: RPC.internal, message: 'Internal error.' } } };
      }
    }

    let insufficientScope = false;
    const batch = Array.isArray(body);
    const msgs = batch ? body : [body];
    if (!msgs.length) return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: RPC.invalidRequest, message: 'Empty batch.' } } };
    const out = [];
    for (const m of msgs) {
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') { out.push({ jsonrpc: '2.0', id: m?.id ?? null, error: { code: RPC.invalidRequest, message: 'Not a JSON-RPC 2.0 message.' } }); continue; }
      const isRequest = typeof m.method === 'string' && m.id !== undefined && m.id !== null;
      if (!isRequest) continue; // notifications (e.g. notifications/initialized) and client responses get no reply
      try {
        const r = await handle(p, m, request);
        if (r?.insufficientScope) insufficientScope = true;
        out.push(r?.rpcError ? { jsonrpc: '2.0', id: m.id, error: r.rpcError } : { jsonrpc: '2.0', id: m.id, result: r });
      } catch (e) {
        if (e instanceof ApiError && e.statusCode === 403 && e.code === 'feature_not_in_plan') throw e;
        out.push({ jsonrpc: '2.0', id: m.id, error: { code: RPC.internal, message: 'Internal error.' } });
      }
    }
    if (!out.length) return { status: 202 };
    if (insufficientScope && !batch) return { status: 403, body: out[0], insufficientScope };
    return { status: 200, body: batch ? out : out[0] };
  }

  return { post, handle };
}
