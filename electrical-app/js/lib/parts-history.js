// Parts & prices: past purchases from a spreadsheet (docs/office/supplier-invoices.md), such as a
// supplier's purchase-history export or a list someone kept by hand. Each sheet is read by its headings
// (lib/invoice-table.js); nothing here touches bills or the books. Pure: no DOM, no network.
//
//   readHistorySheets(sheets, layouts)      every sheet with a list in it, with its lines
//   linkProjects(sheets, read)            projects kept on a sheet of their own, matched by line ID
//   sameLists(sheets)                       which sheets repeat another one (a backup tab, a price list)
//   onlyHere(sheets, same)                 what a repeated sheet holds that the fuller one doesn't
//   historyRows(lines, { ... })             lines -> rows to store, and why others were left out
//   newJobTitle(name)                       a project's name in the sheet -> the title of its job
import { headerCandidates, headKey, readPurchaseList, roleOf, sheetRows, signatureOf } from './invoice-table.js';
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
    // Where each line stands in the sheet, for a project kept on another one.
    const at = (list, from) => list.rows.map((l, i) => ({ ...l, row: rows[list.at[i] + from] }));
    const lines = at(first, 0);
    let { skipped, nothing } = first;
    for (let n = CHUNK; n < Math.min(rows.length, MAX_HISTORY_ROWS); n += CHUNK) {
      const more = readPurchaseList(sheetRows([...head, ...rows.slice(n, n + CHUNK)]), layouts);
      if (more) { lines.push(...at(more, n - head.length)); skipped += more.skipped; nothing += more.nothing; }
    }
    out.push({ name: s.name, signature: first.signature, columns: first.columns, headings: head.at(-1), lines, skipped, nothing, rowCount: rows.length, cut: rows.length > MAX_HISTORY_ROWS });
  }
  linkProjects(sheets, out);
  for (const s of out) for (const l of s.lines) delete l.row;
  return out;
}

const text = (v) => String(v ?? '').trim();
const isId = (heading) => /\b(?:id|key)$/.test(headKey(String(heading ?? '').replace(/([a-z])([A-Z])/g, '$1 $2')));

/**
 * Some workbooks keep the project of each purchase on a sheet of its own: a line ID and a project. Puts those
 * projects on the lines, matched by that ID. Never by position: a formula that copies "the same row" of the
 * other sheet gives lines somebody else's project as soon as either sheet is sorted.
 * Sets `projects` on the sheet: { from, count, differ, column }. `differ`: lines whose own sheet shows another project.
 */
function linkProjects(sheets, read) {
  for (const s of read) {
    if (!s.lines.length) continue;
    const ids = (s.headings || []).map((h, col) => ({ col, key: headKey(h) })).filter((c, i) => isId(s.headings[i]));
    for (const { col, key: k } of ids) {
      const mine = s.lines.map((l) => text(l.row?.[col])), own = new Set(mine.filter(Boolean));
      if (own.size < mine.length * 0.95) continue; // not one ID for each line
      let best = null;
      for (const o of sheets || []) {
        if (o.name === s.name) continue;
        const rows = (o.rows || []).slice(0, MAX_HISTORY_ROWS);
        const head = rows.slice(0, 20).findIndex((r) => r.some((c) => headKey(c) === k) && r.some((c) => roleOf(c) === 'job'));
        if (head < 0) continue;
        const idCol = rows[head].findIndex((c) => headKey(c) === k), jobCol = rows[head].findIndex((c) => roleOf(c) === 'job');
        const jobs = new Map(), clash = new Set();
        for (const r of rows.slice(head + 1)) { const id = text(r[idCol]); if (!id) continue; if (jobs.has(id) && jobs.get(id) !== text(r[jobCol])) clash.add(id); jobs.set(id, text(r[jobCol])); }
        for (const id of clash) jobs.delete(id);
        const found = mine.filter((id) => jobs.has(id)).length, count = mine.filter((id) => jobs.get(id)).length;
        if (count && found >= mine.length * 0.6 && (!best || count > best.count)) best = { from: o.name, jobs, count };
      }
      if (!best) continue;
      const shown = s.headings.map((h, i) => ({ i, h: text(h) })).filter(({ h }) => /^(?:job|project|projet)\s*\d*$/i.test(h));
      const wrong = new Map();
      s.lines.forEach((l, i) => {
        if (!best.jobs.has(mine[i])) return;
        const job = best.jobs.get(mine[i]);
        for (const c of shown) { const v = text(l.row[c.i]); if (v && v !== '0' && key(v) !== key(job)) wrong.set(c.h, (wrong.get(c.h) || 0) + 1); else if (job && v === '0') wrong.set(c.h, (wrong.get(c.h) || 0) + 1); }
        if (job) l.job = job; else if (!l.job) l.noJob = true; // it is on the list, and nobody gave it a project
      });
      const [column, differ] = [...wrong].sort((a, b) => b[1] - a[1])[0] || [null, 0];
      s.projects = { from: best.from, count: best.count, differ, column };
      break;
    }
  }
}

const key = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');

/** "WP 0123456", "0123456" and "123456" are one invoice. Used only to decide that a line is NOT new. */
const invoiceKey = (n) => { const k = key(n), d = /(\d+)$/.exec(k)?.[1].replace(/^0+/, ''); return d && d.length >= 4 ? d : k; };
const hasRole = (s, r) => (s.columns || []).some((c) => c.role === r);
/** A list of purchases, not a price list worked out from one. */
const hasMoney = (s) => hasRole(s, 'amount') || hasRole(s, 'qty');
const isList = (s) => hasRole(s, 'invoiceNumber') && hasMoney(s);
const lineKey = (l) => `${normPart(l.partNo) || key(l.description)}|${l.amountCents ?? ''}`;

/**
 * A workbook often holds the same purchases twice: a backup tab, or a price list worked out from the
 * purchases. Bringing both in would double every total. Returns Map(sheet index -> the index it repeats),
 * for sheets where most lines (same part, same day) are in a fuller sheet, or where a tenth of them are the very
 * same line of the same invoice: a backup that has gone its own way. onlyHere() says what such a sheet adds.
 */
export function sameLists(sheets) {
  const lists = (sheets || []).map((s, i) => ({ i, s, keys: new Set((s.lines || []).map((l) => `${String(l.date ?? '').trim()}|${normPart(l.partNo) || key(l.description)}`)), exact: new Set(isList(s) ? (s.lines || []).filter((l) => l.invoiceNumber).map((l) => `${invoiceKey(l.invoiceNumber)}|${lineKey(l)}`) : []) })).filter((x) => x.keys.size);
  const worth = ({ s }) => (/back ?_?up|\bcopy\b|\bold\b/i.test(s.name || '') ? 0 : 8) + (hasRole(s, 'job') ? 4 : 0) + (hasRole(s, 'amount') || hasRole(s, 'qty') ? 2 : 0) + (hasRole(s, 'invoiceNumber') ? 1 : 0);
  const order = [...lists].sort((a, b) => worth(b) - worth(a) || b.s.lines.length - a.s.lines.length || a.i - b.i);
  const out = new Map(), kept = [];
  for (const x of order) {
    const same = kept.find((k) => { let n = 0; for (const v of x.keys) if (k.keys.has(v)) n++; if (n >= x.keys.size * 0.6) return true; let m = 0; for (const v of x.exact) if (k.exact.has(v)) m++; return m > 0 && m >= x.exact.size * 0.1; });
    if (same) out.set(x.i, same.i); else kept.push(x);
  }
  return out;
}

/**
 * A backup tab is off because it repeats another sheet, but it can hold purchases that are nowhere else: someone
 * restored the main list, or imported into the wrong one. Returns Map(sheet index -> { lines, invoices, differ, loose })
 * for the sheets in `same`.
 * `lines`: those on invoices no other sheet has, so adding them can't count anything twice.
 * `differ`: lines on an invoice both have, with another part or amount. A person has to say which is right.
 * `loose`: lines with no invoice number that no other sheet has either, so nobody can tell if they are new.
 * A price list (no quantities or amounts) is worked out from the purchases, so it never counts.
 */
export function onlyHere(sheets, same) {
  const out = new Map(), seen = new Map(), days = new Set(), day = (l) => `${String(l.date ?? '').trim()}|${lineKey(l)}`;
  const count = (ls) => { const m = new Map(); for (const l of ls) m.set(lineKey(l), (m.get(lineKey(l)) || 0) + 1); return m; };
  const byInvoice = (ls) => { const m = new Map(); for (const l of ls) { const k = invoiceKey(l.invoiceNumber); if (k) { if (!m.has(k)) m.set(k, []); m.get(k).push(l); } } return m; };
  const keep = (ls) => { for (const [k, v] of byInvoice(ls)) seen.set(k, [...(seen.get(k) || []), ...v]); for (const l of ls) days.add(day(l)); };
  (sheets || []).forEach((s, i) => { if (!same.has(i)) keep(s.lines || []); });
  for (const [i, of] of same) {
    const s = sheets[i];
    if (!hasMoney(s) || !hasMoney(sheets[of])) continue;
    const lines = [], invoices = new Set();
    let differ = 0;
    for (const [k, mine] of byInvoice(s.lines)) {
      if (!seen.has(k)) { lines.push(...mine); invoices.add(k); continue; }
      const there = count(seen.get(k));
      for (const l of mine) { const n = there.get(lineKey(l)) || 0; if (n) there.set(lineKey(l), n - 1); else differ++; }
    }
    const loose = s.lines.filter((l) => !invoiceKey(l.invoiceNumber) && !days.has(day(l))).length;
    if (lines.length || differ || loose) out.set(i, { lines, invoices: invoices.size, differ, loose });
    keep(lines); // a second backup with the same invoice adds nothing
  }
  return out;
}

/** The title a project from a sheet gets as a job: tidied, with a capital when it has none. */
export const newJobTitle = (name) => { const t = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120); return t && t === t.toLowerCase() ? t[0].toUpperCase() + t.slice(1) : t; };

/**
 * Lines -> { rows, dropped: { noDate, billed, repeated }, from, to, vendorIds, unknownSuppliers, jobIds, unknownJobs }.
 * A line finds its job by number or by name, from its project column, or from its PO when it names no project. `unknownJobs`: projects in the
 * sheet that aren't jobs yet, [{ name, count, cents, last }], biggest first.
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
  // Two jobs with one name: the newer number. A number always beats a name.
  for (const j of [...jobs].sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }))) if (key(j.title)) jobBy.set(key(j.title), j.id);
  for (const j of jobs) if (key(j.number)) jobBy.set(key(j.number), j.id);
  const billed = new Set(bills.filter((b) => ['open', 'paid'].includes(b.status) && key(b.number)).map((b) => `${b.vendorId}|${key(b.number)}`));
  const id = (r) => [r.vendorId || key(r.supplier), r.date, key(r.invoiceNumber), normPart(r.partNo) || key(r.description), r.qty, r.amountCents].join('|');
  // The same line twice on one invoice is two purchases, so count what is already stored.
  const have = new Map();
  for (const h of history) for (const r of h?.rows || []) have.set(id(r), (have.get(id(r)) || 0) + 1);
  const dropped = { noDate: 0, billed: 0, repeated: 0 };
  const rows = [], unknown = new Set(), used = new Set(), jobIds = new Set(), unknownJobs = new Map();
  for (const l of lines) {
    const date = parseDate(l.date, { near });
    if (!date) { dropped.noDate++; continue; }
    const s = supplierOf(l.supplier);
    if (l.invoiceNumber && s.vendorId && billed.has(`${s.vendorId}|${key(l.invoiceNumber)}`)) { dropped.billed++; continue; }
    // The PO only speaks when the line names no project: a PO of "Shop" is not the project beside it.
    const jobId = jobBy.get(key(l.job) || (l.noJob ? '' : key(l.po))) || null;
    const r = {
      date, vendorId: s.vendorId, ...(s.supplier ? { supplier: s.supplier } : {}), ...(l.invoiceNumber ? { invoiceNumber: l.invoiceNumber } : {}), partNo: l.partNo || null, description: l.description || l.partNo || '',
      qty: l.qty, uom: l.uom || null, price: l.price ?? null, per: l.per || 1, amountCents: l.amountCents, ...(l.mfrNo ? { mfrNo: l.mfrNo } : {}), ...(l.upc ? { upc: l.upc } : {}), ...(jobId ? { jobId } : {}), ...(l.job || l.po ? { ref: l.job || l.po } : {}),
    };
    const n = have.get(id(r)) || 0;
    if (n) { have.set(id(r), n - 1); dropped.repeated++; continue; }
    rows.push(r);
    if (s.supplier) unknown.add(s.supplier); else if (s.vendorId) used.add(s.vendorId);
    if (jobId) jobIds.add(jobId);
    else if (key(l.job)) {
      const u = unknownJobs.get(key(l.job)) || { name: newJobTitle(l.job), count: 0, cents: 0, last: '' };
      u.count++; u.cents += r.amountCents || 0; if (date > u.last) u.last = date;
      unknownJobs.set(key(l.job), u);
    }
  }
  const dates = rows.map((r) => r.date).sort();
  return { rows, dropped, from: dates[0] || null, to: dates.at(-1) || null, vendorIds: [...used], unknownSuppliers: [...unknown], jobIds: [...jobIds], unknownJobs: [...unknownJobs.values()].sort((a, b) => b.cents - a.cents), noSupplier: rows.filter((r) => !r.vendorId && !r.supplier).length };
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
