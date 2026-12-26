// Parts & prices: bill a customer for parts that were bought, at cost plus a markup. The invoice is an
// ordinary draft in Invoices; it remembers which purchases it bills, so nothing is billed twice (the
// time-and-material builder reads the same marks, lib/tm.js). Pure: no DOM, no network.
//
//   chargeRows(jobId, sources, invoices)     what a project bought and nobody has billed yet
//   chargeLine(row, markupPct)               one invoice line
//   chargeInvoice(rows, { ... })             the lines and the marks for the draft
import { collectPurchases, convertQty, normPart, partIndex, shelfUses, unitCost, unitLabel } from './parts.js';
import { billedRefs } from './tm.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round3 = (n) => Math.round(n * 1000) / 1000;
export const MAX_MARKUP = 1000;
/** "25", "25%", "25,5" -> a percentage from 0 to 1000, or null. */
export function toMarkup(v) {
  const s = String(v ?? '').replace('%', '').replace(',', '.').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= MAX_MARKUP ? Math.round(n * 100) / 100 : null;
}
export const withMarkup = (cents, pct) => Math.round(cents * (1 + num(pct) / 100));

/**
 * [{ key, itemId, name, partNo, unit, qty, costCents, refs, kind }], biggest cost first, one row per part.
 * What was taken off the shelf for the project is in, at what it cost. A return takes its quantity off. Freight and other charges on the project's lines get a row each.
 * `billed` on the result says how many purchases were left out because an invoice has them.
 */
export function chargeRows(jobId, { bills = [], history = [], items = [], vendors = [], stockMoves = [] } = {}, invoices = []) {
  const done = billedRefs(invoices);
  const index = partIndex({ items, vendors });
  const rows = new Map(), seen = new Set();
  let billed = 0;
  // One row for a part, from two suppliers too when they call it the same; bought by the metre and by the box can't be added up.
  const add = ({ part, itemId, name, partNo, unit, qty, cents, ref }) => {
    const same = normPart(name);
    let r = [...rows.values()].find((x) => (x.part === part || (same && !x.itemId && !itemId && normPart(x.name) === same)) && convertQty(1, unit, x.unit) != null);
    if (!r) { r = { key: `${part}|${unit || ''}`, part, itemId, name, partNo, unit, qty: 0, costCents: 0, refs: [], kind: 'material' }; rows.set(r.key, r); }
    r.qty = round3(r.qty + convertQty(qty, unit, r.unit)); r.costCents += cents; r.refs.push(ref);
  };
  for (const p of collectPurchases({ bills, history, items, vendors, index, jobId })) {
    const ref = p.source === 'bill' ? `billline:${p.billId}#${p.lineIndex}` : `histline:${p.historyId}#${p.lineIndex}`;
    seen.add(ref);
    if (done.has(ref)) { billed++; continue; }
    add({ part: p.key, itemId: p.itemId, name: index.byId.get(p.itemId)?.name || p.name, partNo: p.partNo, unit: p.unit, qty: p.qty, cents: p.amountCents, ref });
  }
  for (const u of shelfUses({ stockMoves, items }, { jobId })) {
    const ref = `move:${u.moveId}`;
    if (done.has(ref)) { if (!u.back) billed++; continue; }
    add({ part: `item:${u.itemId}`, itemId: u.itemId, name: u.name, partNo: index.byId.get(u.itemId)?.sku || null, unit: unitCost({ qty: 1, amountCents: 1, uom: u.unit })?.unit || null, qty: u.qty, cents: u.cents, ref });
  }
  const other = (l, ref) => {
    if (seen.has(ref) || !num(l.amountCents)) return;
    if (done.has(ref)) { billed++; return; }
    rows.set(ref, { key: ref, part: null, itemId: l.itemId || null, name: l.description || l.partNo || 'Other', partNo: l.partNo || null, unit: null, qty: 1, costCents: num(l.amountCents), refs: [ref], kind: 'other' });
  };
  for (const b of bills) if (b && ['open', 'paid'].includes(b.status)) (b.lines || []).forEach((l, i) => { if (l && (l.jobId || b.jobId || null) === jobId) other(l, `billline:${b.id}#${i}`); });
  for (const h of history) (h?.rows || []).forEach((l, i) => { if (l && (l.jobId || null) === jobId) other(l, `histline:${h.id}#${i}`); });
  const out = [...rows.values()].filter((r) => r.costCents || r.qty).sort((a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || b.costCents - a.costCents || a.name.localeCompare(b.name));
  return { rows: out, billed };
}

/**
 * One line for the customer. The price of one is whole cents; when rounding it would move the total by
 * more than half a percent (screws at 4.3 cents), or the quantity isn't a plain one, the line is one lot
 * with the quantity in words, so the customer pays cost plus the markup and not a rounding.
 */
export function chargeLine(row, markupPct) {
  const total = withMarkup(row.costCents, markupPct), qty = num(row.qty);
  const measured = row.unit && unitLabel(row.unit) !== 'each';
  const base = { itemId: row.itemId || null, labourHours: 0, kind: row.kind === 'other' ? 'other' : 'material' };
  const each = qty > 0 ? Math.round(total / qty) : 0;
  const plain = qty > 0 && total > 0 && Math.abs(Math.round(qty * 100) - qty * 100) < 1e-6;
  if (plain && Math.abs(Math.round(each * qty) - total) <= Math.max(1, total * 0.005)) return { ...base, description: `${row.name}${measured ? ` (per ${unitLabel(row.unit)})` : ''}`.slice(0, 300), qty, unitCents: each };
  const amount = qty && qty !== 1 ? `${qty.toLocaleString('en-CA', { maximumFractionDigits: 3 })}${measured ? ` ${unitLabel(row.unit)}` : ''} ` : '';
  return { ...base, description: `${amount}${row.name}`.slice(0, 300), qty: 1, unitCents: total };
}
export const lineTotal = (l) => Math.round(num(l.qty) * num(l.unitCents));

/** { lines, tm }: `oneLine` puts every part in one amount, with that text. */
export function chargeInvoice(rows, { markupPct = 0, oneLine = '' } = {}) {
  const each = rows.map((r) => chargeLine(r, markupPct));
  const lines = oneLine ? [{ itemId: null, description: String(oneLine).slice(0, 300), qty: 1, unitCents: each.reduce((s, l) => s + lineTotal(l), 0), labourHours: 0, kind: 'material' }] : each;
  const refs = rows.flatMap((r) => r.refs), of = (p) => refs.filter((r) => r.startsWith(p)).map((r) => r.slice(p.length));
  return { lines, tm: { from: null, to: null, timeEntryIds: [], stockMoveIds: of('move:'), materialRequestIds: [], billLineIds: of('billline:'), historyLineIds: of('histline:'), markupPct: num(markupPct) } };
}

/** What one of a part sells for: the last price paid plus the markup, up to the next cent. */
export function sellCents(part, markupPct) {
  const dollars = part?.last?.price;
  return dollars > 0 ? Math.max(1, Math.ceil(dollars * 100 * (1 + num(markupPct) / 100) - 1e-6)) : null;
}
/** A line for an invoice from the parts list: one of the part, at its last price plus the markup. */
export function partLine(part, markupPct) {
  const measured = part.unit && unitLabel(part.unit) !== 'each';
  return { itemId: part.itemId || null, description: `${part.name}${measured ? ` (per ${unitLabel(part.unit)})` : ''}`.slice(0, 300), qty: 1, unitCents: sellCents(part, markupPct) ?? 0, labourHours: 0, kind: 'material' };
}
