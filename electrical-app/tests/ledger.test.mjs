// The general ledger (docs/releases/accounting-gl.md): posting rules balance and land on the right
// accounts; reports add up (trial balance, P&L, balance sheet); manual entries and opening balances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/lib/ledger.js';
import { docTotals } from '../js/lib/money.js';

const by = (entry) => Object.fromEntries(L.compact(entry.lines.map((l) => ({ key: l.key, cents: l.cents }))).map((l) => [l.key, l.cents]));
const GST5 = { id: 'GST', label: 'GST', pct: 5, applies: { material: true, labour: true, other: true } };
const PST7 = { id: 'PST', label: 'PST', pct: 7, applies: { material: true, labour: false, other: false } };

test('the default chart has every account the posting rules need, once', () => {
  const keys = L.DEFAULT_CHART.map((a) => a.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of L.REQUIRED_KEYS) assert.ok(keys.includes(k), k);
  assert.equal(new Set(L.DEFAULT_CHART.map((a) => a.number)).size, L.DEFAULT_CHART.length);
  for (const a of L.DEFAULT_CHART) assert.ok(L.ACCOUNT_TYPES.includes(a.type), a.name);
});

test('invoice: AR, sales by kind (markup with materials), GST and PST payable; balanced', () => {
  const inv = {
    id: 'i1', number: 'INV-1', status: 'sent', issueDate: '2026-11-03', clientId: 'c1', jobId: 'j1', markupPct: 10,
    taxes: [GST5, PST7],
    lines: [{ kind: 'labour', qty: 8, unitCents: 9500 }, { kind: 'material', qty: 10, unitCents: 1000 }, { kind: 'other', qty: 1, unitCents: 5000 }],
  };
  const t = docTotals(inv);
  const e = L.postInvoice(inv);
  assert.ok(L.isBalanced(e.lines));
  assert.equal(e.date, '2026-11-03');
  const m = by(e);
  assert.equal(m.ar, t.totalCents);
  assert.equal(m['sales.labour'], -76000);
  assert.equal(m['sales.material'], -(10000 + 1000), 'markup is material income');
  assert.equal(m['sales.other'], -5000);
  assert.equal(m['tax.gst'], -t.taxes.find((x) => x.id === 'GST').cents);
  assert.equal(m['tax.pst'], -t.taxes.find((x) => x.id === 'PST').cents);
  assert.ok(e.lines.every((l) => l.jobId === 'j1' && l.clientId === 'c1'));
  assert.equal(L.postInvoice({ ...inv, status: 'draft' }), null);
  assert.equal(L.postInvoice({ ...inv, status: 'void' }), null);
});

test('holdback: held amount to holdback receivable; the release invoice bills it back', () => {
  const inv = { id: 'i2', status: 'sent', issueDate: '2026-11-04', taxes: [GST5], holdback: { pct: 10 }, lines: [{ kind: 'labour', qty: 1, unitCents: 100000 }] };
  const t = docTotals(inv);
  const e = L.postInvoice(inv);
  assert.ok(L.isBalanced(e.lines));
  const m = by(e);
  assert.equal(m['holdback.receivable'], t.holdbackCents);
  assert.equal(m.ar, t.totalCents);
  const rel = L.postInvoice({ id: 'i3', kind: 'holdback-release', status: 'sent', issueDate: '2026-12-20', taxes: [GST5], lines: [{ lineType: 'holdback', kind: 'labour', qty: 1, unitCents: 10000 }] });
  assert.ok(L.isBalanced(rel.lines));
  assert.equal(by(rel)['holdback.receivable'], -10000);
});

test('deposits: a deposit invoice is a liability; applying it on the final invoice debits it', () => {
  const dep = L.postInvoice({ id: 'd1', kind: 'deposit', status: 'sent', issueDate: '2026-10-01', taxes: [], lines: [{ qty: 1, unitCents: 200000 }] });
  assert.deepEqual(by(dep), { deposits: -200000, ar: 200000 });
  const fin = L.postInvoice({ id: 'f1', status: 'sent', issueDate: '2026-11-01', taxes: [], lines: [{ kind: 'labour', qty: 1, unitCents: 500000 }, { lineType: 'deposit', qty: 1, unitCents: -200000 }] });
  assert.ok(L.isBalanced(fin.lines));
  assert.equal(by(fin).deposits, 200000);
  assert.equal(by(fin).ar, 300000);
});

test('a credit invoice posts the other way', () => {
  const e = L.postInvoice({ id: 'cr1', kind: 'credit', status: 'sent', issueDate: '2026-11-05', taxes: [GST5], lines: [{ kind: 'labour', qty: 1, unitCents: -10000 }] });
  assert.deepEqual(by(e), { 'sales.labour': 10000, 'tax.gst': 500, ar: -10500 });
});

test('payments: where the money lands, Stripe fees, refunds; credit settlements post nothing', () => {
  assert.deepEqual(by(L.postPayment({ id: 'p1', amountCents: 52500, method: 'check', date: '2026-11-10' })), { undeposited: 52500, ar: -52500 });
  assert.deepEqual(by(L.postPayment({ id: 'p2', amountCents: 52500, method: 'transfer', date: '2026-11-10' })), { bank: 52500, ar: -52500 });
  const s = L.postPayment({ id: 'p3', amountCents: 100000, method: 'card', stripe: { feeCents: 320 }, chargeId: 'ch_1', date: '2026-11-11' });
  assert.deepEqual(by(s), { stripe: 100000 - 320, ar: -100000, 'exp.fees': 320 });
  assert.ok(L.isBalanced(s.lines));
  assert.deepEqual(by(L.postPayment({ id: 'p4', amountCents: -5000, method: 'refund', date: '2026-11-12' })), { undeposited: -5000, ar: 5000 });
  assert.equal(L.postPayment({ id: 'p5', amountCents: 5000, method: 'credit-note' }), null);
  assert.equal(L.postPayment({ id: 'p6', amountCents: 5000, method: 'credit' }), null);
  assert.equal(L.postPayment({ id: 'p7', amountCents: 5000, method: 'cash', date: '2026-11-01', postedOn: '2026-11-03' }).date, '2026-11-03', 'a late posting date wins');
});

test('bills: cost by type, GST to input tax credits, PST into the cost, AP; paying it', () => {
  const b = {
    id: 'b1', kind: 'bill', status: 'open', number: 'EECOL-881', date: '2026-11-06', vendorId: 'v1',
    lines: [{ description: 'Wire', qty: 10, unitCents: 1000, costType: 'material', jobId: 'j1' }, { description: 'Lift rental', amountCents: 20000, costType: 'equipment', jobId: 'j1' }],
    taxes: [{ id: 'GST', cents: 1500 }, { id: 'PST', cents: 2100 }],
  };
  const e = L.postBill(b);
  assert.ok(L.isBalanced(e.lines));
  const m = by(e);
  assert.equal(m['tax.itc'], 1500);
  assert.equal(m['cogs.material'] + m['cogs.equipment'], 30000 + 2100, 'PST is part of the cost');
  assert.equal(m['cogs.material'], 10000 + 700);
  assert.equal(m.ap, -33600);
  assert.equal(L.postBillPayment(b), null, 'not paid yet');
  const paid = L.postBillPayment({ ...b, status: 'paid', paidOn: '2026-11-20' });
  assert.deepEqual(by(paid), { ap: 33600, bank: -33600 });
  assert.equal(paid.date, '2026-11-20');
  const all = L.postingsFor('bills', { ...b, status: 'paid', paidOn: '2026-11-20' });
  assert.deepEqual(all.map((x) => x.source), ['bill:b1', 'billpay:b1']);
});

test('a paid receipt credits what paid it; a printed total a cent off goes to rounding', () => {
  const r = L.postBill({ id: 'r1', kind: 'receipt', status: 'paid', paidWith: 'card', date: '2026-11-07', lines: [{ amountCents: 4000 }], taxes: [{ id: 'GST', cents: 200 }], totalCents: 4201 });
  assert.ok(L.isBalanced(r.lines));
  const m = by(r);
  assert.equal(m.card, -4201);
  assert.equal(m['exp.other'], 4000);
  assert.equal(m.rounding, 1);
  assert.equal(L.postBillPayment({ id: 'r1', kind: 'receipt', status: 'paid', lines: [{ amountCents: 1 }] }), null, 'receipts are already paid');
});

test('changed records: the same posting is recognised; a different one is not', () => {
  const a = L.postInvoice({ id: 'i', status: 'sent', issueDate: '2026-11-03', taxes: [], lines: [{ kind: 'labour', qty: 1, unitCents: 100 }] });
  const b = L.postInvoice({ id: 'i', status: 'paid', issueDate: '2026-11-03', taxes: [], lines: [{ kind: 'labour', qty: 1, unitCents: 100 }] });
  assert.ok(L.samePosting(a, b), 'paid status changes nothing in the ledger');
  const c = L.postInvoice({ id: 'i', status: 'sent', issueDate: '2026-11-03', taxes: [], lines: [{ kind: 'labour', qty: 1, unitCents: 101 }] });
  assert.ok(!L.samePosting(a, c));
  assert.ok(L.isBalanced([...a.lines, ...L.reverseLines(a.lines)].concat({ key: 'ar', cents: 1 }, { key: 'x', cents: -1 })));
});

test('reports: trial balance agrees, P&L, balance sheet balances with this year\'s profit', () => {
  const accounts = L.DEFAULT_CHART.map((a, i) => ({ ...a, id: `a${i}` }));
  const id = (k) => accounts.find((a) => a.key === k).id;
  const post = (date, e) => e.lines.map((l) => ({ accountId: id(l.key), cents: l.cents, date }));
  const lines = [
    { accountId: id('bank'), cents: 1000000, date: '2026-01-01' }, { accountId: id('opening'), cents: -1000000, date: '2026-01-01' },
    ...post('2026-11-03', L.postInvoice({ id: 'i', status: 'sent', issueDate: '2026-11-03', taxes: [GST5], lines: [{ kind: 'labour', qty: 1, unitCents: 100000 }] })),
    ...post('2026-11-06', L.postBill({ id: 'b', kind: 'bill', status: 'open', date: '2026-11-06', lines: [{ amountCents: 40000, costType: 'material' }], taxes: [{ id: 'GST', cents: 2000 }] })),
    ...post('2026-11-10', L.postPayment({ id: 'p', amountCents: 105000, method: 'transfer', date: '2026-11-10' })),
  ];
  const tb = L.trialBalance(accounts, lines, { asOf: '2026-12-31' });
  assert.ok(tb.balanced);
  const pl = L.profitAndLoss(accounts, lines, { from: '2026-01-01', to: '2026-12-31' });
  assert.equal(pl.income.totalCents, 100000);
  assert.equal(pl.cogs.totalCents, 40000);
  assert.equal(pl.grossCents, 60000);
  assert.equal(pl.grossPct, 60);
  assert.equal(pl.netCents, 60000);
  const bs = L.balanceSheet(accounts, lines, { asOf: '2026-12-31' });
  assert.ok(bs.balanced, JSON.stringify({ a: bs.assets.totalCents, l: bs.liabilities.totalCents, e: bs.equityTotalCents }));
  assert.equal(bs.earningsCents, 60000);
  const k = L.kpis(accounts, lines, { asOf: '2026-12-31', yearStart: '2026-01-01' });
  assert.equal(k.cashCents, 1000000 + 105000);
  assert.equal(k.apCents, 42000);
  assert.equal(k.taxOwingCents, 5000 - 2000, 'GST charged less input tax credits');
  const gl = L.accountDetail(accounts.find((a) => a.key === 'ar'), lines.map((l, i) => ({ ...l, entryId: String(i) })), { from: '2026-11-01' });
  assert.equal(gl.rows.length, 2);
  assert.equal(gl.closingCents, 0);
});

test('manual entries are checked; opening balances come from a trial balance export', () => {
  const ids = new Set(['a', 'b']);
  assert.deepEqual(L.manualEntryProblems({ date: '2026-11-30', memo: 'Depreciation', lines: [{ accountId: 'a', debitCents: 500 }, { accountId: 'b', creditCents: 500 }] }, ids), []);
  assert.ok(L.manualEntryProblems({ date: '2026-11-30', memo: 'x', lines: [{ accountId: 'a', debitCents: 500 }, { accountId: 'b', creditCents: 400 }] }, ids).some((m) => /equal/.test(m)));
  assert.ok(L.manualEntryProblems({ date: '', memo: '', lines: [] }, ids).length >= 3);
  const accounts = [{ id: 'x1', number: '1000', name: 'Bank: chequing' }, { id: 'x2', number: '2100', name: 'GST/HST payable' }, { id: 'x3', number: '3900', name: 'Opening balance equity' }];
  const o = L.openingFromTrialBalance([
    { account: '1000 Bank: chequing', debit: '$12,500.00', credit: '' },
    { account: 'GST/HST Payable', debit: '', credit: '1,250.00' },
    { account: 'Opening Balance Equity', debit: '', credit: '11250' },
    { account: 'Mystery account', debit: '10', credit: '' },
    { account: 'TOTAL', debit: '12510', credit: '12500' },
  ], accounts);
  assert.deepEqual(o.lines, [{ accountId: 'x1', cents: 1250000 }, { accountId: 'x2', cents: -125000 }, { accountId: 'x3', cents: -1125000 }]);
  assert.deepEqual(o.missing.map((m) => m.name), ['Mystery account']);
  assert.equal(o.outOfBalanceCents, 0);
  assert.equal(L.parseCents('(1,234.50)'), -123450);
  assert.equal(L.typeFromQuickBooks('Accounts receivable (A/R)'), 'asset');
  assert.equal(L.typeFromQuickBooks('Cost of Goods Sold'), 'cogs');
  assert.equal(L.typeFromQuickBooks('Credit Card'), 'liability');
  assert.equal(L.typeFromQuickBooks('Other Income'), 'income');
});
