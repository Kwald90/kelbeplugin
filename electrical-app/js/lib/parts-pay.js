// Parts & prices: which supplier invoices are still to pay, picking many at once, and marking them paid or
// unpaid (#/parts/pay, docs/modules/parts.md). Marking paid only records it: no money moves here.
// Pure: no DOM, no network. The screen is lib/parts-pay-ui.js.
import { PAID_WITH, billOutstanding, billTotals, dueFromTerms, vendorName } from './purchasing.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day, n) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const text = (v) => String(v ?? '');
const byNumber = (a, b) => text(a.number).localeCompare(text(b.number), undefined, { numeric: true });

export const SORTS = [{ id: 'old', label: 'Oldest first' }, { id: 'new', label: 'Newest first' }, { id: 'due', label: 'Due soonest' }, { id: 'big', label: 'Biggest first' }, { id: 'number', label: 'Invoice number' }];

/** Can this bill be marked unpaid here? Not one a payment run (a cheque or EFT in Accounting) paid. */
export const canUnpay = (b) => b?.kind !== 'receipt' && b?.status === 'paid' && !b.payment?.paymentId;

/** One row a bill, for the list. `paid`: the paid ones, else the ones still to pay. */
export function payRows({ bills = [], vendors = [], today, paid = false }) {
  const names = new Map(vendors.map((v) => [v.id, vendorName(v)]));
  const out = [];
  for (const b of bills) {
    if (!b || b.kind === 'receipt' || !(paid ? b.status === 'paid' : billOutstanding(b))) continue;
    const due = DAY.test(text(b.dueDate)) ? b.dueDate : null;
    out.push({
      id: b.id, vendorId: b.vendorId || null, supplier: names.get(b.vendorId) || 'No supplier', number: text(b.number), date: text(b.date), due, cents: billTotals(b).totalCents,
      overdue: !paid && Boolean(due && due < today), usCents: b.source?.currency === 'USD' ? b.source.originalCents ?? null : null, po: text(b.source?.po),
      paidOn: text(b.payment?.date), method: b.payment?.method || null, reference: text(b.payment?.number), locked: paid && !canUnpay(b),
    });
  }
  return out;
}

/** The rows a search and the two filters leave. `when`: all | overdue | week | before:YYYY-MM (that month and earlier) | month:YYYY-MM. */
export function filterRows(rows, { q = '', vendorId = '', when = 'all', today } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), soon = today ? addDays(today, 7) : '';
  const [kind, month] = when.split(':');
  return rows.filter((r) => {
    if (vendorId && (r.vendorId || 'none') !== vendorId) return false;
    if (kind === 'overdue' && !r.overdue) return false;
    if (kind === 'week' && !(r.due && r.due >= today && r.due <= soon)) return false;
    if (kind === 'before' && !(r.date && r.date.slice(0, 7) <= month)) return false;
    if (kind === 'month' && r.date.slice(0, 7) !== month) return false;
    if (!words.length) return true;
    const hay = `${r.supplier} ${r.number} ${r.po} ${r.reference} ${(r.cents / 100).toFixed(2)}`.toLowerCase();
    return words.every((w) => hay.includes(w.replace(/^\$/, '').replace(/(\d),(?=\d{3})/g, '$1')));
  });
}

const ORDER = {
  old: (a, b) => a.date.localeCompare(b.date), new: (a, b) => b.date.localeCompare(a.date), big: (a, b) => b.cents - a.cents,
  due: (a, b) => (a.due || '9999').localeCompare(b.due || '9999'), number: byNumber,
};
/** The list in blocks: a supplier each; for paid ones, each time some were marked paid together. */
export function groupRows(rows, { sort = 'old', paid = false } = {}) {
  const groups = new Map();
  for (const r of [...rows].sort((a, b) => (ORDER[sort] || ORDER.old)(a, b) || byNumber(a, b))) {
    const key = paid ? [r.paidOn, r.method, r.reference].join('|') : r.vendorId || 'none';
    if (!groups.has(key)) groups.set(key, { key, vendorId: r.vendorId, supplier: r.supplier, paidOn: r.paidOn, method: r.method, reference: r.reference, rows: [], cents: 0, overdue: 0 });
    const g = groups.get(key);
    g.rows.push(r); g.cents += r.cents; if (r.overdue) g.overdue++;
  }
  return [...groups.values()].sort((a, b) => (paid ? b.paidOn.localeCompare(a.paidOn) : 0) || a.supplier.localeCompare(b.supplier));
}

export const sumOf = (rows) => rows.reduce((s, r) => s + r.cents, 0);

/** What is ticked, by supplier, biggest first: for the "mark paid" sheet. */
export function bySupplier(rows) {
  const out = new Map();
  for (const r of rows) { const g = out.get(r.supplier) || { supplier: r.supplier, count: 0, cents: 0 }; g.count++; g.cents += r.cents; out.set(r.supplier, g); }
  return [...out.values()].sort((a, b) => b.cents - a.cents);
}

/** The next `n` rows that are not ticked, in the order they show. */
export const nextRows = (rows, picked, n = 50) => rows.filter((r) => !picked.has(r.id)).slice(0, n);

/** From the last one ticked to this one, both included (Shift and a click). */
export function rangeOf(ids, from, to) {
  const a = ids.indexOf(from), b = ids.indexOf(to);
  return a < 0 || b < 0 ? [to] : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

// Dates and amounts beside a number: "$100.00" must never find invoice 10000.
const BESIDE = /(?<![\w.,/-])(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|[-(]?\$\s*-?[\d,]+(?:\.\d+)?\)?|[-(]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?-?)(?![\w/-])/g;
const squash = (s) => text(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
/**
 * Invoice numbers pasted from a statement or an email, matched to bills: { found: ids, paid: [numbers],
 * missing: [lines], unclear: [lines] }. A line may also hold dates and amounts. "0968678" finds "WP 0968678" when
 * only one bill ends that way.
 */
export function matchNumbers(pasted, rows, paidRows = []) {
  const index = (list) => { const m = new Map(); for (const r of list) { const k = squash(r.number); if (k) m.set(k, [...(m.get(k) || []), r]); } return m; };
  const open = index(rows), done = index(paidRows), found = new Set(), paid = new Set(), missing = [], unclear = [];
  const look = (map, k) => {
    if (map.has(k)) return map.get(k);
    if (!/^\d{5,}$/.test(k)) return [];
    return [...map].filter(([n]) => n.endsWith(k) && /^[A-Z]+$/.test(n.slice(0, -k.length))).flatMap(([, r]) => r);
  };
  for (const raw of text(pasted).slice(0, 100_000).split(/[\n;]+/)) {
    const line = raw.trim(), rest = line.replace(BESIDE, ' ').trim();
    if (!rest) continue;
    const parts = rest.split(/[\s,]+/).filter(Boolean);
    const keys = [...new Set([squash(rest), ...parts.slice(0, -1).map((p, i) => squash(p + parts[i + 1])), ...parts.map(squash)])].filter((k) => k.length >= 3 && /\d/.test(k));
    let hit = false, two = false;
    for (const k of keys) {
      const o = look(open, k);
      if (o.length === 1) { found.add(o[0].id); hit = true; } else if (o.length > 1) two = true;
      else if (look(done, k).length) { paid.add(look(done, k)[0].number); hit = true; }
    }
    if (!hit && /\d{3,}/.test(rest)) (two ? unclear : missing).push(line.slice(0, 80));
  }
  return { found: [...found], paid: [...paid], missing, unclear };
}

/** What "mark paid" writes on a bill. */
export const paidPatch = ({ date, method = null, number = '' }) => ({ status: 'paid', payment: { date, method: PAID_WITH.includes(method) ? method : 'manual', ...(text(number).trim() ? { number: text(number).trim().slice(0, 40) } : {}) } });
export const unpaidPatch = () => ({ status: 'open', payment: null });

/**
 * A supplier's terms changed: the due date of each unpaid invoice that had none of its own (the due date is the
 * invoice date, or what the old terms gave). [{ id, dueDate }]. `locked(bill)`: in a closed month, left alone.
 */
export function dueChanges(bills, { vendorId, terms, oldTerms = '', locked = () => false }) {
  const out = [];
  for (const b of bills) {
    if (b?.vendorId !== vendorId || !billOutstanding(b) || !DAY.test(text(b.date)) || locked(b)) continue;
    if (b.dueDate && b.dueDate !== b.date && b.dueDate !== dueFromTerms(oldTerms, b.date)) continue;
    const dueDate = dueFromTerms(terms, b.date) || b.date;
    if (dueDate !== b.dueDate) out.push({ id: b.id, dueDate });
  }
  return out;
}

export const PAY_CSV = ['Supplier', 'Invoice', 'Date', 'Due', 'Total', 'US total', 'PO', 'Paid on', 'Paid with', 'Reference'];
const dollars = (c) => (c == null ? '' : (c / 100).toFixed(2));
export const payCsvRow = (r) => [r.supplier, r.number, r.date, r.due || '', dollars(r.cents), dollars(r.usCents), r.po, r.paidOn, r.method && r.method !== 'manual' ? r.method : '', r.reference];
