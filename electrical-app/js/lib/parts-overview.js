// Parts & prices: the numbers behind Overview (#/parts/overview). What was spent, on which project,
// with which supplier and on which parts, in a period. Everything is before tax, because imported
// purchases carry no tax. Pure: no DOM, no network, no clock of its own.
//
//   overview(sources, { from, to, vendorId, jobId })   the totals, months, projects, suppliers
//   periodRange(id, today)                             the dates of a period, and the ones before it
//   chartBuckets(months)                               months, or quarters once there are too many
import { normPart, shelfUses, supplierFamily } from './parts.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const day = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => { const d = day(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
/** The same day n years earlier; 29 February becomes the 28th. */
const yearsBack = (s, n) => { const [y, m, d] = s.split('-').map(Number); return `${y - n}-${pad(m)}-${pad(m === 2 && d === 29 ? 28 : d)}`; };

export const PERIODS = Object.freeze([{ id: 'year', label: 'This year' }, { id: '12m', label: 'Last 12 months' }, { id: 'last', label: 'Last year' }, { id: 'all', label: 'All time' }]);

/** { from, to, before: { from, to } | null }: dates are inclusive; `before` is what the period is compared with. */
export function periodRange(id, today) {
  const y = Number(today.slice(0, 4));
  if (id === 'year') return { from: `${y}-01-01`, to: today, before: { from: `${y - 1}-01-01`, to: yearsBack(today, 1) } };
  if (id === 'last') return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, before: { from: `${y - 2}-01-01`, to: `${y - 2}-12-31` } };
  if (id === '12m') { const from = addDays(yearsBack(today, 1), 1); return { from, to: today, before: { from: yearsBack(from, 1), to: addDays(from, -1) } }; }
  return { from: '', to: '', before: null };
}

const nameKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');

/**
 * Every line bought, one shape for filed invoices and imported purchases. What was taken off the shelf
 * for a job is a line too (`shelf: true`): it is the job's cost, and was spent when it was bought.
 */
export function spendLines({ bills = [], history = [], vendors = [], stockMoves = [], items = [] } = {}) {
  const out = [];
  // An imported row that only names its supplier belongs with the supplier of that name.
  const byFamily = new Map(vendors.map((v) => [supplierFamily(v), v.id]));
  const vendorOf = new Map();
  const named = (name) => {
    if (!vendorOf.has(name)) vendorOf.set(name, byFamily.get(supplierFamily({ id: '', name })) || null);
    return vendorOf.get(name);
  };
  for (const b of bills) {
    if (!b || !['open', 'paid'].includes(b.status)) continue;
    for (const l of b.lines || []) if (l) out.push({ date: b.date || '', vendorId: b.vendorId || null, supplier: null, invoice: `b:${b.id}`, jobId: l.jobId || b.jobId || null, cents: num(l.amountCents) });
  }
  for (const h of history) {
    for (const r of h?.rows || []) {
      if (!r) continue;
      const vendorId = r.vendorId || (r.supplier ? named(r.supplier) : null);
      out.push({ date: r.date || '', vendorId, supplier: vendorId ? null : r.supplier || null, invoice: r.invoiceNumber ? `h:${vendorId || nameKey(r.supplier)}:${normPart(r.invoiceNumber)}` : null, jobId: r.jobId || null, cents: num(r.amountCents) });
    }
  }
  if (out.length) for (const u of shelfUses({ stockMoves, items })) out.push({ date: u.date, vendorId: null, supplier: null, invoice: null, jobId: u.jobId, cents: u.cents, shelf: true });
  return out;
}

const within = (d, from, to) => (!from || d >= from) && (!to || d <= to);
const monthsFrom = (a, b) => { const out = []; let [y, m] = a.split('-').map(Number); const [ty, tm] = b.split('-').map(Number); while ((y < ty || (y === ty && m <= tm)) && out.length < 1200) { out.push(`${y}-${pad(m)}`); if (++m > 12) { m = 1; y++; } } return out; };

/**
 * { cents, lines, invoices, months: [{ month, cents }], jobs: [{ jobId, cents, lines, first, last }],
 *   suppliers: [{ vendorId, supplier, cents, invoices, last }], noJob: { cents, lines }, shelfCents }.
 * cents, months and suppliers are what was bought. jobs has what each one took from the shelf added, and noJob
 * has it taken off; shelfCents is that amount.
 * `all`: lines from spendLines(), to work out several periods from one pass.
 */
export function overview(sources, { from = '', to = '', vendorId = null, supplier = null, jobId, all = null } = {}) {
  const every = (all || spendLines(sources)).filter((l) => l.date && within(l.date, from, to) && (!vendorId || l.vendorId === vendorId) && (!supplier || l.supplier === supplier) && (jobId === undefined || l.jobId === jobId));
  const jobs = new Map(), sup = new Map(), month = new Map(), invoices = new Set(), noJob = { cents: 0, lines: 0 };
  const lines = every.filter((l) => !l.shelf);
  let cents = 0, first = '', last = '', shelfCents = 0;
  const onJob = (l) => {
    const j = jobs.get(l.jobId) || { jobId: l.jobId, cents: 0, lines: 0, first: l.date, last: l.date };
    j.cents += l.cents; j.lines++; if (l.date < j.first) j.first = l.date; if (l.date > j.last) j.last = l.date;
    jobs.set(l.jobId, j);
  };
  for (const l of lines) {
    cents += l.cents;
    if (!first || l.date < first) first = l.date;
    if (l.date > last) last = l.date;
    month.set(l.date.slice(0, 7), (month.get(l.date.slice(0, 7)) || 0) + l.cents);
    if (l.invoice) invoices.add(l.invoice);
    if (l.jobId) onJob(l); else { noJob.cents += l.cents; noJob.lines++; }
    const k = l.vendorId || `name:${nameKey(l.supplier)}`;
    const s = sup.get(k) || { vendorId: l.vendorId, supplier: l.supplier, cents: 0, set: new Set(), last: l.date };
    s.cents += l.cents; if (l.invoice) s.set.add(l.invoice); if (l.date > s.last) s.last = l.date;
    sup.set(k, s);
  }
  for (const l of every) if (l.shelf) { shelfCents += l.cents; onJob(l); }
  noJob.cents = Math.max(Math.min(0, noJob.cents), noJob.cents - Math.max(0, shelfCents)); // stock from before the period can be used in it
  const start = from || first, end = to || last;
  return {
    cents, lines: lines.length, invoices: invoices.size, first, last, noJob, shelfCents,
    months: start && end && lines.length ? monthsFrom(start.slice(0, 7), end.slice(0, 7)).map((m) => ({ month: m, cents: month.get(m) || 0 })) : [],
    jobs: [...jobs.values()].sort((a, b) => b.cents - a.cents),
    suppliers: [...sup.values()].map(({ set, ...s }) => ({ ...s, invoices: set.size })).sort((a, b) => b.cents - a.cents),
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Columns for the chart: a month each, a quarter once there are more than 24, a year past 24 quarters. */
export function chartBuckets(months) {
  const by = months.length <= 24 ? 'month' : months.length <= 72 ? 'quarter' : 'year';
  const out = new Map();
  for (const { month, cents } of months) {
    const [y, m] = month.split('-').map(Number), q = Math.ceil(m / 3);
    const k = by === 'month' ? month : by === 'quarter' ? `${y}-Q${q}` : String(y);
    const b = out.get(k) || { key: k, label: by === 'month' ? `${MONTHS[m - 1]} ${y}` : by === 'quarter' ? `${MONTHS[q * 3 - 3]} to ${MONTHS[q * 3 - 1]} ${y}` : String(y), short: by === 'month' ? (m === 1 || !out.size ? `${MONTHS[m - 1]} ${String(y).slice(2)}` : MONTHS[m - 1]) : by === 'quarter' ? `Q${q} ${String(y).slice(2)}` : String(y), cents: 0 };
    b.cents += cents; out.set(k, b);
  }
  return { by, rows: [...out.values()] };
}

/** The biggest few, with everything after them in one row: [{ ...row }], { rest: { cents, count } | null }. */
export function topOf(rows, n = 8) {
  if (rows.length <= n + 1) return { rows, rest: null };
  const tail = rows.slice(n);
  return { rows: rows.slice(0, n), rest: { cents: tail.reduce((s, r) => s + r.cents, 0), count: tail.length } };
}
