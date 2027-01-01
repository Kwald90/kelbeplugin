// Parts & prices: To pay. Which invoices show, ticking many at once, finding them from a supplier's statement,
// what "mark paid" writes, and due dates from a supplier's terms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAY_CSV, bySupplier, canUnpay, dueChanges, filterRows, groupRows, matchNumbers, nextRows, paidPatch, payCsvRow, payRows, rangeOf, sumOf, unpaidPatch } from '../js/lib/parts-pay.js';
import { billOutstanding, dueFromTerms } from '../js/lib/purchasing.js';
import { postBillPayment } from '../js/lib/ledger.js';
import { gridFields } from '../js/lib/invoice-fields.js';

const today = '2026-12-31';
const vendors = [{ id: 'v1', name: 'North Supply' }, { id: 'v2', name: 'Bright Electric' }];
const bill = (id, number, date, cents, o = {}) => ({ id, number, date, dueDate: date, vendorId: 'v1', status: 'open', lines: [{ description: 'x', amountCents: cents }], ...o });
const bills = [
  bill('a', 'NS 0968678', '2026-10-05', 10000, { dueDate: '2026-11-04', source: { po: 'BARN' } }),
  bill('b', 'NS 0968680', '2026-11-20', 2550, { dueDate: '2027-01-04' }),
  bill('c', '766000123', '2026-11-02', 123456, { vendorId: 'v2', dueDate: null, source: { currency: 'USD', originalCents: 90000 } }),
  bill('d', 'NS 0970001', '2026-12-01', -1500),
  bill('p', 'NS 0950000', '2026-09-01', 700, { status: 'paid', payment: { date: '2026-10-01', method: 'cheque', number: '1042' } }),
  bill('q', 'NS 0950001', '2026-09-02', 800, { status: 'paid', payment: { date: '2026-10-01', method: 'cheque', number: '1042' } }),
  bill('r', 'NS 0950002', '2026-09-03', 900, { status: 'paid', payment: { date: '2026-10-09', paymentId: 'run-1' } }),
  bill('s', '9', '2026-09-03', 900, { kind: 'receipt', status: 'paid' }),
  bill('v', 'NS 0950009', '2026-09-03', 900, { status: 'void' }),
];
const open = payRows({ bills, vendors, today }), paid = payRows({ bills, vendors, today, paid: true });
const ids = (rows) => rows.map((r) => r.id);

test('to pay: what is filed and not paid; not receipts, voided or paid ones. A credit takes its part off', () => {
  assert.deepEqual(ids(open), ['a', 'b', 'c', 'd']);
  assert.equal(sumOf(open), 10000 + 2550 + 123456 - 1500);
  assert.deepEqual(open.map((r) => r.overdue), [true, false, false, true]);
  assert.deepEqual([open[2].supplier, open[2].usCents, open[2].due], ['Bright Electric', 90000, null]);
  assert.deepEqual(ids(paid), ['p', 'q', 'r']);
  assert.deepEqual(paid.map((r) => r.locked), [false, false, true], 'one a payment run paid is undone there');
  assert.equal(payRows({ bills: [bill('z', '1', '2026-01-01', 1, { vendorId: 'gone' })], vendors, today })[0].supplier, 'No supplier');
});

test('search by number, supplier, PO or amount; filter by supplier, overdue, due soon and month', () => {
  const f = (o) => ids(filterRows(open, { today, ...o }));
  assert.deepEqual(f({ q: 'bright' }), ['c']);
  assert.deepEqual(f({ q: '$1,234.56' }), ['c']);
  assert.deepEqual(f({ q: 'north 0968' }), ['a', 'b']);
  assert.deepEqual(f({ q: 'barn' }), ['a']);
  assert.deepEqual(f({ vendorId: 'v2' }), ['c']);
  assert.deepEqual(f({ when: 'overdue' }), ['a', 'd']);
  assert.deepEqual(f({ when: 'week' }), ['b']);
  assert.deepEqual(f({ when: 'before:2026-11' }), ['a', 'b', 'c']);
  assert.deepEqual(f({ when: 'month:2026-11' }), ['b', 'c']);
  assert.deepEqual(f({ q: 'nothing' }), []);
});

test('in blocks by supplier, or by payment when paid', () => {
  const g = groupRows(open);
  assert.deepEqual(g.map((x) => [x.supplier, ids(x.rows), x.cents, x.overdue]), [['Bright Electric', ['c'], 123456, 0], ['North Supply', ['a', 'b', 'd'], 11050, 2]]);
  assert.deepEqual(ids(groupRows(open, { sort: 'new' })[1].rows), ['d', 'b', 'a']);
  assert.deepEqual(ids(groupRows(open, { sort: 'big' })[1].rows), ['a', 'b', 'd']);
  assert.deepEqual(groupRows(paid, { paid: true }).map((x) => [x.paidOn, x.reference, ids(x.rows)]), [['2026-10-09', '', ['r']], ['2026-10-01', '1042', ['p', 'q']]]);
  assert.deepEqual(bySupplier(open), [{ supplier: 'Bright Electric', count: 1, cents: 123456 }, { supplier: 'North Supply', count: 3, cents: 11050 }]);
});

test('fifty at a time, then the next fifty, and a range with Shift', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ id: `n${i}` })), picked = new Set();
  for (const want of [50, 50, 20, 0]) { const n = nextRows(many, picked); assert.equal(n.length, want); n.forEach((r) => picked.add(r.id)); }
  assert.equal(picked.size, 120);
  assert.deepEqual(rangeOf(['a', 'b', 'c', 'd'], 'c', 'a'), ['a', 'b', 'c']);
  assert.deepEqual(rangeOf(['a', 'b'], 'gone', 'b'), ['b']);
});

test('numbers from a statement: with dates and amounts beside them, without the letters in front, and what is not there', () => {
  const m = matchNumbers('2026-10-05  NS 0968678   $100.00\n0968680\n766000123, 1234.56\nNS0950000\n5551234\n\nBalance forward\n', open, paid);
  assert.deepEqual(m, { found: ['a', 'b', 'c'], paid: ['NS 0950000'], missing: ['5551234'], unclear: [] });
  const twins = payRows({ bills: [bill('x', 'AB 1234567', '2026-01-01', 1), bill('y', 'CD 1234567', '2026-01-01', 1)], vendors, today });
  assert.deepEqual(matchNumbers('1234567', twins), { found: [], paid: [], missing: [], unclear: ['1234567'] });
  assert.deepEqual(matchNumbers('AB 1234567', twins).found, ['x']);
  assert.deepEqual(matchNumbers('', open), { found: [], paid: [], missing: [], unclear: [] });
});

test('an amount on the line is never taken for another invoice’s number', () => {
  const rows = payRows({ bills: [bill('x', '10000', '2026-01-01', 1), bill('y', '5550001', '2026-01-01', 1)], vendors, today });
  assert.deepEqual(matchNumbers('5550001  100.00', rows).found, ['y']);
  assert.deepEqual(matchNumbers('5550001  $10,000.00', rows).found, ['y']);
  assert.deepEqual(matchNumbers('5550001  10,000.00  (100.00)  $10000', rows).found, ['y']);
  assert.deepEqual(matchNumbers('10/12/26 5550001', payRows({ bills: [bill('x', '101226', '2026-01-01', 1), bill('y', '5550001', '2026-01-01', 1)], vendors, today })).found, ['y']);
  assert.deepEqual(matchNumbers('Total 12,345.00', rows), { found: [], paid: [], missing: [], unclear: [] });
  assert.deepEqual(matchNumbers('3/502188', payRows({ bills: [bill('w', '3/502188', '2026-01-01', 1)], vendors, today })).found, ['w'], 'a slash in the number');
});

test('mark paid, and back: the books follow both ways', () => {
  const b = bills[0], p = { ...b, ...paidPatch({ date: '2026-12-15', method: 'card', number: ' 77 ' }) };
  assert.deepEqual([p.status, p.payment], ['paid', { date: '2026-12-15', method: 'card', number: '77' }]);
  assert.deepEqual(paidPatch({ date: '2026-12-15', method: 'bogus' }).payment, { date: '2026-12-15', method: 'manual' });
  assert.equal(billOutstanding(p), false);
  const entry = postBillPayment(p);
  assert.equal(entry.date, '2026-12-15');
  const cheque = postBillPayment({ ...b, ...paidPatch({ date: '2026-12-15', method: 'cheque' }) });
  const accounts = (e) => e.lines.map((l) => l.account ?? l.accountId ?? l.key).join();
  assert.notEqual(accounts(entry), accounts(cheque), 'a card is owed to the card, a cheque comes from the bank');
  assert.equal(canUnpay(p), true);
  const back = { ...p, ...unpaidPatch() };
  assert.equal(billOutstanding(back), true);
  assert.equal(postBillPayment(back), null);
  assert.deepEqual(bills.filter(canUnpay).map((x) => x.id), ['p', 'q']);
});

test('a supplier’s terms: unpaid invoices get their due date, except one printed on the invoice or in a closed month', () => {
  const list = [
    bill('1', '1', '2026-11-10', 1), bill('2', '2', '2026-11-10', 1, { dueDate: '2026-11-25' }), bill('3', '3', '2026-10-01', 1),
    bill('4', '4', '2026-11-10', 1, { status: 'paid' }), bill('5', '5', '2026-11-10', 1, { vendorId: 'v2' }), bill('6', '6', '2026-11-10', 1, { dueDate: null }), bill('7', '7', '2026-11-10', 1, { dueDate: '2026-12-10' }),
  ];
  const locked = (b) => b.date < '2026-11-01';
  assert.deepEqual(dueChanges(list, { vendorId: 'v1', terms: 'Net 30', locked }), [{ id: '1', dueDate: '2026-12-10' }, { id: '6', dueDate: '2026-12-10' }]);
  assert.deepEqual(dueChanges(list, { vendorId: 'v1', terms: 'Net 60', oldTerms: 'Net 30', locked }).map((c) => c.id), ['1', '6', '7'], 'one the old terms set follows the new');
  assert.deepEqual(dueChanges(list, { vendorId: 'v1', terms: '', oldTerms: 'Net 30', locked }), [{ id: '6', dueDate: '2026-11-10' }, { id: '7', dueDate: '2026-11-10' }]);
});

test('terms as printed: NET30, end of month, end of next month', () => {
  assert.equal(dueFromTerms('2% 10TH FOLLOW NET30', '2026-11-10'), '2026-12-10');
  assert.equal(dueFromTerms('NET EOM', '2026-02-10'), '2026-02-28');
  assert.equal(dueFromTerms('NET EONM', '2026-12-10'), '2027-01-31');
  assert.equal(dueFromTerms('End of month', '2028-02-29'), '2028-02-29');
  assert.equal(dueFromTerms('End of next month', '2026-01-31'), '2026-02-28');
  assert.equal(dueFromTerms('2% 10th', '2026-11-10'), null);
});

test('terms in a sentence, in two languages, and not from words that only look like them', () => {
  const cells = (...rows) => rows.map((r, i) => ({ y: 20 + i * 12, cells: r.map(([s, x = 40]) => ({ x, x2: x + s.length * 5, s })) }));
  const terms = (...rows) => { const f = gridFields(cells(...rows)); return f.terms?.value ?? f.terms ?? null; };
  assert.match(String(terms([['TERMS FOR PROMPT PAYMENT 2% 10TH FOLLOW NET30']])), /NET30$/);
  assert.match(String(terms([['TERMES - PMT TERMS', 40], ['NET EONM', 200]])), /NET EONM/);
  assert.equal(terms([['ALL SALES ARE SUBJECT TO OUR TERMS AND CONDITIONS']]), null);
});

test('the download', () => {
  assert.equal(PAY_CSV.length, payCsvRow(open[0]).length);
  assert.deepEqual(payCsvRow(open[2]), ['Bright Electric', '766000123', '2026-11-02', '', '1234.56', '900.00', '', '', '', '']);
  assert.deepEqual(payCsvRow(paid[0]).slice(7), ['2026-10-01', 'cheque', '1042']);
});
