// Fishtape Books, the general ledger (docs/releases/accounting-gl.md). Pure functions shared by the
// server (services/ledger.js posts entries; routes/v1/ledger.js reports) and the PWA (modules/ledger.js).
//
// Double entry in integer cents. Every business record that moves money posts one balanced journal
// entry: invoices, payments, supplier bills (and paying them), paid receipts. A changed record posts a
// reversal of its last entry and a fresh one; nothing posted is ever edited. Reports are sums of lines.
//
// Accounts carry a `key` for the posting rules ('ar', 'sales.labour', 'tax.gst'...), so a company can
// renumber and rename its chart freely.
import { docTotals, invoiceKind, lineCents } from './money.js';
import { billTotals, lineAmountCents } from './purchasing.js';

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'cogs', 'expense'];
/** Normal balance: assets and expenses are debits, the rest credits. */
export const DEBIT_NORMAL = new Set(['asset', 'cogs', 'expense']);
export const TYPE_LABEL = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', cogs: 'Cost of sales', expense: 'Expenses' };

/**
 * The starting chart for a Canadian electrical contractor. `key` ties an account to the posting rules;
 * numbers follow the usual 1000 assets / 2000 liabilities / 3000 equity / 4000 income / 5000 cost of
 * sales / 6000 expenses layout (Sage 50 and QuickBooks both use it).
 */
export const DEFAULT_CHART = [
  { number: '1000', name: 'Bank: chequing', type: 'asset', key: 'bank' },
  { number: '1010', name: 'Undeposited funds', type: 'asset', key: 'undeposited' },
  { number: '1020', name: 'Stripe clearing', type: 'asset', key: 'stripe' },
  { number: '1050', name: 'Petty cash', type: 'asset', key: 'cash' },
  { number: '1200', name: 'Accounts receivable', type: 'asset', key: 'ar' },
  { number: '1210', name: 'Holdback receivable', type: 'asset', key: 'holdback.receivable' },
  { number: '1300', name: 'Inventory', type: 'asset', key: 'inventory' },
  { number: '1400', name: 'GST/HST input tax credits', type: 'asset', key: 'tax.itc' },
  { number: '1410', name: 'QST input tax refunds', type: 'asset', key: 'tax.itr' },
  { number: '1500', name: 'Vehicles and equipment', type: 'asset', key: 'fixed.equipment' },
  { number: '1510', name: 'Accumulated depreciation', type: 'asset', key: 'fixed.depreciation' },
  { number: '2000', name: 'Accounts payable', type: 'liability', key: 'ap' },
  { number: '2010', name: 'Holdback payable', type: 'liability', key: 'holdback.payable' },
  { number: '2050', name: 'Credit card', type: 'liability', key: 'card' },
  { number: '2100', name: 'GST/HST payable', type: 'liability', key: 'tax.gst' },
  { number: '2110', name: 'PST / RST payable', type: 'liability', key: 'tax.pst' },
  { number: '2120', name: 'QST payable', type: 'liability', key: 'tax.qst' },
  { number: '2130', name: 'GST/HST owing (filed returns)', type: 'liability', key: 'tax.remit.gst' },
  { number: '2140', name: 'PST owing (filed returns)', type: 'liability', key: 'tax.remit.pst' },
  { number: '2150', name: 'QST owing (filed returns)', type: 'liability', key: 'tax.remit.qst' },
  { number: '2200', name: 'Customer deposits', type: 'liability', key: 'deposits' },
  { number: '2300', name: 'Wages payable', type: 'liability', key: 'wages.payable' },
  { number: '2310', name: 'Source deductions payable', type: 'liability', key: 'payroll.remit' },
  { number: '2500', name: 'Loans', type: 'liability', key: 'loans' },
  { number: '3000', name: 'Owner\'s equity', type: 'equity', key: 'equity' },
  { number: '3100', name: 'Retained earnings', type: 'equity', key: 'retained' },
  { number: '3900', name: 'Opening balance equity', type: 'equity', key: 'opening' },
  { number: '4000', name: 'Sales: labour', type: 'income', key: 'sales.labour' },
  { number: '4010', name: 'Sales: materials', type: 'income', key: 'sales.material' },
  { number: '4020', name: 'Sales: other', type: 'income', key: 'sales.other' },
  { number: '4100', name: 'Interest and late charges', type: 'income', key: 'sales.interest' },
  { number: '5000', name: 'Materials', type: 'cogs', key: 'cogs.material' },
  { number: '5100', name: 'Subcontractors', type: 'cogs', key: 'cogs.subcontract' },
  { number: '5200', name: 'Equipment rental', type: 'cogs', key: 'cogs.equipment' },
  { number: '5300', name: 'Job wages', type: 'cogs', key: 'cogs.labour' },
  { number: '5400', name: 'Permits and inspections', type: 'cogs', key: 'cogs.permits' },
  { number: '5900', name: 'Other job costs', type: 'cogs', key: 'cogs.other' },
  { number: '6000', name: 'Vehicle and fuel', type: 'expense', key: 'exp.vehicle' },
  { number: '6100', name: 'Tools and small equipment', type: 'expense', key: 'exp.tools' },
  { number: '6200', name: 'Office and software', type: 'expense', key: 'exp.office' },
  { number: '6300', name: 'Insurance', type: 'expense', key: 'exp.insurance' },
  { number: '6400', name: 'Rent', type: 'expense', key: 'exp.rent' },
  { number: '6500', name: 'Bank and card fees', type: 'expense', key: 'exp.fees' },
  { number: '6600', name: 'Office wages', type: 'expense', key: 'exp.wages' },
  { number: '6700', name: 'Professional fees', type: 'expense', key: 'exp.professional' },
  { number: '6800', name: 'Advertising', type: 'expense', key: 'exp.advertising' },
  { number: '6900', name: 'Other expenses', type: 'expense', key: 'exp.other' },
  { number: '6990', name: 'Rounding', type: 'expense', key: 'rounding' },
];
export const REQUIRED_KEYS = ['bank', 'undeposited', 'stripe', 'cash', 'ar', 'holdback.receivable', 'tax.itc', 'tax.itr', 'ap', 'card', 'tax.gst', 'tax.pst', 'tax.qst',
  'deposits', 'retained', 'opening', 'sales.labour', 'sales.material', 'sales.other', 'sales.interest', 'cogs.material', 'cogs.subcontract', 'cogs.equipment', 'cogs.other', 'exp.fees', 'rounding'];

const int = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);

/** Sales tax charged, by component id, to its payable account. */
export const SALES_TAX_KEY = (id) => ({ GST: 'tax.gst', HST: 'tax.gst', PST: 'tax.pst', RST: 'tax.pst', QST: 'tax.qst' })[String(id || '').toUpperCase()] || 'tax.pst';
/** Tax paid on purchases: GST/HST are input tax credits, QST input tax refunds; PST/RST are a cost. */
export const PURCHASE_TAX_KEY = (id) => ({ GST: 'tax.itc', HST: 'tax.itc', QST: 'tax.itr' })[String(id || '').toUpperCase()] || null;

/** Where money received lands, by payment method. */
export function receiptAccountKey(p) {
  if (p?.stripe || p?.chargeId || p?.paymentIntentId) return 'stripe';
  const m = String(p?.method || '').toLowerCase();
  if (m === 'transfer' || m === 'e-transfer' || m === 'eft') return 'bank';
  return 'undeposited'; // cash, cheques and card slips wait for the deposit
}
/** What a paid receipt or bill payment came out of. */
export const PAID_WITH_KEY = { card: 'card', cash: 'cash', cheque: 'bank', debit: 'bank', transfer: 'bank' };
/** Bill line cost types to cost accounts. */
export const COST_KEY = { material: 'cogs.material', subcontract: 'cogs.subcontract', equipment: 'cogs.equipment', labour: 'cogs.other', other: 'cogs.other', overhead: 'exp.other' };

// ---- lines --------------------------------------------------------------------------------------

/** A signed amount on an account: positive = debit, negative = credit. Zero amounts are dropped. */
const dr = (key, cents, extra = {}) => ({ key, cents: int(cents), ...extra });
const cr = (key, cents, extra = {}) => ({ key, cents: -int(cents), ...extra });

/** Merge same-account lines (same key, job and party) and drop zeros. */
export function compact(lines) {
  const m = new Map();
  for (const l of lines) {
    if (!l || !l.cents) continue;
    const k = [l.key || l.accountId, l.jobId || '', l.clientId || '', l.vendorId || ''].join('|');
    const cur = m.get(k);
    if (cur) cur.cents += l.cents; else m.set(k, { ...l });
  }
  return [...m.values()].filter((l) => l.cents !== 0);
}
export const sumCents = (lines) => lines.reduce((s, l) => s + int(l.cents), 0);
export const isBalanced = (lines) => sumCents(lines) === 0 && lines.some((l) => l.cents);

/** Debit and credit columns from a signed line. */
export const debitOf = (l) => (l.cents > 0 ? l.cents : 0);
export const creditOf = (l) => (l.cents < 0 ? -l.cents : 0);

// ---- posting rules ------------------------------------------------------------------------------

/**
 * The entry an invoice posts, or null (drafts and voids post nothing). Credit invoices have negative
 * lines, so the same rule posts them on the other side.
 *   Dr Accounts receivable (what the customer owes) + Holdback receivable (held back this invoice)
 *   Cr Sales by kind (labour / materials incl. markup / other), Interest, Customer deposits (deposit
 *      invoices; a deposit applied on a later invoice is a negative deposit line, so it debits them),
 *      Holdback receivable (a release invoice bills what was held), sales tax payable per component.
 */
export function postInvoice(inv) {
  if (!inv || inv.status === 'draft' || inv.status === 'void' || !inv.status) return null;
  const t = docTotals(inv);
  const base = { jobId: inv.jobId || null, clientId: inv.clientId || null };
  const lines = [];
  const kind = invoiceKind(inv);
  for (const l of inv.lines || []) {
    const cents = lineCents(l);
    if (!cents) continue;
    if (l.lineType === 'deposit' || (kind === 'deposit' && !l.lineType)) lines.push(cr('deposits', cents, base));
    else if (l.lineType === 'holdback') lines.push(cr('holdback.receivable', cents, base));
    else if (l.lineType === 'interest' || kind === 'interest') lines.push(cr('sales.interest', cents, base));
    else if (l.kind === 'labour') lines.push(cr('sales.labour', cents, base));
    else if (l.kind === 'other') lines.push(cr('sales.other', cents, base));
    else lines.push(cr('sales.material', cents, base));
  }
  if (t.markupCents) lines.push(cr('sales.material', t.markupCents, base));
  for (const tx of t.taxes) if (tx.cents) lines.push(cr(SALES_TAX_KEY(tx.id), tx.cents, base));
  if (t.holdbackCents) lines.push(dr('holdback.receivable', t.holdbackCents, base));
  lines.push(dr('ar', t.totalCents, base));
  // Line rounding never leaves the entry out of balance.
  const off = sumCents(lines);
  if (off) lines.push(cr('rounding', off, base));
  return { date: day(inv.issueDate) || day(inv.date) || day(inv.createdAt), memo: `Invoice ${inv.number || ''}`.trim(), lines: compact(lines) };
}

/**
 * A payment received: Dr the account the money landed in (Stripe clearing, bank, undeposited funds),
 * Cr Accounts receivable. Stripe's fee: Dr Bank and card fees, Cr Stripe clearing. Refunds are negative
 * and post the other way. QuickBooks credit settlements and credit-note applications move nothing in the
 * ledger (they are AR to AR) and post nothing.
 */
export function postPayment(p) {
  if (!p || ['credit', 'credit-note'].includes(p.method)) return null;
  const amount = int(p.amountCents);
  if (!amount) return null;
  const base = { clientId: p.clientId || null, jobId: p.jobId || null };
  const into = receiptAccountKey(p);
  const lines = [dr(into, amount, base), cr('ar', amount, base)];
  const fee = int(p.feeCents ?? p.stripe?.feeCents);
  if (fee && into === 'stripe') lines.push(dr('exp.fees', fee, base), cr('stripe', fee, base));
  return { date: day(p.postedOn) || day(p.date) || day(p.createdAt), memo: `Payment${p.reference ? ` ${p.reference}` : ''}`, lines: compact(lines) };
}

/**
 * A supplier bill (status open or paid) or a paid receipt. Lines go to their cost account (by the
 * line's cost type; a chosen `glKey` or `accountId` wins); GST/HST to input tax credits, QST to input
 * tax refunds, PST/RST into the cost of the lines. A bill credits Accounts payable; a receipt credits
 * what paid it (card, cash, bank). A printed total that differs from lines + taxes by a few cents goes
 * to Rounding. Paying a bill is its own entry (postBillPayment).
 */
export function postBill(b) {
  if (!b || b.status === 'draft' || b.status === 'void' || !b.status) return null;
  const t = billTotals(b);
  const base = { vendorId: b.vendorId || null };
  const lines = [];
  const costLines = [];
  for (const l of b.lines || []) {
    const cents = lineAmountCents(l);
    if (!cents) continue;
    const key = l.glKey || COST_KEY[l.costType] || (b.kind === 'receipt' && !l.jobId ? 'exp.other' : 'cogs.material');
    const line = dr(key, cents, { ...base, jobId: l.jobId || b.jobId || null, ...(l.accountId ? { accountId: l.accountId } : {}) });
    costLines.push(line);
    lines.push(line);
  }
  // Tax: recoverable ones to their asset; the rest spread over the cost lines in proportion.
  let unrecoverable = 0;
  for (const tx of b.taxes || []) {
    const cents = int(tx.cents);
    if (!cents) continue;
    const k = PURCHASE_TAX_KEY(tx.id || tx.label);
    if (k) lines.push(dr(k, cents, base)); else unrecoverable += cents;
  }
  if (unrecoverable) spread(costLines, unrecoverable);
  const total = t.totalCents;
  const from = b.kind === 'receipt' ? (PAID_WITH_KEY[b.paidWith] || 'bank') : 'ap';
  lines.push(cr(from, total, base));
  const off = sumCents(lines);
  if (off) lines.push(cr('rounding', off, base));
  const label = b.kind === 'receipt' ? 'Receipt' : 'Bill';
  return { date: day(b.postedOn) || day(b.date) || day(b.createdAt), memo: `${label}${b.number ? ` ${b.number}` : ''}`, lines: compact(lines) };
}

/** Spread `cents` over lines in proportion to their amounts (the last line takes the remainder). */
function spread(lines, cents) {
  const total = lines.reduce((s, l) => s + l.cents, 0);
  if (!lines.length || !total) return;
  let left = cents;
  lines.forEach((l, i) => {
    const part = i === lines.length - 1 ? left : Math.round(cents * l.cents / total);
    l.cents += part; left -= part;
  });
}

/**
 * Paying a bill (status paid): Dr Accounts payable, Cr what paid it (`payment.method`, else bank), on
 * the payment's date (`payment.date`, set by Mark paid). A bill paid in a payment run (a cheque or EFT
 * from Accounting → Pay bills, `payment.paymentId`) posts nothing here: the run posted one entry for
 * the whole cheque (source 'cheque:<id>'), so the bank line matches the bank statement.
 */
export function postBillPayment(b) {
  if (!b || b.kind === 'receipt' || b.status !== 'paid') return null;
  if (b.payment?.paymentId) return null;
  const total = billTotals(b).totalCents;
  if (!total) return null;
  const base = { vendorId: b.vendorId || null };
  return {
    date: day(b.payment?.date) || day(b.paidOn) || day(b.paidAt) || day(b.updatedAt) || day(b.date),
    memo: `Paid bill${b.number ? ` ${b.number}` : ''}`,
    lines: compact([dr('ap', total, base), cr(PAID_WITH_KEY[b.payment?.method] || PAID_WITH_KEY[b.paidWith] || 'bank', total, base)]),
  };
}

/** Every posting a record makes, keyed by source: [{ source, ...entry }]. */
export function postingsFor(coll, rec) {
  if (!rec) return [];
  const out = [];
  if (coll === 'invoices') { const e = postInvoice(rec); if (e) out.push({ source: `invoice:${rec.id}`, ...e }); }
  else if (coll === 'payments') { const e = postPayment(rec); if (e) out.push({ source: `payment:${rec.id}`, ...e }); }
  else if (coll === 'bills') {
    const e = postBill(rec); if (e) out.push({ source: `bill:${rec.id}`, ...e });
    const p = postBillPayment(rec); if (p) out.push({ source: `billpay:${rec.id}`, ...p });
  }
  return out;
}
/** The sources a record of this collection can post (to reverse them when it stops posting). */
export const sourcesFor = (coll, id) => ({ invoices: [`invoice:${id}`], payments: [`payment:${id}`], bills: [`bill:${id}`, `billpay:${id}`] })[coll] || [];
export const LEDGER_COLLECTIONS = ['invoices', 'payments', 'bills'];

/** Do two postings say the same thing (same date and same signed amounts per account, job and party)? */
export function samePosting(a, b) {
  if (!a || !b || a.date !== b.date) return false;
  const k = (lines) => compact(lines).map((l) => `${l.key || l.accountId}|${l.jobId || ''}|${l.clientId || ''}|${l.vendorId || ''}|${l.cents}`).sort().join(';');
  return k(a.lines) === k(b.lines);
}

/** The lines that undo a posting. */
export const reverseLines = (lines) => lines.map((l) => ({ ...l, cents: -l.cents }));

// ---- reports -------------------------------------------------------------------------------------

/**
 * Balances per account from ledger lines [{ accountId, cents, date }]: signed debit-positive cents.
 * opts.from/opts.to bound the dates (inclusive).
 */
export function balances(lines, { from = null, to = null } = {}) {
  const m = new Map();
  for (const l of lines) {
    if (from && l.date < from) continue;
    if (to && l.date > to) continue;
    m.set(l.accountId, (m.get(l.accountId) || 0) + int(l.cents));
  }
  return m;
}

/** Trial balance rows: every account with a balance, debit or credit column, totals that agree. */
export function trialBalance(accounts, lines, { asOf = null } = {}) {
  const bal = balances(lines, { to: asOf });
  const rows = sortAccounts(accounts).map((a) => ({ account: a, cents: bal.get(a.id) || 0 })).filter((r) => r.cents);
  const debit = rows.reduce((s, r) => s + Math.max(0, r.cents), 0);
  const credit = rows.reduce((s, r) => s + Math.max(0, -r.cents), 0);
  return { rows: rows.map((r) => ({ ...r, debitCents: Math.max(0, r.cents), creditCents: Math.max(0, -r.cents) })), debitCents: debit, creditCents: credit, balanced: debit === credit };
}

/** Income statement for a period: income, cost of sales, gross profit, expenses, net income (positive = profit). */
export function profitAndLoss(accounts, lines, { from, to }) {
  // A year-end close moves the year's income and expenses to retained earnings; the statement for that
  // year still shows them (closing entries, and their reversals, carry source 'yearend').
  const bal = balances(lines.filter((l) => l.source !== 'yearend'), { from, to });
  const section = (type) => {
    const rows = sortAccounts(accounts.filter((a) => a.type === type)).map((a) => ({ account: a, cents: natural(a, bal.get(a.id) || 0) })).filter((r) => r.cents);
    return { rows, totalCents: rows.reduce((s, r) => s + r.cents, 0) };
  };
  const income = section('income'), cogs = section('cogs'), expense = section('expense');
  const grossCents = income.totalCents - cogs.totalCents;
  return { from, to, income, cogs, grossCents, grossPct: income.totalCents ? Math.round((grossCents / income.totalCents) * 1000) / 10 : null, expense, netCents: grossCents - expense.totalCents };
}

/**
 * Balance sheet at a date: assets = liabilities + equity, where equity includes the profit not yet
 * closed to retained earnings (every income and expense line up to the date that a year-end close
 * hasn't moved; closing entries carry source 'yearend').
 */
export function balanceSheet(accounts, lines, { asOf }) {
  const bal = balances(lines, { to: asOf });
  const section = (type) => {
    const rows = sortAccounts(accounts.filter((a) => a.type === type)).map((a) => ({ account: a, cents: natural(a, bal.get(a.id) || 0) })).filter((r) => r.cents);
    return { rows, totalCents: rows.reduce((s, r) => s + r.cents, 0) };
  };
  const assets = section('asset'), liabilities = section('liability'), equity = section('equity');
  let earnings = 0;
  for (const a of accounts) if (['income', 'cogs', 'expense'].includes(a.type)) earnings -= bal.get(a.id) || 0;
  const equityTotal = equity.totalCents + earnings;
  return { asOf, assets, liabilities, equity, earningsCents: earnings, equityTotalCents: equityTotal, balanced: assets.totalCents === liabilities.totalCents + equityTotal };
}

/** A balance shown the way accountants read it: positive in the account's normal direction. */
export const natural = (account, signed) => (DEBIT_NORMAL.has(account.type) ? signed : -signed);

/** Accounts in chart order (number, then name). */
export function sortAccounts(accounts) {
  const order = ACCOUNT_TYPES;
  return [...accounts].sort((a, b) => (order.indexOf(a.type) - order.indexOf(b.type)) || String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }) || String(a.name).localeCompare(String(b.name)));
}

/** The GL detail of one account: lines in date order with a running balance (natural sign). */
export function accountDetail(account, lines, { from = null, to = null } = {}) {
  const before = lines.filter((l) => l.accountId === account.id && from && l.date < from).reduce((s, l) => s + int(l.cents), 0);
  let run = before;
  const rows = lines.filter((l) => l.accountId === account.id && (!from || l.date >= from) && (!to || l.date <= to))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.entryId).localeCompare(String(b.entryId)))
    .map((l) => { run += int(l.cents); return { ...l, debitCents: debitOf(l), creditCents: creditOf(l), balanceCents: natural(account, run) }; });
  return { account, openingCents: natural(account, before), rows, closingCents: natural(account, run) };
}

// ---- manual entries and opening balances ----------------------------------------------------------

/** What's wrong with a manual journal entry: [message]. Lines: [{ accountId, debitCents, creditCents }]. */
export function manualEntryProblems(e, accountIds = null) {
  const out = [];
  if (!day(e?.date)) out.push('Give the entry a date.');
  const lines = (e?.lines || []).filter((l) => int(l.debitCents) || int(l.creditCents));
  if (lines.length < 2) out.push('An entry needs at least two lines.');
  for (const l of lines) {
    if (int(l.debitCents) && int(l.creditCents)) out.push('A line is a debit or a credit, not both.');
    if (int(l.debitCents) < 0 || int(l.creditCents) < 0) out.push('Amounts are positive; put a credit in the credit column.');
    if (!l.accountId || (accountIds && !accountIds.has(l.accountId))) out.push('Every line needs an account from the chart.');
  }
  const d = lines.reduce((s, l) => s + int(l.debitCents), 0), c = lines.reduce((s, l) => s + int(l.creditCents), 0);
  if (lines.length >= 2 && d !== c) out.push(`Debits (${(d / 100).toFixed(2)}) and credits (${(c / 100).toFixed(2)}) must be equal.`);
  if (!String(e?.memo || '').trim()) out.push('Say what the entry is for.');
  return [...new Set(out)];
}

/** A QuickBooks/Sage trial-balance export (rows of account name/number, debit, credit) → opening lines. */
export function openingFromTrialBalance(rows, accounts) {
  const byKey = new Map();
  for (const a of accounts) {
    byKey.set(norm(a.name), a);
    if (a.number) byKey.set(norm(a.number), a);
    if (a.number) byKey.set(norm(`${a.number} ${a.name}`), a);
  }
  const lines = [], missing = [];
  for (const r of rows) {
    const name = String(r.account || '').trim();
    if (!name || /^total/i.test(name)) continue;
    const debit = parseCents(r.debit), credit = parseCents(r.credit);
    if (!debit && !credit) continue;
    const a = byKey.get(norm(name)) || byKey.get(norm(name.replace(/^\d+\s*[-·:]?\s*/, ''))) || byKey.get(norm(name.split(':').pop()));
    if (!a) { missing.push({ name, debitCents: debit, creditCents: credit }); continue; }
    lines.push({ accountId: a.id, cents: debit - credit });
  }
  const off = sumCents(lines);
  return { lines, missing, outOfBalanceCents: off };
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function parseCents(v) {
  if (v == null || v === '') return 0;
  const s = String(v).replace(/[$,\s]/g, '');
  const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
  const n = Number(s.replace(/[()-]/g, ''));
  return Number.isFinite(n) ? (neg ? -1 : 1) * Math.round(n * 100) : 0;
}

/** QuickBooks account types to ours (Account List export, "Type" column). */
export function typeFromQuickBooks(t) {
  const s = norm(t);
  if (/receivable|bank|current asset|fixed asset|other asset|asset/.test(s)) return 'asset';
  if (/payable|credit card|liabilit/.test(s)) return 'liability';
  if (/equity/.test(s)) return 'equity';
  if (/cost of goods|cost of sales|cogs/.test(s)) return 'cogs';
  if (/other income|income|revenue/.test(s)) return 'income';
  if (/expense/.test(s)) return 'expense';
  return null;
}

// ---- KPIs ------------------------------------------------------------------------------------------

/** Headline numbers from a balance sheet and a year-to-date P&L. */
export function kpis(accounts, lines, { asOf, yearStart }) {
  const bal = balances(lines, { to: asOf });
  const byKey = (k) => accounts.filter((a) => a.key === k).reduce((s, a) => s + (bal.get(a.id) || 0), 0);
  const sumType = (pred) => accounts.filter(pred).reduce((s, a) => s + natural(a, bal.get(a.id) || 0), 0);
  const cash = byKey('bank') + byKey('undeposited') + byKey('cash') + byKey('stripe');
  const ar = byKey('ar') + byKey('holdback.receivable');
  const ap = -(byKey('ap') + byKey('holdback.payable'));
  const taxOwing = -(byKey('tax.gst') + byKey('tax.pst') + byKey('tax.qst')) - (byKey('tax.itc') + byKey('tax.itr'));
  const pl = profitAndLoss(accounts, lines, { from: yearStart, to: asOf });
  const current = { assets: sumType((a) => a.type === 'asset' && !String(a.key || '').startsWith('fixed.')), liabilities: sumType((a) => a.type === 'liability' && a.key !== 'loans') };
  return {
    cashCents: cash, arCents: ar, apCents: ap, taxOwingCents: taxOwing,
    revenueYtdCents: pl.income.totalCents, grossPct: pl.grossPct, netYtdCents: pl.netCents,
    workingCapitalCents: current.assets - current.liabilities,
    currentRatio: current.liabilities ? Math.round((current.assets / current.liabilities) * 100) / 100 : null,
  };
}
