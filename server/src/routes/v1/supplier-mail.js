// /api/v1/supplier-mail: supplier invoices by email (docs/office/supplier-email.md).
//   GET  /api/v1/supplier-mail/address              the company's own address (made on first use)
//   POST /api/v1/supplier-mail/address/new          a new address; the old one stops working (owner, admin)
//   GET  /api/v1/supplier-mail?view=inbox|filed|all  emails: waiting for a job, filed, or everything
//   GET  /api/v1/supplier-mail/:id                  one email: what was read, the job suggestions, the stop
//   GET  /api/v1/supplier-mail/:id/files/:n         an attachment, or n = original for the .eml (download only)
//   POST /api/v1/supplier-mail/:id/file             { jobId, vendorId? }: file it as a bill on that job
//   POST /api/v1/supplier-mail/:id/dismiss          not a supplier invoice: take it off the list
// Office only (the invoices permission, like Purchasing), in a signed-in session; API keys are
// refused. Every query runs under the caller's company (RLS). Email content goes out as plain text
// (never HTML), and files only as downloads with a safe type, nosniff and a sandbox CSP.
import { ApiError, forbidden, notFound } from '../../errors.js';
import { mailSettings } from '../../email/config.js';
import { createMailStore } from '../../email/storage.js';
import { downloadHeaders } from '../hq-mail.js';
import { appendAudit } from '../../services/audit.js';
import { doublesBack } from '../../services/supplier-invoices.js';
import { addressFor, ensureAddress, fileSupplierEmail, rotateAddress } from '../../services/supplier-mail.js';
import { errorResponses, tenantCtx, who } from '../util.js';

const tags = ['purchasing'];
const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const ID = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } };
const VIEWS = { inbox: "status IN ('needs_job', 'unreadable', 'received')", filed: "status IN ('filed', 'duplicate')", all: "status NOT IN ('dismissed', 'split')", removed: "status = 'dismissed' AND NOT EXISTS (SELECT 1 FROM supplier_emails c WHERE c.tenant_id = supplier_emails.tenant_id AND c.part_of = supplier_emails.id) AND updated_at > now() - interval '30 days'" };

function requireOffice(req) {
  const p = req.principal;
  if (p.kind !== 'session' || !p.perms?.has('invoices')) throw forbidden('Supplier emails are for the office (the invoices permission).');
}

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** A list row: what the From email list shows, no body. */
export function summary(r) {
  const p = r.parsed || {};
  const m = r.match || {};
  return {
    id: r.id, status: r.status, note: r.note || null, receivedAt: iso(r.received_at), sentAt: iso(r.sent_at),
    from: { name: r.from_name || '', address: r.from_address || '' }, subject: r.subject || '',
    supplier: p.supplier || null, branch: p.branch || null, po: p.po || p.jobRef || null, number: p.number || p.orderNumber || null, date: p.date || null, time: p.time || null,
    totalCents: Number.isInteger(p.totalCents) ? p.totalCents : null, lineCount: Array.isArray(p.lines) ? p.lines.length : 0, addsUp: Boolean(p.addsUp), paid: Boolean(p.paid), credit: Boolean(p.credit),
    currency: p.currency === 'USD' ? 'USD' : null, supplierGuess: Boolean(p.supplierGuess),
    billId: r.bill_id || null, jobId: r.job_id || null, pickedJob: r.draft && 'jobId' in r.draft ? r.draft.jobId || 'none' : null, trusted: Boolean(m.trusted),
    source: r.source || 'email', readBy: r.read_by || null, vendorId: m.vendorId || null, open: Array.isArray(m.open) ? m.open : [], reading: r.status === 'received' || Boolean(r.ai_started_at && Date.now() - new Date(r.ai_started_at).getTime() < 4 * 60_000),
    suggestions: (Array.isArray(m.candidates) ? m.candidates : []).slice(0, 6).map((c) => ({ jobId: c.jobId, score: c.score, reason: String(c.reason || '').slice(0, 200) })),
    files: (Array.isArray(r.attachments) ? r.attachments : []).length,
    stop: r.stop_link ? { entryIds: r.stop_link.entryIds || [], employeeId: r.stop_link.employeeId || null } : null,
  };
}

/** One invoice in full: what was read, and what the review screen needs to correct it. */
export function detail(r) {
  const p = r.parsed || {};
  return {
    ...summary(r),
    text: String(r.body_text || '').slice(0, 20_000),
    orderNumber: p.orderNumber || null, invoiceNumber: p.number || null, paidWith: p.paidWith || null, jobRef: p.jobRef || null,
    lines: (Array.isArray(p.lines) ? p.lines : []).map((l) => ({ ...l, uom: l.uom || null, partNo: l.partNo || null, description: l.description || '' })),
    subtotalCents: p.subtotalCents ?? null, taxes: Array.isArray(p.taxes) ? p.taxes : [], charges: Array.isArray(p.charges) ? p.charges : [], backorders: Array.isArray(p.backorders) ? p.backorders : [],
    rate: p.rate || null, docType: p.docType || null, dateOr: p.dateOr || null, dueDate: p.dueDate || null, terms: p.terms || null, totalWorkedOut: Boolean(p.totalWorkedOut),
    warnings: Array.isArray(p.warnings) ? p.warnings : [], layout: p.layout || null, corrected: Boolean(r.draft),
    // The first rows of each table, for "which column is which" (lib/invoice-table.js unpackRows).
    tables: (Array.isArray(r.tables) ? r.tables : []).slice(0, 3).map((t) => ({ source: t.source, rows: (t.rows || []).slice(0, 200) })),
    attachments: (Array.isArray(r.attachments) ? r.attachments : []).map((a, n) => ({ n, filename: a.filename, contentType: a.contentType, size: a.size, ...(a.pages ? { pages: a.pages } : {}), ...(a.sheet ? { sheet: a.sheet } : {}) })),
    hasOriginal: Boolean(r.raw_key),
  };
}

/** @param {import('fastify').FastifyInstance} app */
export default async function supplierMailRoutes(app, { db, records, config }) {
  const settings = mailSettings(config);
  const store = createMailStore(settings);
  const opts = (summaryText, extra = {}) => ({ config: { auth: 'tenant', apiKey: false }, schema: { tags, summary: summaryText, response: errorResponses, ...extra } });

  app.get('/api/v1/supplier-mail/address', opts('The company’s supplier-invoice email address'), async (req) => {
    requireOffice(req);
    const a = await db.withTenant(tenantCtx(req.principal), (tx) => ensureAddress(tx), { write: true });
    return { address: addressFor(a.token, settings.supplierDomain), since: iso(a.updated_at), receiving: Boolean(settings.inboundToken && settings.inboundPublicKey && store) };
  });

  app.post('/api/v1/supplier-mail/address/new', opts('A new supplier-invoice address (the old one stops working)'), async (req) => {
    requireOffice(req);
    if (!['owner', 'admin'].includes(req.principal.role)) throw forbidden('Only an owner or admin can change the address.');
    const a = await db.withTenant(tenantCtx(req.principal), async (tx) => {
      const r = await rotateAddress(tx);
      await appendAudit(tx, tx.tenantId, { actor: req.principal.actor, request: who(req).request, action: 'supplier_mail.address', collection: null, recordId: null, summary: 'Supplier-invoice email address changed; the old one stopped working' });
      return r;
    }, { write: true });
    return { address: addressFor(a.token, settings.supplierDomain), since: iso(a.updated_at) };
  });

  app.get('/api/v1/supplier-mail', opts('Supplier emails', { querystring: { type: 'object', additionalProperties: false, properties: { view: { type: 'string', enum: Object.keys(VIEWS) } } } }), async (req) => {
    requireOffice(req);
    const view = req.query.view || 'inbox';
    const rows = await db.withTenant(tenantCtx(req.principal), async (tx) => (await tx.query(
      `SELECT id, status, note, received_at, sent_at, from_name, from_address, subject, parsed, match, bill_id, job_id, attachments, stop_link, source, read_by, ai_started_at,
              CASE WHEN draft ? 'jobId' THEN jsonb_build_object('jobId', draft->'jobId') END AS draft
         FROM supplier_emails WHERE tenant_id = $1 AND ${VIEWS[view]} ORDER BY received_at DESC, part_no LIMIT 400`, [tx.tenantId])).rows);
    return { items: rows.map(summary) };
  });

  app.get('/api/v1/supplier-mail/:id', opts('One supplier email', { params: idParams }), async (req) => {
    requireOffice(req);
    const r = await db.withTenant(tenantCtx(req.principal), async (tx) => (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [tx.tenantId, req.params.id])).rows[0]);
    if (!r) throw notFound('No such email.');
    return detail(r);
  });

  app.get('/api/v1/supplier-mail/:id/files/:n', {
    config: { auth: 'tenant', apiKey: false },
    schema: { tags, summary: 'Download an attachment or the original email', params: { type: 'object', required: ['id', 'n'], properties: { id: { type: 'string', pattern: UUID }, n: { type: 'string', pattern: '^(?:original|\\d{1,2})$' } } } },
  }, async (req, reply) => {
    requireOffice(req);
    const r = await db.withTenant(tenantCtx(req.principal), async (tx) => (await tx.query('SELECT raw_key, attachments, subject FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [tx.tenantId, req.params.id])).rows[0]);
    if (!r || !store) throw notFound('No such file.');
    const a = req.params.n === 'original' ? (r.raw_key ? { key: r.raw_key, filename: 'supplier-email.eml', contentType: 'message/rfc822' } : null) : (r.attachments || [])[Number(req.params.n)];
    if (!a) throw notFound('No such file.');
    let bytes;
    try { bytes = await store.read(a.key); } catch { throw notFound('That file is no longer kept.'); }
    reply.headers(downloadHeaders(a.filename, a.contentType));
    return reply.send(bytes);
  });

  app.post('/api/v1/supplier-mail/:id/file', opts('File a supplier email as a bill on a job', {
    params: idParams,
    body: { type: 'object', additionalProperties: false, required: ['jobId'], properties: { jobId: ID, vendorId: ID } },
  }), async (req, reply) => {
    requireOffice(req);
    const out = await db.withTenant(tenantCtx(req.principal), (tx) => fileSupplierEmail(tx, records, store, req.principal, req.params.id, req.body, { request: who(req).request }), { write: true });
    reply.code(201);
    return out;
  });

  app.post('/api/v1/supplier-mail/:id/dismiss', opts('Take a supplier email off the list', { params: idParams }), async (req) => {
    requireOffice(req);
    const ok = await db.withTenant(tenantCtx(req.principal), async (tx) => {
      const [r] = (await tx.query("UPDATE supplier_emails SET status = 'dismissed', updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status NOT IN ('filed', 'dismissed') RETURNING parsed", [tx.tenantId, req.params.id])).rows;
      // The same invoice from another file takes its place.
      if (r) await doublesBack(tx, [r.parsed?.number || r.parsed?.orderNumber]);
      return Boolean(r);
    }, { write: true });
    if (!ok) throw new ApiError(409, 'not_dismissable', 'That email is filed, or no longer exists.');
    return { dismissed: true };
  });
}
