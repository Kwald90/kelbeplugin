// Parts & prices: past purchases from a spreadsheet (docs/office/supplier-invoices.md), such as a
// supplier's purchase-history export or a list someone kept by hand. Each sheet is read by its headings
// (lib/invoice-table.js); nothing here touches bills or the books. Pure: no DOM, no network.
//
//   readHistorySheets(sheets, layouts)      every sheet with a list in it, with its lines
//   historyRows(lines, { ... })             lines -> rows to store, and why others were left out
import { headerCandidates, readPurchaseList, sheetRows, signatureOf } from './invoice-table.js';
import { normPart, supplierFamily } from './parts.js';
import { vendorName } from './purchasing.js';
import { parseDate } from './supplier-mail.js';

/** Rows read at a time: the reader takes up to 4,000 in one go. */
const CHUNK = 3500;
export const MAX_HISTORY_ROWS = 50_000;

/**
 * Sheets [{ name, rows: string[][] }] -> [{ name, signature, columns, lines, skipped, needsColumns, candidates }].
 * `layouts`: { [signature]: { columns: { [heading]: role } } }, what people said before.
 * `needsColumns`: headings were found, but not a date or an invoice number, so someone has to say which is which.
 */
export function readHistorySheets(sheets, layouts = null) {
  const out = [];
  for (const s of sheets || []) {
    const rows = (s.rows || []).filter((r) => r.some((c) => String(c ?? '').trim()));
    if (rows.length < 2) continue;
    const first = readPurchaseList(sheetRows(rows.slice(0, CHUNK)), layouts);
    if (!first) {
      const candidates = headerCandidates(sheetRows(rows.slice(0, 200)), 3).map((c) => ({ index: c.index, columns: c.columns.map(({ text, role }) => ({ text, role })), signature: signatureOf(c.columns) }));
      if (candidates.length) out.push({ name: s.name, needsColumns: true, candidates, lines: [], skipped: 0, rowCount: rows.length });
      continue;
    }
    const head = rows.slice(0, first.headerIndex + first.headerSpan);
    const lines = [...first.rows];
    let skipped = first.skipped;
    for (let at = CHUNK; at < Math.min(rows.length, MAX_HISTORY_ROWS); at += CHUNK) {
      const more = readPurchaseList(sheetRows([...head, ...rows.slice(at, at + CHUNK)]), layouts);
      if (more) { lines.push(...more.rows); skipped += more.skipped; }
    }
    out.push({ name: s.name, signature: first.signature, columns: first.columns, lines, skipped, rowCount: rows.length, cut: rows.length > MAX_HISTORY_ROWS });
  }
  return out;
}

const key = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');

/**
 * Lines -> { rows, dropped: { noDate, billed, repeated }, from, to, suppliers, unknownSuppliers, jobs }.
 * `vendorId`: the supplier for lines that don't name one. A line is left out when it has no date, when its
 * invoice is already a bill (it would count twice), or when an earlier import holds the same line.
 */
export function historyRows(lines, { vendors = [], jobs = [], bills = [], history = [], vendorId = null, near = null } = {}) {
  const byName = new Map(), byFamily = new Map();
  for (const v of vendors) {
    if (v.active === false) continue;
    for (const n of [vendorName(v), v.companyName]) if (n) byName.set(key(n), v.id);
    const f = supplierFamily(v);
    if (f !== v.id && !byFamily.has(f)) byFamily.set(f, v.id);
  }
  const supplierOf = (name) => {
    if (!name) return { vendorId, supplier: null };
    const id = byName.get(key(name)) || byFamily.get(supplierFamily({ id: '', name })) || null;
    return id ? { vendorId: id, supplier: null } : { vendorId: null, supplier: name };
  };
  const jobBy = new Map();
  for (const j of jobs) if (key(j.number)) jobBy.set(key(j.number), j.id);
  const billed = new Set(bills.filter((b) => ['open', 'paid'].includes(b.status) && key(b.number)).map((b) => `${b.vendorId}|${key(b.number)}`));
  const id = (r) => [r.vendorId || key(r.supplier), r.date, key(r.invoiceNumber), normPart(r.partNo) || key(r.description), r.qty, r.amountCents].join('|');
  // The same line twice on one invoice is two purchases, so count what is already stored.
  const have = new Map();
  for (const h of history) for (const r of h?.rows || []) have.set(id(r), (have.get(id(r)) || 0) + 1);
  const dropped = { noDate: 0, billed: 0, repeated: 0 };
  const rows = [], unknown = new Set(), used = new Set(), jobIds = new Set();
  for (const l of lines) {
    const date = parseDate(l.date, { near });
    if (!date) { dropped.noDate++; continue; }
    const s = supplierOf(l.supplier);
    if (l.invoiceNumber && s.vendorId && billed.has(`${s.vendorId}|${key(l.invoiceNumber)}`)) { dropped.billed++; continue; }
    const jobId = jobBy.get(key(l.job)) || jobBy.get(key(l.po)) || null;
    const r = {
      date, vendorId: s.vendorId, ...(s.supplier ? { supplier: s.supplier } : {}), ...(l.invoiceNumber ? { invoiceNumber: l.invoiceNumber } : {}), partNo: l.partNo || null, description: l.description || l.partNo || '',
      qty: l.qty, uom: l.uom || null, price: l.price ?? null, per: l.per || 1, amountCents: l.amountCents, ...(l.mfrNo ? { mfrNo: l.mfrNo } : {}), ...(l.upc ? { upc: l.upc } : {}), ...(jobId ? { jobId } : {}), ...(l.job || l.po ? { ref: l.job || l.po } : {}),
    };
    const n = have.get(id(r)) || 0;
    if (n) { have.set(id(r), n - 1); dropped.repeated++; continue; }
    rows.push(r);
    if (s.supplier) unknown.add(s.supplier); else if (s.vendorId) used.add(s.vendorId);
    if (jobId) jobIds.add(jobId);
  }
  const dates = rows.map((r) => r.date).sort();
  return { rows, dropped, from: dates[0] || null, to: dates.at(-1) || null, vendorIds: [...used], unknownSuppliers: [...unknown], jobIds: [...jobIds], noSupplier: rows.filter((r) => !r.vendorId && !r.supplier).length };
}

/** Imports made so far, newest first: [{ batchId, file, at, count, ids, from, to }]. */
export function importsOf(history = []) {
  const by = new Map();
  for (const h of history) {
    const b = by.get(h.batchId) || { batchId: h.batchId, file: h.file || 'Spreadsheet', at: h.importedAt || h.createdAt || '', count: 0, ids: [], from: null, to: null };
    b.ids.push(h.id);
    for (const r of h.rows || []) { b.count++; if (r.date && (!b.from || r.date < b.from)) b.from = r.date; if (r.date && (!b.to || r.date > b.to)) b.to = r.date; }
    by.set(h.batchId, b);
  }
  return [...by.values()].sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
