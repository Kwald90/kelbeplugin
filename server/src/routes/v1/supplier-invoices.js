// /api/v1/supplier-invoices: supplier invoices from files, scans and a watched folder
// (docs/office/supplier-invoices.md). The list, one invoice, its files and "take it off the list" are the
// ones emailed invoices use (routes/v1/supplier-mail.js); these are the parts email does not need.
//   POST   /api/v1/supplier-invoices                    one file (raw body; X-File-Name, X-Source: upload | scan)
//   PUT    /api/v1/supplier-invoices/:id/reading        a person's corrected reading
//   DELETE /api/v1/supplier-invoices/:id/reading        throw the corrections away, read the file again
//   POST   /api/v1/supplier-invoices/:id/layout         { signature, columns, vendorId? }: which column is which, remembered
//   POST   /api/v1/supplier-invoices/:id/read-ai        read it with the company's own AI account
//   POST   /api/v1/supplier-invoices/:id/file           { jobId?, vendorId?, force? }: file it as a bill
//   POST   /api/v1/supplier-invoices/:id/restore        put one that was taken off the list back
//   GET    /api/v1/supplier-invoices/files[/:id]        the files people added; the invoices of one
//   POST   /api/v1/supplier-invoices/files/:id/remove   take a whole file out (filed ones are voided)
//   POST   /api/v1/supplier-invoices/files/:id/restore  put what was taken out of it back on the list
//   POST   /api/v1/supplier-invoices/remove             { ids }: take these out
//   GET    /api/v1/supplier-invoices/setup              AI accounts connected, folder keys, remembered layouts
//   GET    /api/v1/supplier-invoices/rate?date=         the Bank of Canada's US dollar rate for a day
//   DELETE /api/v1/supplier-invoices/layouts            { signature }: forget one
//   POST   /api/v1/supplier-invoices/folder-keys        a key for the folder helper (owner, admin); shown once
//   DELETE /api/v1/supplier-invoices/folder-keys/:id    stop it (owner, admin)
//   POST   /api/v1/supplier-invoices/folder             one file from the helper: Authorization: Bearer ftf_…
// Office only (the invoices permission) in a signed-in session. The folder route is the one exception: it
// takes nothing but a live folder key, checked before the body is read, adds to that key's company only, is
// rate limited and capped per day, and answers with whether the file was new.
import { ApiError, forbidden, notFound } from '../../errors.js';
import { readAiConfig } from '../../ai/config.js';
import { mailSettings } from '../../email/config.js';
import { createMailStore } from '../../email/storage.js';
import { appendAudit } from '../../services/audit.js';
import { requireFeature, assertFeature } from '../../services/entitlements.js';
import { assertModuleOn, requireModule } from '../../services/modules.js';
import { headerName } from '../../services/files.js';
import { invoiceAi, readInvoiceWithAi } from '../../services/invoice-ai.js';
import {
  MAX_FILE_BYTES, MAX_REMOVE, createFolderKey, fileInvoices, fillUnread, folderKeyOwner, listFiles, listFolderKeys, putBack, receiveInvoice, removeInvoices, resetReading, revokeFolderKey, saveLayout, saveReading, touchFolderKey,
} from '../../services/supplier-invoices.js';
import { fileSupplierEmail, rereadInvoice } from '../../services/supplier-mail.js';
import { usdRate } from '../../services/fx.js';
import { ProviderError } from '../../integrations/http.js';
import { errorResponses, tenantCtx, who } from '../util.js';
import { detail, summary } from './supplier-mail.js';

const tags = ['purchasing'];
const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } };
const REC = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
// Not anyOf: Fastify turns values into the type it wants, and with anyOf an empty amount would arrive as 0.
const orNull = (s) => ({ ...s, type: [s.type, 'null'] });
const str = (n) => ({ type: ['string', 'null'], maxLength: n });
const CENTS = { type: 'integer', minimum: -100_000_000_000, maximum: 100_000_000_000 };
const NUM = { type: 'number', minimum: -1_000_000, maximum: 1_000_000 };
const DAY = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const READING = {
  type: 'object', additionalProperties: false, required: ['lines'],
  properties: {
    jobId: orNull(REC), // the job for every line without its own: null is stock and shop, left out is not chosen yet
    vendorId: orNull(REC), supplier: str(100), supplierKey: str(40), branch: str(80), account: str(40), number: str(40), orderNumber: str(40), po: str(80), jobRef: str(80),
    date: orNull(DAY), time: str(5),
    currency: { enum: ['CAD', 'USD', null] }, rate: orNull({ type: 'number', minimum: 0.5, maximum: 3 }), docType: { enum: ['invoice', 'order', 'quote', 'packing', 'statement', null] },
    dateOr: orNull(DAY), dueDate: orNull(DAY), terms: str(80), totalWorkedOut: { type: 'boolean' },
    credit: { type: 'boolean' }, paid: { type: 'boolean' }, paidWith: { enum: ['card', 'cash', 'cheque', 'debit', 'transfer', null] },
    subtotalCents: orNull(CENTS), totalCents: orNull(CENTS),
    taxes: { type: 'array', maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['id', 'cents'], properties: { id: { enum: ['GST', 'HST', 'PST', 'RST', 'QST'] }, label: str(40), cents: CENTS } } },
    charges: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['label', 'cents'], properties: { label: { type: 'string', minLength: 1, maxLength: 60 }, cents: CENTS } } },
    lines: { type: 'array', maxItems: 200, items: {
      type: 'object', additionalProperties: false, required: ['qty', 'amountCents'],
      properties: {
        qty: NUM, uom: str(8), partNo: str(40), description: str(300), price: orNull({ type: 'number', minimum: -100_000_000, maximum: 100_000_000 }), per: { enum: [1, 10, 100, 1000, null] }, amountCents: CENTS,
        mfrNo: str(60), upc: str(20), discountPct: orNull(NUM), itemId: orNull(REC), jobId: orNull(REC), costType: { enum: ['material', 'subcontract', 'equipment', 'other', null] },
        checked: { type: 'boolean' }, flags: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 20 } },
      },
    } },
  },
};

/** @param {import('fastify').FastifyInstance} app */
export default async function supplierInvoiceRoutes(app, { db, records, config }) {
  const settings = mailSettings(config);
  const store = createMailStore(settings);
  const aiCfg = readAiConfig();
  const planGuard = requireFeature(db, 'parts'), switchGuard = requireModule(db, 'parts');
  const guard = async (req) => {
    const p = req.principal;
    if (p.kind !== 'session' || !p.perms?.has('invoices')) throw forbidden('Supplier invoices are for the office (the invoices permission).');
    await planGuard(req); await switchGuard(req);
  };
  const manager = (req) => { if (!['owner', 'admin'].includes(req.principal.role)) throw forbidden('Only an owner or admin can change folder keys.'); };
  const opts = (summaryText, extra = {}, { max = 0, ...more } = {}) => ({
    config: { auth: 'tenant', apiKey: false, ...(max ? { rateLimit: config.rateLimit.enabled ? { max, timeWindow: '1 minute' } : false } : {}) },
    preHandler: guard, schema: { tags, summary: summaryText, response: errorResponses, ...extra }, ...more,
  });
  const inTenant = (req, fn, o) => db.withTenant(tenantCtx(req.principal), fn, o);
  const one = async (tx, id) => {
    const r = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id])).rows[0];
    if (!r) throw notFound('No such invoice.');
    return detail(r);
  };

  // A file is the whole body, for this plugin only. Fastify stops reading past the limit (413).
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (req, body, done) => done(null, body));

  app.post('/api/v1/supplier-invoices', opts('Add a supplier invoice (raw body, Content-Type application/octet-stream)', {}, { max: 240, bodyLimit: MAX_FILE_BYTES }), async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) throw new ApiError(415, 'unsupported_media_type', 'Send the file itself (Content-Type: application/octet-stream).');
    const source = req.headers['x-source'] === 'scan' ? 'scan' : 'upload';
    const out = await receiveInvoice({ db, store, ctx: tenantCtx(req.principal), name: headerName(req.headers['x-file-name']), bytes: req.body, source, perDay: settings.supplierUploadsPerDay, audit: who(req) });
    reply.code(out.duplicate ? 200 : 201);
    return { invoice: summary(out.row), duplicate: out.duplicate };
  });

  app.put('/api/v1/supplier-invoices/:id/reading', opts('Correct what was read', { params: idParams, body: READING }), async (req) => inTenant(req, async (tx) => {
    await saveReading(tx, req.params.id, req.body, { userId: req.principal.userId || null });
    return one(tx, req.params.id);
  }, { write: true }));

  app.delete('/api/v1/supplier-invoices/:id/reading', opts('Throw the corrections away and read the file again', { params: idParams }), async (req) => inTenant(req, async (tx) => {
    await resetReading(tx, req.params.id);
    return one(tx, req.params.id);
  }, { write: true }));

  app.post('/api/v1/supplier-invoices/:id/layout', opts('Say which column is which, for this and every later invoice with the same headings', {
    params: idParams,
    body: { type: 'object', additionalProperties: false, required: ['signature', 'columns'], properties: { signature: { type: 'string', minLength: 1, maxLength: 600 }, columns: { type: 'object', minProperties: 2, maxProperties: 60, additionalProperties: { type: 'string', maxLength: 20 } }, vendorId: orNull(REC) } },
  }), async (req) => inTenant(req, async (tx) => {
    const r = await saveLayout(tx, req.principal, req.params.id, req.body);
    return { ...(await one(tx, req.params.id)), others: r.others, ...(r.refused ? { refused: true } : {}) };
  }, { write: true }));

  app.post('/api/v1/supplier-invoices/:id/read-ai', opts('Read an invoice with the company’s own AI account', { params: idParams }, { max: 20 }), async (req) => {
    await readInvoiceWithAi({ db, sealer: app.sealer, store, aiCfg, config, ctx: tenantCtx(req.principal), id: req.params.id });
    return inTenant(req, (tx) => one(tx, req.params.id));
  });

  app.post('/api/v1/supplier-invoices/:id/file', opts('File a supplier invoice as a bill', {
    params: idParams,
    body: { type: 'object', additionalProperties: false, properties: { jobId: orNull(REC), vendorId: orNull(REC), force: { type: 'boolean' }, shelf: { type: 'boolean' } } },
  }), async (req, reply) => {
    const { jobId = null, vendorId = null, force = false, shelf = false } = req.body || {};
    const out = await inTenant(req, (tx) => fileSupplierEmail(tx, records, store, req.principal, req.params.id, { jobId, vendorId, force, shelf }, { request: who(req).request }), { write: true });
    reply.code(201);
    return out;
  });

  app.post('/api/v1/supplier-invoices/:id/restore', opts('Put an invoice back on the list', { params: idParams }), async (req) => inTenant(req, async (tx) => {
    const r = (await tx.query("SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 AND status IN ('dismissed', 'filed') FOR UPDATE", [tx.tenantId, req.params.id])).rows[0];
    if (!r) throw new ApiError(409, 'not_removed', 'That invoice is already on the list, or no longer exists.');
    // A filed one comes back only once its bill is void or gone, so it can never be counted twice.
    if (r.status === 'filed' && r.bill_id && (await tx.query("SELECT 1 FROM bills WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL AND status IS DISTINCT FROM 'void'", [tx.tenantId, r.bill_id])).rows.length) throw new ApiError(409, 'still_filed', 'Void its bill first, then put it back.');
    if (r.file_sha256 && (await tx.query("SELECT 1 FROM supplier_emails WHERE tenant_id = $1 AND file_sha256 = $2 AND status <> 'dismissed' AND id <> $3", [tx.tenantId, r.file_sha256, r.id])).rows.length) throw new ApiError(409, 'added_again', 'The same file was added again since, so it is already on the list.');
    await tx.query("UPDATE supplier_emails SET status = 'unreadable', dedupe_key = NULL, bill_id = NULL, job_id = NULL WHERE tenant_id = $1 AND id = $2", [tx.tenantId, r.id]);
    await fillUnread(tx, r);
    await rereadInvoice(tx, r.id);
    return one(tx, r.id);
  }, { write: true }));

  // ---- files, and taking invoices out again ---------------------------------------------------------

  const idList = { type: 'array', minItems: 1, maxItems: MAX_REMOVE, uniqueItems: true, items: { type: 'string', pattern: UUID } };
  app.get('/api/v1/supplier-invoices/files', opts('The files people added'), async (req) => inTenant(req, async (tx) => ({ items: await listFiles(tx) })));
  app.get('/api/v1/supplier-invoices/files/:id', opts('The invoices of one file', { params: idParams }), async (req) => inTenant(req, async (tx) => {
    const { file, rows } = await fileInvoices(tx, req.params.id);
    return { file, items: rows.map((r) => ({ ...summary(r), state: r.state, billStatus: r.bill_status || null })) };
  }));
  app.post('/api/v1/supplier-invoices/remove', opts('Take invoices off the list; filed ones are voided', { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: idList } } }, { max: 60 }), async (req) => inTenant(req, (tx) => removeInvoices(tx, records, req.principal, { ids: req.body.ids }, who(req)), { write: true }));
  app.post('/api/v1/supplier-invoices/files/:id/remove', opts('Take every invoice of a file out; filed ones are voided', { params: idParams }, { max: 60 }), async (req) => inTenant(req, (tx) => removeInvoices(tx, records, req.principal, { fileId: req.params.id }, who(req)), { write: true }));
  app.post('/api/v1/supplier-invoices/files/:id/restore', opts('Put what was taken out of a file back on the list', { params: idParams, body: { type: 'object', additionalProperties: false, properties: { ids: idList } } }, { max: 60 }), async (req) => inTenant(req, (tx) => putBack(tx, { fileId: req.params.id, ids: req.body?.ids || null }, who(req)), { write: true }));

  app.get('/api/v1/supplier-invoices/rate', opts('The Bank of Canada’s US dollar rate for a day', { querystring: { type: 'object', additionalProperties: false, required: ['date'], properties: { date: { type: 'string', format: 'date' } } } }, { max: 60 }), async (req) => {
    let r;
    try { r = await usdRate(req.query.date); } catch (e) { if (e instanceof ProviderError) throw new ApiError(503, 'rate_unavailable', 'Can’t reach the Bank of Canada. Type the rate in.'); throw e; }
    if (!r) throw new ApiError(404, 'no_rate', 'The Bank of Canada has no rate for that day. Type it in.');
    return { ...r, source: 'Bank of Canada' };
  });

  // ---- setup --------------------------------------------------------------------------------------

  app.get('/api/v1/supplier-invoices/setup', opts('AI accounts, folder keys and remembered layouts'), async (req) => inTenant(req, async (tx) => {
    const ai = await invoiceAi(tx, app.sealer);
    const layouts = (await tx.query('SELECT signature, columns, vendor_id, updated_at FROM supplier_layouts WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 500', [tx.tenantId])).rows;
    return {
      storage: Boolean(store), maxFileBytes: MAX_FILE_BYTES, canManageKeys: ['owner', 'admin'].includes(req.principal.role),
      ai: { provider: ai.provider, connected: ai.connected, auto: ai.auto }, folderKeys: await listFolderKeys(tx),
      layouts: layouts.map((l) => ({ signature: l.signature, columns: l.columns, vendorId: l.vendor_id, updatedAt: new Date(l.updated_at).toISOString() })),
    };
  }));

  app.delete('/api/v1/supplier-invoices/layouts', opts('Forget a remembered layout', { body: { type: 'object', additionalProperties: false, required: ['signature'], properties: { signature: { type: 'string', minLength: 1, maxLength: 600 } } } }), async (req) => inTenant(req, async (tx) => {
    const { rowCount } = await tx.query('DELETE FROM supplier_layouts WHERE tenant_id = $1 AND signature = $2', [tx.tenantId, req.body.signature]);
    if (!rowCount) throw notFound('That layout is already forgotten.');
    return { forgotten: true };
  }, { write: true }));

  app.post('/api/v1/supplier-invoices/folder-keys', opts('A key for the folder helper', { body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' } } } }, { max: 10 }), async (req, reply) => {
    manager(req);
    const out = await inTenant(req, async (tx) => {
      const k = await createFolderKey(tx, req.principal, req.body.name.trim());
      await appendAudit(tx, tx.tenantId, { ...who(req), action: 'supplier_folder_key.created', collection: null, recordId: k.id, summary: `Invoice folder key created: ${k.name}` });
      return k;
    }, { write: true });
    reply.code(201).header('cache-control', 'no-store');
    return out;
  });

  app.delete('/api/v1/supplier-invoices/folder-keys/:id', opts('Stop a folder key', { params: idParams }), async (req) => {
    manager(req);
    return inTenant(req, async (tx) => {
      const k = await revokeFolderKey(tx, req.params.id);
      await appendAudit(tx, tx.tenantId, { ...who(req), action: 'supplier_folder_key.revoked', collection: null, recordId: k.id, summary: `Invoice folder key stopped: ${k.name}` });
      return { revoked: true };
    }, { write: true });
  });

  // ---- the folder helper --------------------------------------------------------------------------

  const badKey = () => new ApiError(401, 'bad_folder_key', 'This folder key does not work. Make a new one in Parts & prices.');
  app.post('/api/v1/supplier-invoices/folder', {
    // csrf: false: a browser never sends this key by itself, so there is nothing for the CSRF check to protect.
    config: { auth: 'public', csrf: false, rateLimit: config.rateLimit.enabled ? { max: 60, timeWindow: '1 minute' } : false },
    bodyLimit: MAX_FILE_BYTES,
    onRequest: async (req) => {
      const key = /^Bearer (\S{1,100})$/.exec(String(req.headers.authorization || ''))?.[1];
      const owner = await folderKeyOwner(db, key);
      if (!owner) throw badKey();
      req.folderKey = owner;
    },
    schema: { hide: true },
  }, async (req, reply) => {
    const { id, tenantId } = req.folderKey;
    await assertFeature(db, tenantId, 'parts');
    await db.withTenant({ tenantId }, (tx) => assertModuleOn(tx, 'parts'));
    if (!Buffer.isBuffer(req.body)) throw new ApiError(415, 'unsupported_media_type', 'Send the file itself (Content-Type: application/octet-stream).');
    const out = await receiveInvoice({
      db, store, ctx: { tenantId }, name: headerName(req.headers['x-file-name']), bytes: req.body, source: 'folder', folderKeyId: id, perDay: settings.supplierUploadsPerDay,
      audit: { actor: { type: 'system', id: `folder-key:${id}`, label: 'Invoice folder' }, request: who(req).request },
    });
    await db.withTenant({ tenantId }, (tx) => touchFolderKey(tx, id, !out.duplicate), { write: true });
    reply.code(out.duplicate ? 200 : 201);
    return { added: !out.duplicate };
  });
}
