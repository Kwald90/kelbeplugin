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
// Invoices dropped in, scanned or picked up from a watched folder share this table, this worker job and
// the filing below (services/supplier-invoices.js, docs/office/supplier-invoices.md). They always wait
// for a person; only an email from a confirmed supplier files itself.
//
// Nothing here sends email or SMS, calls an AI model or spends money: an inbound email can only
// create records in its own company. Email content is untrusted and stays plain text.
import { randomInt } from 'node:crypto';
import { ApiError, notFound } from '../errors.js';
import { appendAudit } from './audit.js';
import { enqueue } from './queue.js';
import { systemPrincipal } from '../integrations/state.js';
import { htmlToText } from '../email/sanitize.js';
import { pdfRead } from '../email/pdf-text.js';
import { sheetRead } from '../email/sheet-text.js';
import { invoiceParts } from './invoice-split.js';
import { XLSX } from '../email/file-kind.js';
import { zoneFor, dayIn } from '../../../electrical-app/js/lib/closing.js';
import { defaultCostCode } from '../../../electrical-app/js/lib/cost-codes.js';
import { dueFromTerms } from '../../../electrical-app/js/lib/purchasing.js';
import {
  parseSupplierEmail, matchVendor, vendorFromEmail, matchJob, billFromEmail, dedupeKey, senderTrusted,
  matchSupplierStops, zonedInstant, domainOf, parseSupplierText, vendorInText, vendorNamed, inCanadian, checkTotals,
} from '../../../electrical-app/js/lib/supplier-mail.js';
import { packRows, readDocument, rowsText, sheetRows, unpackRows } from '../../../electrical-app/js/lib/invoice-table.js';
import { plainText, senderRows } from '../../../electrical-app/js/lib/invoice-fields.js';
import { normPart, partIndex } from '../../../electrical-app/js/lib/parts.js';
import { switchOn } from '../../../electrical-app/js/lib/modules.js';
import { shelfable } from '../../../electrical-app/js/lib/shelf.js';
import { shelveLines } from './shelf.js';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no l, o, 0, 1: read aloud and typed without mistakes
export const TOKEN_RE = /^[a-z2-9]{12}$/;
const LOCAL_PART = /^bills-([a-z0-9]{1,40})$/;
export const MAX_KEEP_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const RECEIPT_MAX_BYTES = Math.floor(1.8 * 1024 * 1024); // the bill's own PDF copy (lib/purchasing.js RECEIPT_MAX_CHARS)
const KEEP_TYPES = new Set(['application/pdf', 'text/html', 'text/plain', 'text/csv', 'image/png', 'image/jpeg', XLSX]);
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
const isXlsxName = (n) => /\.xlsx$/i.test(String(n || ''));
/** Is an attachment worth keeping for a supplier invoice? (PDF, HTML, text and photos, under the cap.) */
export function keepAttachment(a) {
  const type = typeOf(a);
  return KEEP_TYPES.has(type) && a.bytes?.byteLength > 0 && a.bytes.byteLength <= MAX_FILE_BYTES && !(a.inline && type.startsWith('image/'));
}
const typeOf = (a) => (a.contentType !== 'application/octet-stream' ? a.contentType : isPdfName(a.filename) ? 'application/pdf' : isXlsxName(a.filename) ? XLSX : a.contentType);

/** HTML as text with table cells kept apart (a tab between cells), for reading an order table. */
export function htmlTableText(html) {
  const marked = String(html || '').slice(0, 3_000_000).replace(/<\/(td|th)\s*>/gi, '&#9;</$1>');
  return htmlToText(marked).replace(/\t+/g, '\t');
}

const ENTITY = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#160': ' ' };
/** The table rows of a web page (an emailed order, or an ".xls" that is really HTML), empty cells kept in place. */
export function htmlRows(html) {
  const cell = (s) => s.slice(-5000).replace(/^[^<]*>/, '').replace(/<[^<>]*>/g, ' ').replace(/&(#?\w{1,6});/g, (m, e) => ENTITY[e.toLowerCase()] ?? m).replace(/\s+/g, ' ').trim();
  return sheetRows(String(html || '').slice(0, 3_000_000).split(/<tr[\s>]/i).slice(1, 4001)
    .map((tr) => tr.split(/<\/tr\s*>/i, 1)[0].split(/<\/t[dh]\s*>/i).slice(0, -1).slice(0, 60).map(cell)));
}

/** Rows as kept in supplier_emails.tables: [{ source, rows }], or [] when they would be too big. */
export function keepTables(texts) {
  const out = [];
  let size = 0;
  for (const t of texts) {
    if (!t.rows?.length) continue;
    const rows = packRows(t.rows);
    size += JSON.stringify(rows).length;
    if (size > 3_000_000 || out.length >= 12) break;
    out.push({ source: String(t.source).slice(0, 220), rows });
  }
  return out;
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
  const tables = message.html ? keepTables([{ source: 'html', rows: htmlRows(message.html) }]) : [];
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
          `INSERT INTO supplier_emails (tenant_id, message_id, from_address, from_name, subject, sent_at, body_text, texts, raw_key, attachments, auth, status, tables)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (tenant_id, message_id) WHERE message_id IS NOT NULL DO NOTHING RETURNING id`,
          [tenantId, message.messageId || null, (message.from?.address || envelope.from || '').slice(0, 320) || null, (message.from?.name || '').slice(0, 300) || null,
            String(message.subject || '').slice(0, 1000), message.date || null, bodyText, JSON.stringify(texts), rawFile?.key || null, JSON.stringify(attachments),
            JSON.stringify({ spf: auth.spf || null, dkim: auth.dkim || null, spamScore }), junk ? 'junk' : 'received', JSON.stringify(tables)]);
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

/** Text (and the rows, with their positions) of the kept PDFs, sheets and text files, for the parser. */
export async function attachmentTexts(store, attachments) {
  const out = [];
  for (const [att, a] of (attachments || []).slice(0, MAX_KEEP_FILES).entries()) {
    try {
      if (a.contentType === 'application/pdf') {
        const t = await pdfRead(await store.read(a.key));
        // One invoice out of a longer file: its own pages only.
        const only = a.pages?.length ? a.pages.map((n) => t.pageRows[n - 1]).filter(Boolean) : t.pageRows, rows = a.pages?.length ? only.flat() : t.rows;
        if (t.text.trim()) out.push({ source: `pdf:${a.filename}`, text: a.pages?.length ? rowsText(rows) : t.text, rows, att, pageRows: only, ...(a.pages?.length ? {} : { pages: t.pages, pagesRead: t.pagesRead }), ...(t.made ? { made: t.made } : {}) });
      } else if (a.contentType === 'text/html') {
        const html = (await store.read(a.key)).toString('utf8');
        out.push({ source: `html:${a.filename}`, text: htmlTableText(html).slice(0, 200_000), rows: htmlRows(html) });
      } else if (a.contentType === XLSX || a.contentType === 'text/csv') {
        for (const s of await sheetRead(await store.read(a.key))) {
          if (a.sheet != null && s.name !== a.sheet) continue;
          const rows = sheetRows(s.rows);
          if (rows.length) out.push({ source: `sheet:${a.filename}${s.name ? `:${s.name}` : ''}`, text: rowsText(rows).slice(0, 200_000), rows, att, sheet: s.name || '' });
        }
      } else if (a.contentType === 'text/plain') {
        out.push({ source: `text:${a.filename}`, text: (await store.read(a.key)).toString('utf8').slice(0, 200_000) });
      }
    } catch { /* a file that can't be read just adds no text */ }
  }
  return out;
}

/** Everything the parser and the matcher see for one stored email. */
function emailTexts(row, extra = []) {
  const kept = new Map((Array.isArray(row.tables) ? row.tables : []).map((t) => [t.source, t.rows]));
  const texts = [...extra, ...(Array.isArray(row.texts) ? row.texts : [])].map((t) => {
    if (t.rows || !kept.has(t.source)) return t;
    const rows = unpackRows(kept.get(t.source));
    // A PDF's text is its rows, and those are read without the second printing of bold words.
    return { ...t, rows, ...(String(t.source).startsWith('pdf:') && rows.length ? { text: rowsText(rows) } : {}) };
  });
  if (row.body_text) texts.push({ source: 'body', text: row.body_text });
  return texts;
}

/** The company's remembered columns: { signature: { columns, vendorId } }. */
export async function layoutsOf(tx) {
  const { rows } = await tx.query('SELECT signature, columns, vendor_id FROM supplier_layouts WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 500', [tx.tenantId]);
  return Object.fromEntries(rows.map((r) => [r.signature, { columns: r.columns, vendorId: r.vendor_id }]));
}

/** A person's (or the AI's) reading, in the shape the parser gives. */
export function readingFromDraft(d) {
  const out = {
    supplier: d.supplier ? { key: d.supplierKey || null, name: d.supplier, by: 'person' } : null, branch: d.branch || null, po: d.po || null, jobRef: d.jobRef || null,
    number: d.number || null, orderNumber: d.orderNumber || null, account: d.account || null, date: d.date || null, time: d.time || null,
    currency: d.currency || null, rate: d.rate || null, docType: d.docType || null, dateOr: d.dateOr || null, dueDate: d.dueDate || null, terms: d.terms || null, totalWorkedOut: Boolean(d.totalWorkedOut),
    lines: (d.lines || []).map((l) => ({ ...l, unitCents: l.qty ? Math.round(l.amountCents / l.qty) : l.amountCents, checked: l.checked !== false, flags: Array.isArray(l.flags) ? l.flags : [] })),
    subtotalCents: d.subtotalCents ?? null, taxes: (d.taxes || []).map((t) => ({ id: t.id, label: t.label || t.id, cents: t.cents })), totalCents: d.totalCents ?? null,
    charges: d.charges || [], paid: Boolean(d.paid), paidWith: d.paidWith || null, credit: Boolean(d.credit), warnings: [...(d.notes || [])], sources: [],
  };
  checkTotals(out);
  return out;
}

/** Read an email and decide where it goes (no writes). */
export async function analyse(tx, row, { extraTexts = [] } = {}) {
  const texts = emailTexts(row, extraTexts);
  const [vendors, jobs, clients, settings, layouts] = [await list(tx, 'vendors'), await list(tx, 'jobs'), await list(tx, 'clients'), await settingsOf(tx), row.draft ? {} : await layoutsOf(tx)];
  const own = [settings?.company?.name, settings?.company?.legalName].filter(Boolean);
  const parsed = row.draft ? readingFromDraft(row.draft) : parseSupplierEmail({
    texts, from: row.from_address || '', fromName: row.from_name || '', subject: row.source && row.source !== 'email' ? '' : row.subject || '', sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null,
    read: (t, hints) => (t.rows?.length ? readDocument({ text: t.text, rows: t.rows, layouts, hints: { ...hints, own, made: t.made || null } }) : parseSupplierText(t.text, hints)),
  });
  let v = matchVendor(parsed, vendors, { from: row.from_address || '' });
  if (row.draft?.vendorId && vendors.some((x) => x.id === row.draft.vendorId)) v = { vendorId: row.draft.vendorId, vendorIds: [...new Set([row.draft.vendorId, ...v.vendorIds])], by: 'person' };
  else if (!v.vendorId && !parsed.supplier?.key) {
    // A supplier the reader has no list entry for: the company's own supplier record with the name on the letterhead,
    // one named on the page (never in the ship-to block), or the one this table heading belonged to last time.
    const page = (t) => (t.rows?.length ? plainText(parsed.supplier ? senderRows(t.rows).slice(0, 15) : senderRows(t.rows)) : t.text);
    const id = vendorNamed(parsed.supplier?.name, vendors) || (row.draft && parsed.supplier ? null : vendorInText(texts.map(page).join('\n'), vendors) || layouts[parsed.layout?.signature]?.vendorId) || null;
    if (id && vendors.some((x) => x.id === id && x.active !== false)) v = { vendorId: id, vendorIds: [id], by: 'name' };
  }
  const job = matchJob(parsed, { jobs, clients });
  const ownDomain = domainOf(settings?.company?.email);
  const trusted = (row.source && row.source !== 'email') || senderTrusted({
    from: row.from_address || '', dkim: row.auth?.dkim, spf: row.auth?.spf, supplierKey: parsed.supplier?.key,
    vendorEmails: vendors.filter((x) => v.vendorIds.includes(x.id)).map((x) => x.email).filter(Boolean), ownDomains: ownDomain ? [ownDomain] : [],
  });
  return { parsed, vendors, jobs, settings, vendor: v, job, trusted, source: row.source || 'email' };
}

/** What a person still has to look at before filing: [] means ready. Codes, worded by the screens. */
export function openQuestions(a) {
  const p = a.parsed, out = [];
  if (!a.vendor.vendorId && !p.supplier) out.push('supplier');
  if (!p.number && !p.orderNumber) out.push('number');
  if (!p.date) out.push('date'); else if (p.dateOr) out.push('dateOr');
  if (a.source !== 'email' && p.docType && p.docType !== 'invoice') out.push('kind');
  if (p.currency === 'USD' && !(p.rate > 0)) out.push('rate');
  if (!p.lines.length && !(p.chargesCents && p.addsUp)) out.push('lines'); // reels sent back: a charge and nothing bought
  if (p.lines.some((l) => l.checked === false)) out.push('check');
  if (!p.addsUp) out.push('totals');
  if (p.credit) out.push('credit');
  return out;
}

/** Why an email was not filed by itself, in a sentence for the From email list. */
function holdReason(a) {
  if (a.parsed.credit) return 'A credit from the supplier: check it and pick the job.';
  if (!a.parsed.totalCents && !a.parsed.lines.length) return 'Couldn’t read the amounts. Open the PDF and enter it by hand.';
  if (!a.trusted) return 'The sender couldn’t be confirmed as the supplier. Check it before filing.';
  if (!a.parsed.addsUp) return 'The amounts don’t add up. Check it and pick the job.';
  if (a.parsed.currency === 'USD' && !(a.parsed.rate > 0)) return 'In US dollars. Open it and set the exchange rate.';
  if (!a.vendor.vendorId && (!a.parsed.supplier || a.parsed.supplier.by === 'letterhead')) return 'Unknown supplier. Check the name and pick the job to file it.';
  if (!a.job.confident) return a.job.candidates.length ? `Not sure which job “${a.parsed.po || a.parsed.jobRef}” is.` : a.job.reason;
  return null;
}

/** What the matcher found, for the row and the screens. */
const matchView = (a) => ({ ...a.job, vendorId: a.vendor.vendorId, vendorIds: a.vendor.vendorIds, vendorBy: a.vendor.by, trusted: a.trusted, open: openQuestions(a) });

const KIND_NOTE = { order: 'an order confirmation, not an invoice', quote: 'a quote, not an invoice', packing: 'a packing slip, not an invoice', statement: 'a statement, not an invoice' };
/** The line under an uploaded invoice in the list. */
export function uploadNote(a, texts = [], attachments = []) {
  const p = a.parsed;
  if (p.totalCents == null && !p.lines.length) {
    return texts.some((t) => String(t.text || '').trim()) ? 'Couldn’t find the lines or the total. Say which column is which, read it with AI, or type it in.'
      : (attachments || []).some((x) => x.contentType === 'application/pdf' || /^image\//.test(x.contentType || '')) ? 'This is a picture, so there is no text to read. Read it with AI or type it in.'
        : 'There is nothing to read in this file. Check it opens and has the invoice in it, or type it in.';
  }
  const open = openQuestions(a);
  if (!open.length) return 'Ready to file.';
  const word = { supplier: 'pick the supplier', number: 'no invoice number', date: 'no date', dateOr: 'check which way the date goes', kind: KIND_NOTE[p.docType] || 'not an invoice', rate: 'in US dollars, set the exchange rate', lines: 'no lines found', check: ((n) => `${n} line${n === 1 ? '' : 's'} to check`)(p.lines.filter((l) => l.checked === false).length), totals: 'the amounts don’t add up', credit: 'this is a credit' };
  const s = open.map((k) => word[k]).join(', ');
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

const dupNote = (dup) => (dup.billId ? 'Already filed: the same supplier invoice came in before.' : 'The same invoice is on the list already, from another file.');

/** What a waiting copy still needs, for picking the better one of two: fewer open questions, then the PDF over a sheet. */
const roughness = (open, attachments) => (open?.length || 0) * 2 + ((attachments || []).some((x) => x.contentType === 'application/pdf') ? 0 : 1);

/**
 * findDuplicate, but the same invoice waiting twice (a PDF and an Excel file of it) keeps the copy that reads
 * better: the other one becomes the duplicate. A copy a person corrected, or one that is filed, stays.
 */
async function duplicateOf(tx, row, a, key) {
  const dup = await findDuplicate(tx, row, a, key);
  if (!dup?.mailId || dup.billId) return dup;
  const other = (await tx.query("SELECT id, match, attachments FROM supplier_emails WHERE tenant_id = $1 AND id = $2 AND status = 'needs_job' AND draft IS NULL FOR UPDATE", [tx.tenantId, dup.mailId])).rows[0];
  if (!other || roughness(openQuestions(a), row.attachments) >= roughness(other.match?.open, other.attachments)) return dup;
  await tx.query("UPDATE supplier_emails SET status = 'duplicate', dedupe_key = NULL, note = 'The same invoice came in again and reads better there, so that one is on the list.', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tx.tenantId, other.id]);
  return findDuplicate(tx, row, a, key);
}

async function findDuplicate(tx, row, a, key) {
  if (key) {
    // A filed one whose bill was voided or deleted since no longer holds the number (the index is unique).
    await tx.query(`UPDATE supplier_emails e SET dedupe_key = NULL WHERE e.tenant_id = $1 AND e.dedupe_key = $2 AND e.status = 'filed' AND e.id <> $3
        AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.tenant_id = e.tenant_id AND b.id = e.bill_id AND b.deleted_at IS NULL AND b.status IS DISTINCT FROM 'void')`, [tx.tenantId, key, row.id]);
    const d = await tx.query("SELECT id, bill_id FROM supplier_emails WHERE tenant_id = $1 AND dedupe_key = $2 AND status IN ('filed', 'needs_job') AND id <> $3 LIMIT 1", [tx.tenantId, key, row.id]);
    if (d.rows[0]) return { billId: d.rows[0].bill_id || null, mailId: d.rows[0].id };
  }
  const number = String(a.parsed.number || a.parsed.orderNumber || '').trim().toLowerCase();
  if (number && a.vendor.vendorIds.length) {
    const b = await tx.query("SELECT id FROM bills WHERE tenant_id = $1 AND deleted_at IS NULL AND vendor_id = ANY($2) AND lower(data->>'number') = $3 AND status IS DISTINCT FROM 'void' LIMIT 1",
      [tx.tenantId, a.vendor.vendorIds, number]);
    if (b.rows[0]) return { billId: b.rows[0].id };
  }
  return null;
}

const LINE_FIELDS = ['qty', 'uom', 'partNo', 'description', 'unitCents', 'amountCents', 'price', 'per', 'checked', 'flags', 'discountPct', 'mfrNo', 'upc', 'backordered', 'job', 'itemId', 'jobId', 'costType'];
/** The stored parse: what the screens show (no raw text). */
export const parsedView = (p) => ({
  supplier: p.supplier?.name || null, supplierKey: p.supplier?.key || null, ...(p.supplier?.by === 'letterhead' ? { supplierGuess: true } : {}),
  ...Object.fromEntries(['currency', 'rate', 'dateOr', 'dueDate', 'terms', 'totalWorkedOut'].filter((k) => p[k]).map((k) => [k, p[k]])), ...(p.docType && p.docType !== 'invoice' ? { docType: p.docType } : {}), branch: p.branch, po: p.po, jobRef: p.jobRef, number: p.number, orderNumber: p.orderNumber,
  date: p.date, time: p.time, lines: p.lines.slice(0, 200).map((l) => Object.fromEntries(LINE_FIELDS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]]))),
  subtotalCents: p.subtotalCents, taxes: p.taxes, totalCents: p.totalCents, paid: p.paid, paidWith: p.paidWith, credit: p.credit, addsUp: p.addsUp, warnings: p.warnings, sources: p.sources,
  ...(p.charges?.length ? { charges: p.charges, chargesCents: p.chargesCents || 0 } : {}), ...(p.layout ? { layout: p.layout } : {}), ...(p.backorders?.length ? { backorders: p.backorders.slice(0, 100) } : {}),
});

/** Which reader the lines came from, for supplier_emails.read_by. */
const readBy = (row, p) => (row.draft ? row.read_by || 'person' : p.readBy === 'table' ? 'table' : 'text');

/**
 * Lines with the price-book item each one is (js/lib/parts.js): the one a person picked, else the item
 * that carries this supplier's part number, its barcode or its SKU. Only items that could match are read.
 */
async function withItems(tx, lines, vendorId, vendors) {
  const nums = [...new Set(lines.flatMap((l) => [normPart(l.partNo), normPart(l.mfrNo)]).filter(Boolean))];
  const codes = [...new Set(lines.map((l) => String(l.upc || '').replace(/\D/g, '')).filter(Boolean))];
  const picked = [...new Set(lines.map((l) => l.itemId).filter(Boolean))];
  if (!nums.length && !codes.length && !picked.length) return lines;
  const items = await list(tx, 'items', `(id = ANY($2) OR data ? 'supplierParts' OR data ? 'mergedInto' OR regexp_replace(upper(COALESCE(data->>'sku', '')), '[^A-Z0-9]', '', 'g') = ANY($3)
    OR regexp_replace(upper(COALESCE(data->>'supplierSku', '')), '[^A-Z0-9]', '', 'g') = ANY($3) OR regexp_replace(COALESCE(data->>'barcode', ''), '\\D', '', 'g') = ANY($4))`, [picked, nums, codes]);
  const ix = partIndex({ items, vendors });
  return lines.map((l) => ({ ...l, itemId: ix.resolve(l, vendorId).itemId || null }));
}

/**
 * The bill for an email on a job, through the records service as the system actor (so sync, the
 * audit log and QuickBooks, when connected, see it like any bill). Creates the supplier record when
 * the company has none for that wholesaler.
 */
async function createBill(tx, records, row, a, { jobId, vendorId = null, by = null, draft = false, shelf = false }) {
  const label = row.source === 'email' ? SYSTEM_LABEL : 'Supplier invoice';
  const sys = systemPrincipal(tx.tenantId, SYSTEM_ID, label);
  const who = sysWho(by ? `${label}, filed by ${by}` : label);
  let vId = vendorId || a.vendor.vendorId;
  if (!vId) {
    const v = vendorFromEmail(a.parsed, { from: row.from_address || '' })
      || { name: (row.from_name || domainOf(row.from_address) || 'Supplier').slice(0, 100), email: '', active: true };
    v.notes = row.source === 'email' ? 'Added from a supplier email.' : 'Added from a supplier invoice.';
    vId = (await records.createRecord(tx, sys, 'vendors', v, who)).id;
  }
  const vendor = a.vendors.find((x) => x.id === vId);
  const pdf = (row.attachments || []).find((x) => ['application/pdf', 'image/jpeg', 'image/png'].includes(x.contentType) && x.size <= RECEIPT_MAX_BYTES && !x.pages);
  let receipt = null;
  if (pdf && a.store) {
    try { receipt = { dataUrl: `data:${pdf.contentType};base64,${(await a.store.read(pdf.key)).toString('base64')}`, name: String(pdf.filename || 'invoice.pdf').slice(0, 200), takenAt: new Date(row.received_at || Date.now()).toISOString() }; } catch { receipt = null; }
  }
  const date = a.parsed.date || dayIn(row.sent_at || row.received_at, zoneFor(a.settings?.company?.province)) || null;
  const parsed = inCanadian(a.parsed);
  const lines = await withItems(tx, parsed.lines, vId, vendor ? a.vendors : [...a.vendors, { id: vId, name: a.parsed.supplier?.name || '' }]);
  const bill = billFromEmail({ ...parsed, date, lines }, {
    vendorId: vId, jobId, settings: a.settings, dueDate: a.parsed.dueDate || dueFromTerms(a.parsed.terms, date) || dueFromTerms(vendor?.terms, date), supplierEmailId: row.id, messageId: row.message_id,
    receivedAt: row.received_at ? new Date(row.received_at).toISOString() : null, receipt, source: row.source || 'email', file: row.source && row.source !== 'email' ? row.subject : null,
  });
  if (draft) { bill.status = 'draft'; }
  // Straight onto the shelf: everything on it that isn't for a job (services/shelf.js).
  else if (shelf) bill.lines = (await shelveLines(tx, records, { sys, who }, bill, (l) => (shelfable(l, bill) ? { on: true } : null), { settings: a.settings })).lines;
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
  const { row, layouts } = await db.withTenant({ tenantId }, async (tx) => ({ row: (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [tenantId, id])).rows[0], layouts: await layoutsOf(tx) }));
  if (!row || row.status !== 'received') return { status: row?.status || 'missing' };
  // PDFs are read outside the transaction (it can take a second or two). One invoice out of a longer file came with its own text.
  const read = store && !row.part_of ? await attachmentTexts(store, row.attachments) : [];
  const parts = row.part_of ? null : invoiceParts(read, { layouts });
  if (parts) return splitInvoices(db, { tenantId, id }, parts, read);
  const long = read.find((t) => t.pages > t.pagesRead);
  return db.withTenant({ tenantId }, async (tx) => {
    const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id])).rows[0];
    if (!cur || cur.status !== 'received') return { status: cur?.status || 'missing' };
    // Its invoices are in already, and this time the file could not be read: they stay as they are.
    if (!cur.part_of && (await tx.query("UPDATE supplier_emails e SET status = 'split' WHERE tenant_id = $1 AND id = $2 AND EXISTS (SELECT 1 FROM supplier_emails c WHERE c.tenant_id = $1 AND c.part_of = e.id)", [tenantId, id])).rowCount) return { status: 'split', parts: 0 };
    // What was read from the attachments is kept, so filing it by hand later needs no PDF reading.
    const texts = [...read, ...(Array.isArray(cur.texts) ? cur.texts : [])].slice(0, 12).map((t) => ({ source: String(t.source).slice(0, 220), text: String(t.text).slice(0, 200_000), ...(t.made ? { made: t.made } : {}) }));
    const tables = [...keepTables(read), ...(Array.isArray(cur.tables) ? cur.tables : [])].slice(0, 12);
    const a = { ...(await analyse(tx, { ...cur, texts, tables })), store };
    const key = dedupeKey(a.parsed, a.vendor.vendorId);
    const match = matchView(a);
    const dup = await duplicateOf(tx, cur, a, key);
    const save = (fields) => tx.query(
      `UPDATE supplier_emails SET texts = $3, parsed = $4, match = $5, status = $6, dedupe_key = $7, bill_id = $8, job_id = $9, note = $10, stop_link = $11,
              tables = $12, read_by = $13, filed_at = CASE WHEN $6 = 'filed' THEN now() ELSE filed_at END, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, JSON.stringify(texts), JSON.stringify(parsedView(a.parsed)), JSON.stringify(match), fields.status, fields.status === 'duplicate' ? null : key,
        fields.billId || null, fields.jobId || null, fields.note || null, fields.stopLink ? JSON.stringify(fields.stopLink) : null, JSON.stringify(tables), readBy(cur, a.parsed)]);
    if (dup) {
      await save({ status: 'duplicate', billId: dup.billId, note: dupNote(dup) });
      return { status: 'duplicate', billId: dup.billId };
    }
    // A dropped, scanned or watched-folder invoice always waits for a person.
    const said = cur.source === 'email' ? holdReason(a) : uploadNote(a, texts, cur.attachments);
    const hold = long ? `${said || 'Check it.'} Only the first ${long.pagesRead} of ${long.pages} pages were read.` : said;
    if (hold) {
      await save({ status: a.parsed.totalCents == null && !a.parsed.lines.length ? 'unreadable' : 'needs_job', note: hold });
      return { status: a.parsed.totalCents == null && !a.parsed.lines.length ? 'unreadable' : 'needs_job' };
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

/**
 * Several invoices in one file: a row for each, with its own pages or sheet, read by the same job as any other.
 * The row the file came in on stays behind as their parent, on no list. When the same file is dropped in again
 * (againIfMissing in supplier-invoices.js) what is waiting or filed stays as it is, one that was taken off the
 * list comes back as read now, and an invoice that never came in is added.
 */
async function splitInvoices(db, { tenantId, id }, parts, read = []) {
  return db.withTenant({ tenantId }, async (tx) => {
    const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id])).rows[0];
    if (!cur || cur.status !== 'received') return { status: cur?.status || 'missing' };
    const subject = String(cur.subject || '');
    const had = (await tx.query('SELECT id, status, part_no, attachments FROM supplier_emails WHERE tenant_id = $1 AND part_of = $2 ORDER BY part_no', [tenantId, id])).rows.map((r) => ({ ...r, a: r.attachments?.[0] || {} }));
    let next = Math.max(0, ...had.map((r) => r.part_no)), added = 0;
    for (const p of parts) {
      const { att, label, pages, sheet, only, texts, unread } = p;
      const same = had.filter((r) => r.a.key === cur.attachments[att]?.key && (pages ? r.a.pages?.some((n) => pages.includes(n)) : (r.a.sheet || '') === (sheet || '') && (r.a.only || '') === (only || '')));
      if (same.some((r) => r.status !== 'dismissed')) continue;
      added++;
      const a = { ...cur.attachments[att], ...(pages ? { pages } : {}), ...(sheet ? { sheet } : {}), ...(only ? { only } : {}) };
      const name = (cur.source === 'email' || !label ? subject : `${subject.slice(0, 900)} (${label})`).slice(0, 1000);
      const words = JSON.stringify(texts.map((t) => ({ source: String(t.source).slice(0, 220), text: t.text, ...(t.made ? { made: t.made } : {}) })));
      const status = unread ? 'unreadable' : 'received', note = unread ? `Fishtape reads the first ${pages[0] - 1} pages of a file. Save these pages as their own PDF and drop it in.` : null;
      const { rows } = same.length ? await tx.query(
        `UPDATE supplier_emails SET subject = $3, texts = $4, attachments = $5, tables = $6, status = $7, note = $8, draft = NULL, read_by = NULL, parsed = DEFAULT, match = DEFAULT, dedupe_key = NULL, bill_id = NULL, job_id = NULL, updated_at = now()
          WHERE tenant_id = $1 AND id = $2 RETURNING id`, [tenantId, same[0].id, name, words, JSON.stringify([a]), JSON.stringify(keepTables(texts)), status, note]) : await tx.query(
        `INSERT INTO supplier_emails (tenant_id, from_address, from_name, subject, sent_at, received_at, texts, attachments, auth, status, tables, source, uploaded_by, folder_key_id, part_of, part_no, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $16, $10, $11, $12, $13, $14, $15, $17) RETURNING id`,
        [tenantId, cur.from_address, cur.from_name, name, cur.sent_at, cur.received_at, words, JSON.stringify([a]), cur.auth ? JSON.stringify(cur.auth) : null,
          JSON.stringify(keepTables(texts)), cur.source, cur.uploaded_by, cur.folder_key_id, id, ++next, status, note]);
      if (unread) continue;
      await enqueue(tx, { kind: 'supplier_mail_import', tenantId, payload: { tenantId, id: rows[0].id }, dedupeKey: `supplier_mail_import:${rows[0].id}`, maxAttempts: 4 });
    }
    // How much of the file was read, so dropping it in again knows whether there is more.
    const files = cur.attachments.map((x, n) => { const t = read.find((r) => r.att === n && r.pages); return t ? { ...x, pageCount: t.pages, pagesRead: t.pagesRead } : x; });
    await tx.query("UPDATE supplier_emails SET status = 'split', note = $3, attachments = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, id, `${parts.filter((p) => !p.unread).length} invoices in it.`, JSON.stringify(files)]);
    return { status: 'split', parts: added };
  }, { write: true });
}

/** Read a waiting invoice again (a new column layout, a corrected or AI reading) and store the result. */
export async function rereadInvoice(tx, id, { row = null } = {}) {
  const cur = row || (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, id])).rows[0];
  if (!cur || !['received', 'needs_job', 'unreadable', 'duplicate'].includes(cur.status)) return null;
  const a = await analyse(tx, cur);
  const key = dedupeKey(a.parsed, a.vendor.vendorId);
  const dup = await duplicateOf(tx, cur, a, key);
  const status = dup ? 'duplicate' : a.parsed.totalCents == null && !a.parsed.lines.length ? 'unreadable' : 'needs_job';
  const note = dup ? dupNote(dup) : cur.source === 'email' ? holdReason(a) || 'Ready to file.' : uploadNote(a, cur.texts || [], cur.attachments);
  const { rows } = await tx.query(
    `UPDATE supplier_emails SET parsed = $3, match = $4, status = $5, dedupe_key = $6, bill_id = $7, note = $8, read_by = $9, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tx.tenantId, cur.id, JSON.stringify(parsedView(a.parsed)), JSON.stringify(matchView(a)), status, dup ? null : key, dup?.billId || null, note, readBy(cur, a.parsed)]);
  return rows[0];
}

/**
 * File an invoice as a bill, on the job a person picked. An uploaded one may go in without a job (stock, or
 * every line with its own job). `force` files it although one with the same number is filed already. Returns { billId }.
 */
export async function fileSupplierEmail(tx, records, store, p, id, { jobId = null, vendorId = null, force = false, shelf = false }, { request = {} } = {}) {
  const cur = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, id])).rows[0];
  if (!cur) throw notFound('No such email.');
  if (cur.status === 'filed' && cur.bill_id) throw new ApiError(409, 'already_filed', 'This email is already filed.');
  if (cur.status === 'duplicate' && !force) throw new ApiError(409, 'duplicate', 'This supplier invoice is already filed.', { billId: cur.bill_id || null });
  // Normally read within seconds. After a few minutes something is wrong with the reading: let a person go on.
  if (cur.status === 'received' && Date.now() - new Date(cur.received_at).getTime() < 3 * 60_000) throw new ApiError(409, 'still_reading', 'This invoice is still being read. Try again in a moment.');
  const job = jobId ? (await list(tx, 'jobs', 'id = $2', [jobId]))[0] : null;
  if (jobId && !job) throw new ApiError(422, 'no_job', 'That job does not exist.');
  const a = { ...(await analyse(tx, cur)), store };
  if (vendorId && !a.vendors.some((v) => v.id === vendorId)) throw new ApiError(422, 'no_vendor', 'That supplier does not exist.');
  // US dollars filed as Canadian would be wrong in every price and job cost, so this one can't be forced.
  if (a.parsed.currency === 'USD' && !(a.parsed.rate > 0) && (a.parsed.totalCents != null || a.parsed.lines.length)) throw new ApiError(422, 'rate_needed', 'This invoice is in US dollars. Set the exchange rate first.');
  const lineJobs = [...new Set(a.parsed.lines.map((l) => l.jobId).filter(Boolean))];
  if (lineJobs.some((j) => !a.jobs.some((x) => x.id === j))) throw new ApiError(422, 'no_job', 'A line is on a job that no longer exists.');
  const key = dedupeKey(a.parsed, vendorId || a.vendor.vendorId);
  const dup = force ? null : await findDuplicate(tx, cur, { ...a, vendor: vendorId ? { ...a.vendor, vendorIds: [...new Set([vendorId, ...a.vendor.vendorIds])] } : a.vendor }, key);
  if (dup) throw new ApiError(409, 'duplicate', 'This supplier invoice is already filed.', { billId: dup.billId });
  // Nothing readable: a draft bill with the PDF attached, for the office to finish.
  const draft = a.parsed.totalCents == null && !a.parsed.lines.length;
  const by = p.actor?.label || 'the office';
  const billId = await createBill(tx, records, cur, a, { jobId, vendorId, by, draft, shelf: shelf && switchOn(a.settings, 'shelf') });
  const vendorIds = [...new Set([vendorId || a.vendor.vendorId, ...a.vendor.vendorIds].filter(Boolean))];
  const stopLink = draft ? null : await linkStops(tx, records, cur, { billId, jobId, vendorIds, parsed: a.parsed, settings: a.settings });
  await tx.query(
    `UPDATE supplier_emails SET status = 'filed', bill_id = $3, job_id = $4, dedupe_key = $5, parsed = $6, match = COALESCE(match, '{}'::jsonb) || $7::jsonb,
            stop_link = $8, note = $9, filed_by = $10, filed_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
    [tx.tenantId, id, billId, jobId || (lineJobs.length === 1 ? lineJobs[0] : null), force ? null : key, JSON.stringify(parsedView(a.parsed)), JSON.stringify({ pickedBy: p.userId || null }), stopLink ? JSON.stringify(stopLink) : null,
      `Filed by ${by}.`.slice(0, 500), p.userId || null]);
  if (!draft && jobId) await scheduleStopChecks(tx, id);
  await appendAudit(tx, tx.tenantId, {
    actor: p.actor, request, action: 'supplier_mail.filed', collection: 'bills', recordId: billId,
    summary: `Supplier ${cur.source === 'email' ? 'email' : 'invoice'} ${a.parsed.number ? `${a.parsed.number} ` : ''}filed${job ? ` on ${job.number || 'a job'}` : lineJobs.length ? ` on ${lineJobs.length} job(s)` : ' without a job'}${stopLink ? ', supplier stop billed to it' : ''}`.slice(0, 300),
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

/**
 * Worker handlers. `readPicture` (services/invoice-ai.js, wired in worker.js) reads a scan with the company's
 * own AI account when an owner turned that on; without it nothing here calls an AI.
 */
export function createSupplierMailHandlers({ records, store, readPicture = null }) {
  return {
    supplier_mail_import: async ({ db, job }) => {
      const ref = { tenantId: job.payload.tenantId, id: job.payload.id };
      const out = await importSupplierEmail(db, records, store, ref);
      if (out.status === 'unreadable' && readPicture) await readPicture(db, ref);
      return out;
    },
    supplier_invoice_reread: ({ db, job }) => db.withTenant({ tenantId: job.payload.tenantId }, (tx) => rereadInvoice(tx, job.payload.id), { write: true }),
    supplier_mail_stops: ({ db, job }) => recheckStops(db, records, { tenantId: job.payload.tenantId, id: job.payload.id }),
  };
}
