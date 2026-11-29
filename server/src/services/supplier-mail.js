// Supplier invoices by email (docs/office/supplier-email.md).
//
//   address     each company's own inbound address, bills-<token>@<SUPPLIER_MAIL_DOMAIN>
//   ingest      the signed Inbound Parse webhook (routes/mail-webhooks.js) hands over mail sent to
//               such an address: it lands in that company only (the token resolves through
//               supplier_mail_tenant(), under RLS), the original and its attachments are kept in
//               MAIL_DIR, and the worker is asked to read it
//   import      the worker (job supplier_mail_import) reads the text (body, HTML, PDF), parses it
//               (electrical-app/js/lib/supplier-mail.js), and files a bill on the job the PO names
//               when it is sure; otherwise the email waits in Purchasing > From email for one tap
//   stops       the Automatic day stop at that supplier around the purchase is billed to the PO's
//               job instead of the next job (job supplier_mail_stops checks again later, because
//               the phone may still be on the way or offline when the email arrives)
//
// Nothing here sends email or SMS, calls an AI model or spends money: an inbound email can only
// create records in its own company. Email content is untrusted and stays plain text.
import { randomInt } from 'node:crypto';
import { ApiError, notFound } from '../errors.js';
import { appendAudit } from './audit.js';
import { enqueue } from './queue.js';
import { systemPrincipal } from '../integrations/state.js';
import { htmlToText } from '../email/sanitize.js';
import { pdfText } from '../email/pdf-text.js';
import { zoneFor, dayIn } from '../../../electrical-app/js/lib/closing.js';
import { defaultCostCode } from '../../../electrical-app/js/lib/cost-codes.js';
import { dueFromTerms } from '../../../electrical-app/js/lib/purchasing.js';
import {
  parseSupplierEmail, matchVendor, vendorFromEmail, matchJob, billFromEmail, dedupeKey, senderTrusted,
  matchSupplierStops, zonedInstant, domainOf,
} from '../../../electrical-app/js/lib/supplier-mail.js';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no l, o, 0, 1: read aloud and typed without mistakes
export const TOKEN_RE = /^[a-z2-9]{12}$/;
const LOCAL_PART = /^bills-([a-z0-9]{1,40})$/;
export const MAX_KEEP_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const RECEIPT_MAX_BYTES = Math.floor(1.8 * 1024 * 1024); // the bill's own PDF copy (lib/purchasing.js RECEIPT_MAX_CHARS)
const KEEP_TYPES = new Set(['application/pdf', 'text/html', 'text/plain', 'text/csv', 'image/png', 'image/jpeg']);
const STOP_RECHECKS_MIN = [20, 120, 360, 1440];
const SYSTEM_ID = 'supplier-email';
const SYSTEM_LABEL = 'Supplier email';

export const newToken = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const addressFor = (token, domain) => `bills-${token}@${domain}`;

/**
 * The recipients of an inbound message that are supplier addresses on our domain: { tokens, any }.
 * `any` is true when at least one recipient is a bills-… address on the domain (valid token or not);
 * such mail is never filed in HQ.
 */
export function supplierRecipients(addresses, domain) {
  const tokens = new Set();
  let any = false;
  const d = String(domain || '').toLowerCase();
  for (const a of addresses || []) {
    const addr = String(a || '').trim().toLowerCase().replace(/^<|>$/g, '');
    const at = addr.lastIndexOf('@');
    if (at < 1 || addr.slice(at + 1) !== d) continue;
    const m = LOCAL_PART.exec(addr.slice(0, at));
    if (!m) continue;
    any = true;
    if (TOKEN_RE.test(m[1])) tokens.add(m[1]);
  }
  return { tokens: [...tokens], any };
}

/** The company whose address holds this token, or null (platform query: no company is set yet). */
export async function tenantForToken(db, token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const { rows } = await db.query('SELECT supplier_mail_tenant($1) AS tenant_id', [token]);
  return rows[0]?.tenant_id || null;
}

/** The company's address row, made on first use. */
export async function ensureAddress(tx) {
  const cur = await tx.query('SELECT token, created_at, updated_at FROM supplier_mail_addresses WHERE tenant_id = $1', [tx.tenantId]);
  if (cur.rows[0]) return cur.rows[0];
  for (let i = 0; i < 5; i++) {
    const token = newToken();
    const r = await tx.query(
      'INSERT INTO supplier_mail_addresses (tenant_id, token) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING token, created_at, updated_at', [tx.tenantId, token]);
    if (r.rows[0]) return r.rows[0];
    const again = await tx.query('SELECT token, created_at, updated_at FROM supplier_mail_addresses WHERE tenant_id = $1', [tx.tenantId]);
    if (again.rows[0]) return again.rows[0];
  }
  throw new ApiError(503, 'address_unavailable', 'Could not make an address. Try again.');
}

/** A new address: the old one stops working at once (mail to it is dropped and logged). */
export async function rotateAddress(tx) {
  await ensureAddress(tx);
  for (let i = 0; i < 5; i++) {
    try {
      return await tx.savepoint(async () => (await tx.query(
        'UPDATE supplier_mail_addresses SET token = $2, updated_at = now() WHERE tenant_id = $1 RETURNING token, created_at, updated_at', [tx.tenantId, newToken()])).rows[0]);
    } catch (e) { if (e.code !== '23505') throw e; }
  }
  throw new ApiError(503, 'address_unavailable', 'Could not make a new address. Try again.');
}

// ---- ingest (API process, from the signed webhook) ---------------------------------------------

const isPdfName = (n) => /\.pdf$/i.test(String(n || ''));
/** Is an attachment worth keeping for a supplier invoice? (PDF, HTML, text and photos, under the cap.) */
export function keepAttachment(a) {
  const type = isPdfName(a.filename) && a.contentType === 'application/octet-stream' ? 'application/pdf' : a.contentType;
  return KEEP_TYPES.has(type) && a.bytes?.byteLength > 0 && a.bytes.byteLength <= MAX_FILE_BYTES && !(a.inline && type.startsWith('image/'));
}
const typeOf = (a) => (isPdfName(a.filename) && a.contentType === 'application/octet-stream' ? 'application/pdf' : a.contentType);

/** HTML as text with table cells kept apart (a tab between cells), for reading an order table. */
export function htmlTableText(html) {
  const marked = String(html || '').slice(0, 3_000_000).replace(/<\/(td|th)\s*>/gi, '&#9;</$1>');
  return htmlToText(marked).replace(/\t+/g, '\t');
}

/**
 * File one inbound message for each company it was addressed to. `message` is parseMime()'s result
 * (with attachment bytes), `raw` the original bytes. Returns { stored, duplicates, dropped }.
 * Unknown addresses, companies over their daily cap and repeats are dropped; the log says so
 * without any address, subject or content.
 */
export async function ingestSupplierMail(db, store, { tokens, message, raw, envelope = {}, auth = {}, spamScore = null, settings, log }) {
  const out = { stored: 0, duplicates: 0, dropped: 0 };
  if (!tokens.length) { out.dropped++; log?.warn({ reason: 'malformed_address' }, 'supplier mail dropped: not a valid company address'); return out; }
  const tenants = new Set();
  for (const token of tokens) {
    const tenantId = await tenantForToken(db, token);
    if (!tenantId) { out.dropped++; log?.warn({ reason: 'unknown_address' }, 'supplier mail dropped: no company has that address'); continue; }
    tenants.add(tenantId);
  }
  if (!tenants.size) return out;
  const bodyText = (message.text || (message.html ? htmlToText(message.html) : '')).slice(0, 200_000);
  const texts = message.html ? [{ source: 'html', text: htmlTableText(message.html).slice(0, 200_000) }] : [];
  const keep = (message.attachments || []).filter(keepAttachment).slice(0, MAX_KEEP_FILES);
  const junk = spamScore != null && Number(spamScore) >= (settings.supplierSpamThreshold ?? 5);
  for (const tenantId of tenants) {
    // One copy of the files per company, so each company's retention and deletes stay its own.
    const saved = [];
    try {
      const capped = await db.withTenant({ tenantId }, async (tx) => (await tx.query(
        "SELECT count(*)::int AS n FROM supplier_emails WHERE tenant_id = $1 AND received_at > now() - interval '1 day'", [tenantId])).rows[0].n >= settings.supplierPerDay);
      if (capped) { out.dropped++; log?.warn({ reason: 'daily_cap' }, 'supplier mail dropped: the company is over its daily cap'); continue; }
      if (message.messageId) {
        const seen = await db.withTenant({ tenantId }, async (tx) => (await tx.query('SELECT 1 FROM supplier_emails WHERE tenant_id = $1 AND message_id = $2', [tenantId, message.messageId])).rows.length > 0);
        if (seen) { out.duplicates++; continue; }
      }
      const rawFile = raw ? await store.save(raw) : null;
      if (rawFile) saved.push(rawFile.key);
      const attachments = [];
      for (const a of keep) {
        const f = await store.save(a.bytes);
        saved.push(f.key);
        attachments.push({ key: f.key, filename: a.filename, contentType: typeOf(a), size: f.size, sha256: f.sha256 });
      }
      const inserted = await db.withTenant({ tenantId }, async (tx) => {
        const r = await tx.query(
          `INSERT INTO supplier_emails (tenant_id, message_id, from_address, from_name, subject, sent_at, body_text, texts, raw_key, attachments, auth, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (tenant_id, message_id) WHERE message_id IS NOT NULL DO NOTHING RETURNING id`,
          [tenantId, message.messageId || null, (message.from?.address || envelope.from || '').slice(0, 320) || null, (message.from?.name || '').slice(0, 300) || null,
            String(message.subject || '').slice(0, 1000), message.date || null, bodyText, JSON.stringify(texts), rawFile?.key || null, JSON.stringify(attachments),
            JSON.stringify({ spf: auth.spf || null, dkim: auth.dkim || null, spamScore }), junk ? 'junk' : 'received']);
        const id = r.rows[0]?.id;
        if (id && !junk) await enqueue(tx, { kind: 'supplier_mail_import', tenantId, payload: { tenantId, id }, dedupeKey: `supplier_mail_import:${id}`, maxAttempts: 4 });
        return id;
      });
      if (!inserted) { out.duplicates++; for (const k of saved) await store.remove(k).catch(() => {}); continue; }
      out.stored++;
    } catch (e) {
      for (const k of saved) await store.remove(k).catch(() => {});
      throw e;
    }
  }
  return out;
}

// ---- import (worker) ------------------------------------------------------------------------------

const rowData = (r) => ({ ...r.data, id: r.id });
async function list(tx, table, where = '', params = []) {
  const { rows } = await tx.query(`SELECT id, data FROM ${table} WHERE tenant_id = $1 AND deleted_at IS NULL${where ? ` AND ${where}` : ''} LIMIT 5000`, [tx.tenantId, ...params]);
  return rows.map(rowData);
}
async function settingsOf(tx) {
  const { rows } = await tx.query("SELECT data FROM settings WHERE tenant_id = $1 AND id = 'settings' AND deleted_at IS NULL", [tx.tenantId]);
  return rows[0]?.data || {};
}
const sysWho = (label = SYSTEM_LABEL) => ({ actor: { type: 'system', id: SYSTEM_ID, label }, request: {} });

/** Text of the kept PDF and text attachments (read from MAIL_DIR), for the parser. */
export async function attachmentTexts(store, attachments) {
  const out = [];
  for (const a of (attachments || []).slice(0, MAX_KEEP_FILES)) {
    try {
      if (a.contentType === 'application/pdf') {
        const t = await pdfText(await store.read(a.key));
        if (t.trim()) out.push({ source: `pdf:${a.filename}`, text: t });
      } else if (a.contentType === 'text/html') {
        out.push({ source: `html:${a.filename}`, text: htmlTableText((await store.read(a.key)).toString('utf8')).slice(0, 200_000) });
      } else if (a.contentType === 'text/plain' || a.contentType === 'text/csv') {
        out.push({ source: `text:${a.filename}`, text: (await store.read(a.key)).toString('utf8').slice(0, 200_000) });
      }
    } catch { /* a file that can't be read just adds no text */ }
  }
  return out;
}

/** Everything the parser and the matcher see for one stored email. */
function emailTexts(row, extra = []) {
  const texts = [...extra, ...(Array.isArray(row.texts) ? row.texts : [])];
  if (row.body_text) texts.push({ source: 'body', text: row.body_text });
  return texts;
}

/** Read an email and decide where it goes (no writes). */
export async function analyse(tx, row, { extraTexts = [] } = {}) {
  const parsed = parseSupplierEmail({ texts: emailTexts(row, extraTexts), from: row.from_address || '', fromName: row.from_name || '', subject: row.subject || '', sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null });
  const [vendors, jobs, clients, settings] = await Promise.all([list(tx, 'vendors'), list(tx, 'jobs'), list(tx, 'clients'), settingsOf(tx)]);
  const v = matchVendor(parsed, vendors, { from: row.from_address || '' });
  const job = matchJob(parsed, { jobs, clients });
  const ownDomain = domainOf(settings?.company?.email);
  const trusted = senderTrusted({
    from: row.from_address || '', dkim: row.auth?.dkim, spf: row.auth?.spf, supplierKey: parsed.supplier?.key,
    vendorEmails: vendors.filter((x) => v.vendorIds.includes(x.id)).map((x) => x.email).filter(Boolean), ownDomains: ownDomain ? [ownDomain] : [],
  });
  return { parsed, vendors, jobs, settings, vendor: v, job, trusted };
}

/** Why an email was not filed by itself, in a sentence for the From email list. */
function holdReason(a) {
  if (a.parsed.credit) return 'A credit from the supplier: check it and pick the job.';
  if (!a.parsed.totalCents && !a.parsed.lines.length) return 'Couldn’t read the amounts. Open the PDF and enter it by hand.';
  if (!a.trusted) return 'The sender couldn’t be confirmed as the supplier. Check it before filing.';
  if (!a.parsed.addsUp) return 'The amounts don’t add up. Check it and pick the job.';
  if (!a.vendor.vendorId && !a.parsed.supplier) return 'Unknown supplier. Pick the job to file it.';
  if (!a.job.confident) return a.job.candidates.length ? `Not sure which job “${a.parsed.po || a.parsed.jobRef}” is.` : a.job.reason;
  return null;
}

async function findDuplicate(tx, row, a, key) {
  if (key) {
    const d = await tx.query("SELECT id, bill_id FROM supplier_emails WHERE tenant_id = $1 AND dedupe_key = $2 AND status IN ('filed', 'needs_job') AND id <> $3 LIMIT 1", [tx.tenantId, key, row.id]);
    if (d.rows[0]) return { billId: d.rows[0].bill_id || null };
  }
  const number = String(a.parsed.number || a.parsed.orderNumber || '').trim().toLowerCase();
  if (number && a.vendor.vendorIds.length) {
    const b = await tx.query("SELECT id FROM bills WHERE tenant_id = $1 AND deleted_at IS NULL AND vendor_id = ANY($2) AND lower(data->>'number') = $3 AND status IS DISTINCT FROM 'void' LIMIT 1",
      [tx.tenantId, a.vendor.vendorIds, number]);
    if (b.rows[0]) return { billId: b.rows[0].id };
  }
  return null;
}

/** The stored parse: what the screens show (no raw text). */
const parsedView = (p) => ({
  supplier: p.supplier?.name || null, supplierKey: p.supplier?.key || null, branch: p.branch, po: p.po, jobRef: p.jobRef, number: p.number, orderNumber: p.orderNumber,
  date: p.date, time: p.time, lines: p.lines.slice(0, 200).map((l) => ({ qty: l.qty, uom: l.uom, partNo: l.partNo, description: l.description, unitCents: l.unitCents, amountCents: l.amountCents })),
  subtotalCents: p.subtotalCents, taxes: p.taxes, totalCents: p.totalCents, paid: p.paid, paidWith: p.paidWith, credit: p.credit, addsUp: p.addsUp, warnings: p.warnings, sources: p.sources,
});

/**
 * The bill for an email on a job, through the records service as the system actor (so sync, the
 * audit log and QuickBooks, when connected, see it like any bill). Creates the supplier record when
 * the company has none for that wholesaler.
 */
async function createBill(tx, records, row, a, { jobId, vendorId = null, by = null, draft = false }) {
  const sys = systemPrincipal(tx.tenantId, SYSTEM_ID, SYSTEM_LABEL);
  const who = sysWho(by ? `${SYSTEM_LABEL}, filed by ${by}` : SYSTEM_LABEL);
  let vId = vendorId || a.vendor.vendorId;
  if (!vId) {
    const v = vendorFromEmail(a.parsed, { from: row.from_address || '' })
      || { name: (row.from_name || domainOf(row.from_address) || 'Supplier').slice(0, 100), email: '', active: true, notes: 'Added from a supplier email.' };
    vId = (await records.createRecord(tx, sys, 'vendors', v, who)).id;
  }
  const vendor = a.vendors.find((x) => x.id === vId);
  const pdf = (row.attachments || []).find((x) => x.contentType === 'application/pdf' && x.size <= RECEIPT_MAX_BYTES);
  let receipt = null;
  if (pdf && a.store) {
    try { receipt = { dataUrl: `data:application/pdf;base64,${(await a.store.read(pdf.key)).toString('base64')}`, name: String(pdf.filename || 'invoice.pdf').slice(0, 200), takenAt: new Date(row.received_at || Date.now()).toISOString() }; } catch { receipt = null; }
  }
  const date = a.parsed.date || dayIn(row.sent_at || row.received_at, zoneFor(a.settings?.company?.province)) || null;
  const bill = billFromEmail({ ...a.parsed, date }, {
    vendorId: vId, jobId, settings: a.settings, dueDate: dueFromTerms(vendor?.terms, date), supplierEmailId: row.id, messageId: row.message_id,
    receivedAt: row.received_at ? new Date(row.received_at).toISOString() : null, receipt,
  });
  if (draft) { bill.status = 'draft'; }
  const created = await records.createRecord(tx, sys, 'bills', bill, who);
  return created.id;
}

/** The time zone and purchase time of an email: { zone, at, day }. */
function purchaseTime(row, parsed, settings) {
  const zone = zoneFor(settings?.company?.province);
  const at = parsed.date && parsed.time ? zonedInstant(parsed.date, parsed.time, zone) : null;
  const day = parsed.date || dayIn(row.sent_at || row.received_at, zone);
  return { zone, at, day };
}

/**
 * Bill the Automatic day stop at this supplier (and the drives into and out of it) to the PO's job.
 * Idempotent: run again later, it puts back a job the phone resolved over it. Returns the link or null.
 */
export async function linkStops(tx, records, row, { billId, jobId, vendorIds, parsed, settings }) {
  if (!jobId || !vendorIds?.length) return null;
  const { zone, at, day } = purchaseTime(row, parsed, settings);
  if (!day) return null;
  // Entries around that day (a day either side covers time zones and late-night stops).
  const lo = new Date(Date.parse(`${day}T00:00:00Z`) - 36 * 3600_000).toISOString();
  const hi = new Date(Date.parse(`${day}T00:00:00Z`) + 60 * 3600_000).toISOString();
  const near = await list(tx, 'time_entries', "data->>'clockIn' >= $2 AND data->>'clockIn' < $3", [lo, hi]);
  const found = matchSupplierStops(near, { vendorIds, at, day, dayOf: (iso) => dayIn(iso, zone) });
  if (!found) return null;
  const entries = [found.stop, ...found.legs];
  const job = (await list(tx, 'jobs', 'id = $2', [jobId]))[0] || null;
  const codes = await list(tx, 'cost_codes');
  const costCodeId = defaultCostCode(job, codes) || null;
  const sys = systemPrincipal(tx.tenantId, SYSTEM_ID, SYSTEM_LABEL);
  const changed = [];
  for (const t of entries) {
    if (t.jobId === jobId && t.poBillId === billId && !t.autoPending) continue;
    await records.patchRecord(tx, sys, 'timeEntries', t.id, { jobId, costCodeId, autoPending: false, poBillId: billId }, null,
      sysWho(`${SYSTEM_LABEL}: supplier stop billed to the PO’s job`));
    changed.push(t.id);
  }
  return { entryIds: entries.map((t) => t.id), employeeId: found.stop.employeeId || null, stopId: found.stop.id, at: at || null, changed: changed.length, checkedAt: new Date().toISOString() };
}

/** Check the stop again later (the phone may not have sent it yet, or may resolve it over us). */
async function scheduleStopChecks(tx, id) {
  for (const m of STOP_RECHECKS_MIN) {
    await enqueue(tx, { kind: 'supplier_mail_stops', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id }, runAt: new Date(Date.now() + m * 60_000), dedupeKey: `supplier_mail_stops:${id}:${m}`, maxAttempts: 3 });
  }
}

/**
 * Read one stored email and file it (worker job supplier_mail_import). Returns { status, billId }.
 * @param {import('../db.js').Db} db
 */
export async function importSupplierEmail(db, records, store, { tenantId, id }) {
  const row = await db.withTenant({ tenantId }, async (tx) => (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [tenantId, id])).rows[0]);
  if (!row || row.status !== 'received') return { status: row?.status || 'missing' };
  // PDFs are read outside the transaction (it can take a second or two).
  const extraTexts = store ? await attachmentTexts(store, row.attachments) : [];
  return db.withTenant({ tenantId }, async (tx) => {
    const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id])).rows[0];
    if (!cur || cur.status !== 'received') return { status: cur?.status || 'missing' };
    // What was read from the attachments is kept, so filing it by hand later needs no PDF reading.
    const texts = [...extraTexts, ...(Array.isArray(cur.texts) ? cur.texts : [])].slice(0, 12).map((t) => ({ source: String(t.source).slice(0, 220), text: String(t.text).slice(0, 200_000) }));
    const a = { ...(await analyse(tx, { ...cur, texts: [] }, { extraTexts: texts })), store };
    const key = dedupeKey(a.parsed, a.vendor.vendorId);
    const match = { ...a.job, vendorId: a.vendor.vendorId, vendorIds: a.vendor.vendorIds, trusted: a.trusted };
    const dup = await findDuplicate(tx, cur, a, key);
    const save = (fields) => tx.query(
      `UPDATE supplier_emails SET texts = $3, parsed = $4, match = $5, status = $6, dedupe_key = $7, bill_id = $8, job_id = $9, note = $10, stop_link = $11,
              filed_at = CASE WHEN $6 = 'filed' THEN now() ELSE filed_at END, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, JSON.stringify(texts), JSON.stringify(parsedView(a.parsed)), JSON.stringify(match), fields.status, fields.status === 'duplicate' ? null : key,
        fields.billId || null, fields.jobId || null, fields.note || null, fields.stopLink ? JSON.stringify(fields.stopLink) : null]);
    if (dup) {
      await save({ status: 'duplicate', billId: dup.billId, note: 'Already filed: the same supplier invoice came in before.' });
      return { status: 'duplicate', billId: dup.billId };
    }
    const hold = holdReason(a);
    if (hold) {
      await save({ status: a.parsed.totalCents == null && !a.parsed.lines.length ? 'unreadable' : 'needs_job', note: hold });
      return { status: 'needs_job' };
    }
    let billId;
    try {
      billId = await tx.savepoint(() => createBill(tx, records, cur, a, { jobId: a.job.jobId }));
    } catch (e) {
      // The plan, a closed period or the record rules said no: a person files it.
      await save({ status: 'needs_job', note: `Couldn’t file it by itself: ${String(e?.message || 'refused').slice(0, 200)}` });
      return { status: 'needs_job' };
    }
    const stopLink = await linkStops(tx, records, cur, { billId, jobId: a.job.jobId, vendorIds: a.vendor.vendorIds.length ? a.vendor.vendorIds : [], parsed: a.parsed, settings: a.settings });
    await save({ status: 'filed', billId, jobId: a.job.jobId, note: `Filed on the job by ${a.job.reason}.`.slice(0, 500), stopLink });
    await scheduleStopChecks(tx, id);
    await appendAudit(tx, tenantId, {
      actor: { type: 'system', id: SYSTEM_ID, label: SYSTEM_LABEL }, action: 'supplier_mail.filed', collection: 'bills', recordId: billId,
      summary: `Supplier email filed on a job (${a.job.reason})${stopLink ? `, supplier stop billed to it` : ''}`.slice(0, 300),
    });
    return { status: 'filed', billId, stopLink };
  }, { write: true });
}

/** File an email on the job a person picked (Purchasing > From email). Returns { billId }. */
export async function fileSupplierEmail(tx, records, store, p, id, { jobId, vendorId = null }, { request = {} } = {}) {
  const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, id])).rows[0];
  if (!cur) throw notFound('No such email.');
  if (cur.status === 'filed' && cur.bill_id) throw new ApiError(409, 'already_filed', 'This email is already filed.');
  if (cur.status === 'duplicate') throw new ApiError(409, 'duplicate', 'This supplier invoice is already filed.');
  const job = (await list(tx, 'jobs', 'id = $2', [jobId]))[0];
  if (!job) throw new ApiError(422, 'no_job', 'That job does not exist.');
  const a = { ...(await analyse(tx, cur)), store };
  if (vendorId && !a.vendors.some((v) => v.id === vendorId)) throw new ApiError(422, 'no_vendor', 'That supplier does not exist.');
  const key = dedupeKey(a.parsed, vendorId || a.vendor.vendorId);
  const dup = await findDuplicate(tx, cur, { ...a, vendor: vendorId ? { ...a.vendor, vendorIds: [...new Set([vendorId, ...a.vendor.vendorIds])] } : a.vendor }, key);
  if (dup) throw new ApiError(409, 'duplicate', 'This supplier invoice is already filed.', { billId: dup.billId });
  // Nothing readable: a draft bill with the PDF attached, for the office to finish.
  const draft = a.parsed.totalCents == null && !a.parsed.lines.length;
  const by = p.actor?.label || 'the office';
  const billId = await createBill(tx, records, cur, a, { jobId, vendorId, by, draft });
  const vendorIds = [...new Set([vendorId || a.vendor.vendorId, ...a.vendor.vendorIds].filter(Boolean))];
  const stopLink = draft ? null : await linkStops(tx, records, cur, { billId, jobId, vendorIds, parsed: a.parsed, settings: a.settings });
  await tx.query(
    `UPDATE supplier_emails SET status = 'filed', bill_id = $3, job_id = $4, dedupe_key = $5, parsed = $6, match = COALESCE(match, '{}'::jsonb) || $7::jsonb,
            stop_link = $8, note = $9, filed_by = $10, filed_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
    [tx.tenantId, id, billId, jobId, key, JSON.stringify(parsedView(a.parsed)), JSON.stringify({ pickedBy: p.userId || null }), stopLink ? JSON.stringify(stopLink) : null,
      `Filed by ${by}.`.slice(0, 500), p.userId || null]);
  if (!draft) await scheduleStopChecks(tx, id);
  await appendAudit(tx, tx.tenantId, {
    actor: p.actor, request, action: 'supplier_mail.filed', collection: 'bills', recordId: billId,
    summary: `Supplier email filed on ${job.number || 'a job'}${stopLink ? ', supplier stop billed to it' : ''}`.slice(0, 300),
  });
  return { billId, draft, stopLink };
}

/** The later stop checks (worker job supplier_mail_stops). */
export async function recheckStops(db, records, { tenantId, id }) {
  return db.withTenant({ tenantId }, async (tx) => {
    const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id])).rows[0];
    if (!cur || cur.status !== 'filed' || !cur.bill_id || !cur.job_id) return null;
    const bill = (await list(tx, 'bills', 'id = $2', [cur.bill_id]))[0];
    // The office moved the bill to another job, or voided it: its job is the one that counts.
    if (!bill || bill.status === 'void') return null;
    const settings = await settingsOf(tx);
    const parsed = cur.parsed || {};
    const vendorIds = [...new Set([bill.vendorId, ...(cur.match?.vendorIds || [])].filter(Boolean))];
    const link = await linkStops(tx, records, cur, { billId: cur.bill_id, jobId: bill.jobId || cur.job_id, vendorIds, parsed: { date: parsed.date, time: parsed.time }, settings });
    if (link) await tx.query('UPDATE supplier_emails SET stop_link = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenantId, id, JSON.stringify(link)]);
    return link;
  }, { write: true });
}

/** Worker handlers. */
export function createSupplierMailHandlers({ records, store }) {
  return {
    supplier_mail_import: ({ db, job }) => importSupplierEmail(db, records, store, { tenantId: job.payload.tenantId, id: job.payload.id }),
    supplier_mail_stops: ({ db, job }) => recheckStops(db, records, { tenantId: job.payload.tenantId, id: job.payload.id }),
  };
}
