// Checking a supplier invoice before it is filed (docs/office/supplier-invoices.md): the reading the
// server made, as something a person edits, and the arithmetic that says whether it holds together.
//
//   draftFrom(detail)              the server's reading -> an editable draft
//   check(draft)                   { linesCents, openCents, addsUp, open: [codes], doubtful }
//   editLine(line, patch)          one line after an edit; the line total follows quantity and price
//   readingBody(draft)             the draft -> the body of PUT /supplier-invoices/:id/reading
//   openText(code, draft)          what a person has to do about each open question
//   applyJob / settleJobs / byJob  one job for the whole invoice, or for some of its lines
//   jobsForPo / withPoMemory       the job an earlier invoice with the same PO went to
//
// Pure: no DOM, no network.
import { checkTotals, stockPo } from './supplier-mail.js';

const has = (v) => v !== null && v !== undefined && v !== '';
const PERS = [1, 10, 100, 1000];
export const PER_LABEL = { 1: 'each', 10: 'per 10', 100: 'per 100 (C)', 1000: 'per 1000 (M)' };
export const TAX_KINDS = ['GST', 'PST', 'RST', 'HST', 'QST'];

let seq = 0;
const key = () => `l${++seq}`;

/** The server's detail (GET /supplier-mail/:id) as a draft to edit. Lines get a local `key`. */
export function draftFrom(d) {
  return {
    vendorId: d.vendorId || null, supplier: d.supplier || null, branch: d.branch || null, number: d.invoiceNumber || null, orderNumber: d.orderNumber || null,
    po: d.po || null, date: d.date || null, dateOr: d.dateOr || null, dueDate: d.dueDate || null, terms: d.terms || null, docType: d.docType || null, currency: d.currency || null, rate: d.rate || null, totalWorkedOut: Boolean(d.totalWorkedOut), credit: Boolean(d.credit), paid: Boolean(d.paid), paidWith: d.paidWith || null,
    subtotalCents: d.subtotalCents ?? null, totalCents: d.totalCents ?? null,
    taxes: (d.taxes || []).map((t) => ({ id: t.id, label: t.label || t.id, cents: t.cents })), charges: (d.charges || []).map((c) => ({ label: c.label, cents: c.cents })),
    lines: (d.lines || []).map((l) => ({ ...l, key: key(), flags: l.flags || [] })),
  };
}

export const newLine = () => ({ key: key(), qty: 1, uom: 'EA', partNo: null, description: '', price: null, per: 1, amountCents: 0, checked: true, flags: [], itemId: null, jobId: null, costType: 'material' });

/** Quantity x price, in cents, or null when one is missing. */
export function lineMath(l) {
  if (!has(l.qty) || !has(l.price)) return null;
  const c = (Number(l.qty) * Number(l.price) * 100 * (1 - Math.abs(Number(l.discountPct) || 0) / 100)) / (PERS.includes(l.per) ? l.per : 1);
  return Number.isFinite(c) ? Math.round(c) : null;
}

/** Does the line's total follow from its quantity and price (to the cent, allowing a rounded price)? */
export function lineHolds(l) {
  const c = lineMath(l);
  if (c == null) return false;
  const dec = (String(l.price).split('.')[1] || '').length;
  const slack = Math.max(1, (Math.abs(Number(l.qty)) * 50 * 10 ** -Math.max(2, dec)) / (l.per || 1));
  return Math.abs(c - l.amountCents) <= slack + 1e-6;
}

/**
 * A line after an edit. Changing the quantity, price or price unit moves the line total; typing the
 * total keeps it as typed. Either way the line is checked again.
 */
export function editLine(line, patch) {
  const next = { ...line, ...patch };
  if (!('amountCents' in patch) && ['qty', 'price', 'per', 'discountPct'].some((k) => k in patch)) {
    const c = lineMath(next);
    if (c != null) next.amountCents = c;
  }
  if (['qty', 'price', 'per', 'discountPct', 'amountCents'].some((k) => k in patch)) {
    next.checked = lineHolds(next);
    next.flags = next.checked ? [] : ['math'];
  }
  if (patch.checked === true) next.flags = [];
  return next;
}

/** What is still open, worked out the way the server does (services/supplier-mail.js openQuestions). */
export function check(draft) {
  const t = { lines: draft.lines, taxes: draft.taxes, charges: draft.charges, subtotalCents: draft.subtotalCents, totalCents: draft.totalCents, warnings: [] };
  checkTotals(t);
  const doubtful = draft.lines.filter((l) => l.checked === false);
  const open = [];
  if (draft.docType && draft.docType !== 'invoice') open.push('kind');
  if (!draft.vendorId && !draft.supplier) open.push('supplier');
  if (!draft.number && !draft.orderNumber) open.push('number');
  if (!draft.date) open.push('date'); else if (draft.dateOr) open.push('dateOr');
  if (draft.currency === 'USD' && !(draft.rate > 0)) open.push('rate');
  if (!draft.lines.length && !(t.chargesCents && t.addsUp)) open.push('lines'); // reels sent back: a charge and nothing bought
  if (doubtful.length && !t.addsUp) open.push('check');
  if (!t.addsUp) open.push('totals');
  const taxCents = draft.taxes.reduce((s, x) => s + x.cents, 0);
  const extra = t.chargesCents || draft.charges.reduce((s, x) => s + x.cents, 0);
  // How far the lines, charges and taxes are from the printed total.
  const openCents = draft.totalCents == null ? null : draft.totalCents - t.linesCents - taxCents - (t.addsUp ? t.chargesCents : extra);
  return { linesCents: t.linesCents, taxCents, chargesCents: t.chargesCents, addsUp: t.addsUp, linesMatchSubtotal: t.linesMatchSubtotal, open, openCents, doubtful: doubtful.length };
}

/** What a document that isn't an invoice calls itself. */
export const KIND_TEXT = { order: 'This is an order confirmation, not an invoice', quote: 'This is a quote, not an invoice', packing: 'This is a packing slip, not an invoice', statement: 'This is a statement, not an invoice' };
/** The rate to turn the draft's amounts into Canadian dollars: 1 when they already are, null when it is still missing. */
export const toCadRate = (draft) => (draft.currency !== 'USD' ? 1 : draft.rate > 0 ? Number(draft.rate) : null);

/** What to do about an open question, in a few words. */
export function openText(code, draft, c = check(draft)) {
  switch (code) {
    case 'supplier': return 'Pick the supplier';
    case 'number': return 'Type the invoice number';
    case 'date': return 'Set the invoice date';
    case 'dateOr': return 'Check which way the date goes';
    case 'kind': return KIND_TEXT[draft.docType] || 'This isn’t an invoice';
    case 'rate': return 'It’s in US dollars: set the exchange rate';
    case 'lines': return 'Add what was bought';
    case 'check': return c.doubtful === 1 ? 'Check the marked line' : `Check the ${c.doubtful} marked lines`;
    case 'totals': return draft.totalCents == null ? 'Type the total' : 'The amounts don’t add up';
    case 'credit': return 'This is a credit: check the amounts are negative';
    default: return 'Check this invoice';
  }
}

const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const str = (v, n) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };

/** The draft as the server takes it. Blank lines are left out. `jobId` is the invoice's job once a person chose one (null is stock and shop). */
export function readingBody(draft, jobId = undefined) {
  return {
    ...(jobId === undefined ? {} : { jobId: jobId || null }),
    vendorId: draft.vendorId || null, supplier: str(draft.supplier, 100), branch: str(draft.branch, 80), number: str(draft.number, 40), orderNumber: str(draft.orderNumber, 40), po: str(draft.po, 80),
    date: day(draft.date), dateOr: day(draft.dateOr), dueDate: day(draft.dueDate), terms: str(draft.terms, 80), docType: draft.docType || null, currency: draft.currency || null, rate: draft.rate > 0 ? Number(draft.rate) : null, totalWorkedOut: Boolean(draft.totalWorkedOut), credit: Boolean(draft.credit), paid: Boolean(draft.paid), paidWith: draft.paid ? draft.paidWith || null : null,
    subtotalCents: draft.subtotalCents ?? null, totalCents: draft.totalCents ?? null,
    taxes: draft.taxes.filter((t) => t.cents).slice(0, 4).map((t) => ({ id: t.id, label: str(t.label, 40) || t.id, cents: t.cents })),
    charges: draft.charges.filter((c) => c.cents).slice(0, 10).map((c) => ({ label: str(c.label, 60) || 'Other', cents: c.cents })),
    lines: draft.lines.filter((l) => str(l.description, 300) || str(l.partNo, 40) || l.amountCents).slice(0, 200).map((l) => ({
      qty: Number(l.qty) || 0, uom: str(l.uom, 8), partNo: str(l.partNo, 40), description: str(l.description, 300), price: has(l.price) ? Number(l.price) : null, per: PERS.includes(l.per) ? l.per : null, amountCents: Math.round(Number(l.amountCents) || 0),
      ...(str(l.mfrNo, 60) ? { mfrNo: str(l.mfrNo, 60) } : {}), ...(str(l.upc, 20) ? { upc: str(l.upc, 20) } : {}), ...(l.discountPct ? { discountPct: Number(l.discountPct) } : {}),
      itemId: l.itemId || null, jobId: l.jobId || null, costType: l.costType || 'material', checked: l.checked !== false, flags: (l.flags || []).slice(0, 5).map((f) => String(f).slice(0, 20)),
    })),
  };
}

/** The job on some lines (keys), or all of them. */
export const applyJob = (lines, jobId, keys = null) => lines.map((l) => (!keys || keys.has(l.key) ? { ...l, jobId: jobId || null } : l));

/** "Stock and shop" for one line of an invoice that is on a job. Only ever a choice on the screen, never saved: see settleJobs. */
export const STOCK = '~stock';
/**
 * A line without a job goes with the invoice's job. So when some are for stock, the invoice's own job
 * comes off and the lines that relied on it get it by name: { lines, jobId } with the same money on every job.
 */
export function settleJobs(lines, invoiceJobId = null) {
  if (!lines.some((l) => l.jobId === STOCK)) return { lines, jobId: invoiceJobId || null };
  return { lines: lines.map((l) => ({ ...l, jobId: l.jobId === STOCK ? null : l.jobId || invoiceJobId || null })), jobId: null };
}

/** Where the money of a draft goes: [{ jobId, cents, lines }], biggest first. `jobId` null is stock and shop. */
export function byJob(lines, invoiceJobId = null) {
  const m = new Map();
  for (const l of lines) {
    const j = l.jobId || invoiceJobId || null;
    const r = m.get(j) || { jobId: j, cents: 0, lines: 0 };
    r.cents += l.amountCents || 0; r.lines++; m.set(j, r);
  }
  return [...m.values()].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
}

const poKey = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** POs that say how something was bought, not what for: the last one with it says nothing about this one. */
const ANY_PO = new Set(['stock', 'shop', 'shopstock', 'verbal', 'none', 'nopo', 'tbd', 'cash', 'counter', 'pickup', 'willcall', 'phone', 'online', 'email', 'order', 'office', 'truck', 'material', 'materials', 'parts', 'tools']);

/**
 * Where earlier invoices with this PO went: [{ jobId, score, reason }]. One job every time is a clear
 * answer (0.9); several is a list to pick from. Void bills, and ones filed on no job at all, don't count.
 */
export function jobsForPo(po, bills = []) {
  const k = poKey(po);
  if (k.length < 4 || ANY_PO.has(k)) return [];
  const seen = new Map(); // jobId -> the newest bill that went there
  for (const b of bills) {
    if (!b || b.status === 'void' || poKey(b.source?.po) !== k) continue;
    const jobs = new Set((b.lines?.length ? b.lines : [{}]).map((l) => l.jobId || b.jobId || null));
    if (jobs.size === 1 && jobs.has(null)) continue;
    for (const j of jobs) if (!seen.has(j) || (b.date || '') > (seen.get(j).date || '')) seen.set(j, b);
  }
  return [...seen].filter(([j]) => j).map(([jobId, b]) => ({ jobId, score: seen.size === 1 ? 0.9 : 0.5, reason: b.number ? `Same PO as invoice ${b.number}` : 'Same PO as an earlier invoice' }));
}

/** The server's job suggestions with what earlier invoices say. A PO that names a job clearly stands as it is. */
export function withPoMemory(suggestions, po, bills, isOpen = () => true) {
  const list = suggestions || [];
  if (list[0]?.score >= 0.85) return list;
  const past = jobsForPo(po, bills).map((p) => (isOpen(p.jobId) && !stockPo(po) ? p : { ...p, score: Math.min(p.score, 0.5) }));
  const ids = new Set(past.map((p) => p.jobId));
  return [...past, ...list.filter((x) => !ids.has(x.jobId))].sort((a, b) => b.score - a.score);
}
