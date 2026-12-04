// Fishtape Books phases 2 and 3, the pure parts (js/lib/ledger-ops.js, js/lib/ledger-ops-ui.js):
// AP aging and payment runs, cheque amounts in words, bank statement files, matching, reconciliation
// arithmetic, sales tax returns from ledger lines, the year-end close; and the posting-rule changes
// in js/lib/ledger.js (bill payments in a run, year-end lines left out of the P&L).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agingBucket, apAging, payRunGroups, payRunLines, amountInWords, parseDay, parseAmount, statementFromRows, statementFromOfx, statementKeys,
  autoMatch, recSummary, taxReturn, taxFilingLines, taxPaymentLines, taxPeriods, yearEndLines, isFiscalYearEnd, fiscalYearEnds, payable,
} from '../js/lib/ledger-ops.js';
import { postBillPayment, profitAndLoss, balanceSheet, DEFAULT_CHART } from '../js/lib/ledger.js';
import { selectionSummary, dueBillIds, statementLines, statementTotals, parseMoney, paymentLabel } from '../js/lib/ledger-ops-ui.js';
import { LOCK_SAFE_FIELDS } from '../js/lib/closing.js';

const bill = (o) => ({ kind: 'bill', status: 'open', date: '2026-10-01', lines: [{ qty: 1, unitCents: 10000 }], taxes: [{ id: 'GST', cents: 500 }], ...o });

test('aging buckets by days past due', () => {
  assert.equal(agingBucket('2026-11-30', '2026-11-30'), 'current');
  assert.equal(agingBucket('2026-11-29', '2026-11-30'), 'd30');
  assert.equal(agingBucket('2026-10-01', '2026-11-30'), 'd60');
  assert.equal(agingBucket('2026-09-01', '2026-11-30'), 'd90');
  assert.equal(agingBucket('2026-06-01', '2026-11-30'), 'over');
  assert.equal(agingBucket(null, '2026-11-30'), 'current');
});

test('AP aging: open bills only, by supplier, credits count against the supplier', () => {
  const bills = [
    bill({ id: 'a', vendorId: 'v1', number: 'A', dueDate: '2026-11-20' }),
    bill({ id: 'b', vendorId: 'v1', number: 'B', dueDate: '2026-12-10' }),
    bill({ id: 'c', vendorId: 'v2', number: 'C', dueDate: '2026-08-01' }),
    bill({ id: 'cr', vendorId: 'v1', number: 'CR', lines: [{ qty: 1, unitCents: -2000 }], taxes: [{ id: 'GST', cents: -100 }] }),
    bill({ id: 'paid', vendorId: 'v1', status: 'paid' }),
    bill({ id: 'draft', vendorId: 'v1', status: 'draft' }),
    bill({ id: 'rcpt', vendorId: 'v1', kind: 'receipt', status: 'paid' }),
    bill({ id: 'run', vendorId: 'v1', payment: { paymentId: 'p1' } }),
    bill({ id: 'gone', vendorId: 'v1', deleted: true }),
  ];
  const ap = apAging(bills, [{ id: 'v1', name: 'EECOL' }, { id: 'v2', name: 'Guillevin' }], '2026-11-30');
  assert.equal(ap.totalCents, 10500 + 10500 + 10500 - 2100);
  const v1 = ap.rows.find((r) => r.vendorId === 'v1');
  assert.equal(v1.name, 'EECOL');
  assert.equal(v1.bills.length, 3);
  assert.equal(v1.buckets.d30, 10500);
  assert.equal(v1.buckets.current, 10500);
  assert.equal(v1.buckets.d60, -2100, 'a credit with no due date ages from its date');
  assert.equal(ap.rows.find((r) => r.vendorId === 'v2').buckets.over, 10500);
  assert.equal(v1.bills.find((b) => b.id === 'a').daysLate, 10);
  assert.equal(payable(bills[7]), false, 'already in a payment run');
});

test('payment runs: one per supplier; a supplier at zero or below is a problem', () => {
  const { groups, problems } = payRunGroups([
    bill({ id: 'a', vendorId: 'v1' }), bill({ id: 'b', vendorId: 'v1' }), bill({ id: 'c', vendorId: 'v2' }),
    bill({ id: 'cr', vendorId: 'v3', lines: [{ qty: 1, unitCents: -5000 }], taxes: [] }), bill({ id: 'x', vendorId: null }),
  ]);
  assert.deepEqual(groups.map((g) => [g.vendorId, g.totalCents, g.bills.length]), [['v1', 21000, 2], ['v2', 10500, 1]]);
  assert.deepEqual(problems.map((p) => p.vendorId), ['v3', null]);
  const lines = payRunLines({ vendorId: 'v1', totalCents: 21000, accountId: 'bank-id' });
  assert.equal(lines.reduce((s, l) => s + l.cents, 0), 0);
  assert.deepEqual(lines.map((l) => l.key || l.accountId), ['ap', 'bank-id']);
});

test('cheque amounts in words', () => {
  assert.equal(amountInWords(123456), 'One thousand two hundred thirty-four and 56/100 dollars');
  assert.equal(amountInWords(100000000), 'One million and 00/100 dollars');
  assert.equal(amountInWords(2050), 'Twenty and 50/100 dollars');
  assert.equal(amountInWords(1100000), 'Eleven thousand and 00/100 dollars');
  assert.equal(amountInWords(99), 'Zero and 99/100 dollars');
});

test('statement dates and amounts as banks write them', () => {
  assert.equal(parseDay('2026-11-03'), '2026-11-03');
  assert.equal(parseDay('11/03/2026'), '2026-11-03');
  assert.equal(parseDay('25/03/2026'), '2026-03-25');
  assert.equal(parseDay('3-Nov-2026'), '2026-11-03');
  assert.equal(parseDay('Nov 3, 2026'), '2026-11-03');
  assert.equal(parseDay('20261103120000[-5:EST]'), '2026-11-03');
  assert.equal(parseDay('2026-02-30'), null);
  assert.equal(parseDay('soon'), null);
  assert.equal(parseAmount('(12.50)'), -1250);
  assert.equal(parseAmount('$1,234.56'), 123456);
  assert.equal(parseAmount('45.00 DR'), -4500);
  assert.equal(parseAmount('45.00 CR'), 4500);
  assert.equal(parseAmount(''), null);
});

test('statements: RBC-style (one amount column), debit/credit columns, TD headerless, OFX', () => {
  const rbc = statementFromRows([
    ['Account Type', 'Account Number', 'Transaction Date', 'Cheque Number', 'Description 1', 'Description 2', 'CAD$', 'USD$'],
    ['Chequing', '123', '11/3/2026', '', 'DEPOSIT', 'MOBILE', '1500.00', ''],
    ['Chequing', '123', '11/5/2026', '1042', 'CHEQUE', '', '-250.25', ''],
  ]);
  assert.deepEqual(rbc.map((l) => [l.date, l.cents, l.description, l.ref]), [['2026-11-03', 150000, 'DEPOSIT · MOBILE', null], ['2026-11-05', -25025, 'CHEQUE', '1042']]);
  const split = statementFromRows([['Bank export'], ['Date', 'Description', 'Withdrawals', 'Deposits', 'Balance'], ['2026-11-04', 'FEE', '4.95', '', '100'], ['', 'Opening balance', '', '', '104.95']]);
  assert.deepEqual(split.map((l) => l.cents), [-495]);
  const td = statementFromRows([['11/03/2026', 'ETRANSFER', '', '1500.00', '9000'], ['11/04/2026', 'FEE', '4.95', '', '8995.05']]);
  assert.deepEqual(td.map((l) => l.cents), [150000, -495]);
  assert.throws(() => statementFromRows([['Name', 'Value'], ['a', '1']]), /No transactions found/);
  const ofx = statementFromOfx('<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261105<TRNAMT>-250.25<FITID>abc<NAME>CHQ 1042<MEMO>A &amp; B</STMTTRN><STMTTRN><DTPOSTED>20261106<TRNAMT>10.00<FITID>def<NAME>INT</STMTTRN></BANKTRANLIST>');
  assert.deepEqual(ofx.map((l) => [l.date, l.cents, l.ref, l.description]), [['2026-11-05', -25025, 'abc', 'CHQ 1042 · A & B'], ['2026-11-06', 1000, 'def', 'INT']]);
  assert.equal(statementLines({ text: '<OFX><STMTTRN><DTPOSTED>20261105<TRNAMT>-1<FITID>x</STMTTRN>' })[0].cents, -100);
  const keys = statementKeys([{ date: '2026-11-01', cents: -495, description: 'FEE' }, { date: '2026-11-01', cents: -495, description: 'FEE' }]);
  assert.notEqual(keys[0].dedupe, keys[1].dedupe, 'two identical lines on one day are both kept');
  assert.deepEqual(statementTotals(td), { count: 2, inCents: 150000, outCents: 495, from: '2026-11-03', to: '2026-11-04' });
});

test('auto-match: same amount, closest date within 10 days, one to one', () => {
  const statement = [{ id: 's1', date: '2026-11-05', cents: -10000 }, { id: 's2', date: '2026-11-06', cents: -10000 }, { id: 's3', date: '2026-11-30', cents: 500 }];
  const ledger = [{ id: 1, date: '2026-11-01', cents: -10000 }, { id: 2, date: '2026-11-06', cents: -10000 }, { id: 3, date: '2026-10-01', cents: 500 }];
  assert.deepEqual(autoMatch(statement, ledger), [{ bankLineId: 's1', lineId: 2 }, { bankLineId: 's2', lineId: 1 }]);
});

test('reconciliation arithmetic, bank and card', () => {
  assert.deepEqual(recSummary({ accountType: 'asset', previousCents: 100000, clearedCents: -25000, statementCents: 75000 }), { openingCents: 100000, clearedCents: 75000, statementCents: 75000, differenceCents: 0, balanced: true });
  const card = recSummary({ accountType: 'liability', previousCents: -5000, clearedCents: -2000, statementCents: 7500 });
  assert.equal(card.clearedCents, 7000);
  assert.equal(card.differenceCents, 500);
  assert.equal(card.balanced, false);
});

const accounts = DEFAULT_CHART.map((a) => ({ ...a, id: a.key }));
const ln = (accountId, cents, date, source = 'invoice:x') => ({ accountId, cents, date, source });

test('a GST/HST return from the ledger: balances at period end, the period’s own activity, earlier leftovers', () => {
  const lines = [
    ln('ar', 105000, '2026-07-02'), ln('sales.labour', -100000, '2026-07-02'), ln('tax.gst', -5000, '2026-07-02'),
    ln('cogs.material', 20000, '2026-07-05', 'bill:b'), ln('tax.itc', 1000, '2026-07-05', 'bill:b'), ln('ap', -21000, '2026-07-05', 'bill:b'),
    // late: dated June, after June was filed
    ln('ar', 10500, '2026-06-20'), ln('sales.other', -10000, '2026-06-20'), ln('tax.gst', -500, '2026-06-20'),
    // after the period
    ln('ar', 21000, '2026-10-02'), ln('sales.labour', -20000, '2026-10-02'), ln('tax.gst', -1000, '2026-10-02'),
  ];
  const r = taxReturn('gst', accounts, lines, { from: '2026-07-01', to: '2026-09-30' });
  assert.equal(r.collectedCents, 5500);
  assert.equal(r.creditsCents, 1000);
  assert.equal(r.netCents, 4500);
  assert.equal(r.periodCollectedCents, 5000);
  assert.equal(r.earlierCents, 500);
  assert.equal(r.salesCents, 100000);
  assert.deepEqual(r.lines.map((l) => [l.line, l.cents]), [['101', 100000], ['105', 5500], ['108', 1000], ['109', 4500]]);
  const filing = taxFilingLines('gst', r);
  assert.equal(filing.reduce((s, l) => s + l.cents, 0), 0);
  assert.deepEqual(Object.fromEntries(filing.map((l) => [l.key, l.cents])), { 'tax.gst': 5500, 'tax.itc': -1000, 'tax.remit.gst': -4500 });
  // After filing (the filing lines are in the ledger), the next quarter starts from zero.
  const after = [...lines, ...filing.map((l) => ln(l.key, l.cents, '2026-09-30', 'taxreturn:r1'))];
  const next = taxReturn('gst', accounts, after, { from: '2026-10-01', to: '2026-12-31' });
  assert.equal(next.netCents, 1000);
  assert.equal(next.earlierCents, 0);
  const pay = taxPaymentLines('gst', 4500, 'bank');
  assert.deepEqual(pay.map((l) => [l.key || l.accountId, l.cents]), [['tax.remit.gst', 4500], ['bank', -4500]]);
  const pst = taxReturn('pst', accounts, [ln('tax.pst', -700, '2026-07-02')], { from: '2026-07-01', to: '2026-07-31' });
  assert.equal(pst.netCents, 700);
  assert.equal(pst.lines.at(-1).label, 'To remit');
  assert.throws(() => taxReturn('vat', accounts, [], { from: '2026-01-01', to: '2026-01-31' }), /Unknown/);
});

test('filing periods: last month, last quarter, last fiscal year', () => {
  assert.deepEqual(taxPeriods('2026-12-04').map((p) => [p.from, p.to]), [['2026-11-01', '2026-11-30'], ['2026-07-01', '2026-09-30'], ['2025-01-01', '2025-12-31']]);
  assert.deepEqual(taxPeriods('2026-02-10', '04-01').map((p) => [p.from, p.to]), [['2026-01-01', '2026-01-31'], ['2025-10-01', '2025-12-31'], ['2024-04-01', '2025-03-31']]);
});

test('the year-end close: income and expenses to retained earnings; the P&L still shows the year', () => {
  const lines = [
    ln('ar', 100000, '2025-07-02'), ln('sales.labour', -100000, '2025-07-02'),
    ln('cogs.material', 60000, '2025-07-05', 'bill:b'), ln('ap', -60000, '2025-07-05', 'bill:b'),
    ln('exp.fees', 495, '2025-07-31', 'bankline:x'), ln('bank', -495, '2025-07-31', 'bankline:x'),
    ln('ar', 5000, '2026-01-10'), ln('sales.labour', -5000, '2026-01-10'),
  ];
  const y = yearEndLines(accounts, lines, { through: '2025-12-31' });
  assert.equal(y.netCents, 39505);
  assert.equal(y.lines.reduce((s, l) => s + l.cents, 0), 0);
  assert.equal(y.lines.find((l) => l.key === 'retained').cents, -39505);
  const closed = [...lines, ...y.lines.map((l) => ({ accountId: l.accountId || 'retained', cents: l.cents, date: '2025-12-31', source: 'yearend' }))];
  assert.equal(profitAndLoss(accounts, closed, { from: '2025-01-01', to: '2025-12-31' }).netCents, 39505);
  const bs = balanceSheet(accounts, closed, { asOf: '2025-12-31' });
  assert.equal(bs.earningsCents, 0);
  assert.equal(bs.balanced, true);
  assert.equal(yearEndLines(accounts, closed, { through: '2025-12-31' }).lines.length, 0, 'nothing left to close');
  assert.equal(yearEndLines(accounts, closed, { through: '2026-12-31' }).netCents, 5000);
  assert.equal(isFiscalYearEnd('2025-12-31'), true);
  assert.equal(isFiscalYearEnd('2026-03-31', '04-01'), true);
  assert.equal(isFiscalYearEnd('2025-12-30'), false);
  assert.deepEqual(fiscalYearEnds('2026-01-01', '01-01', '2026-12-04'), ['2025-12-31'], 'the year before the start (its profit is in the opening balances)');
  assert.deepEqual(fiscalYearEnds('2024-05-01', '04-01', '2026-12-04'), ['2026-03-31', '2025-03-31']);
});

test('bill payments: Mark paid uses its date; a bill paid in a run posts nothing on its own', () => {
  const b = bill({ id: 'b', vendorId: 'v1', status: 'paid', updatedAt: '2026-12-01T10:00:00Z', payment: { date: '2026-11-15', method: 'manual' } });
  assert.equal(postBillPayment(b).date, '2026-11-15');
  assert.equal(postBillPayment({ ...b, payment: { paymentId: 'p1', date: '2026-11-15' } }), null);
  assert.equal(postBillPayment({ ...b, payment: null }).date, '2026-12-01', 'older bills fall back as before');
  assert.ok(LOCK_SAFE_FIELDS.bills.includes('payment'), 'a bill in a closed month can still be paid');
});

test('screen helpers: the selection, what is due, money typed in', () => {
  const rows = [
    { vendorId: 'v1', bills: [{ id: 'a', cents: 10000, dueDate: '2026-12-01' }, { id: 'cr', cents: -12000, dueDate: '2026-12-01' }] },
    { vendorId: 'v2', bills: [{ id: 'b', cents: 5000, dueDate: '2027-01-30' }, { id: 'c', cents: 2000, dueDate: null }] },
  ];
  assert.deepEqual(selectionSummary(rows, new Set(['a', 'b'])), { bills: 2, payments: 2, totalCents: 15000, short: [] });
  assert.deepEqual(selectionSummary(rows, new Set(['a', 'cr'])).short, ['v1']);
  assert.deepEqual(dueBillIds(rows, '2026-12-04'), ['a', 'cr', 'c']);
  assert.equal(parseMoney('1,234.50'), 123450);
  assert.equal(parseMoney('(10)'), -1000);
  assert.equal(parseMoney('-0.05'), -5);
  assert.equal(parseMoney('abc'), null);
  assert.equal(paymentLabel({ method: 'cheque', number: 1042 }), 'Cheque 1042');
  assert.equal(paymentLabel({ method: 'eft' }), 'EFT');
});
