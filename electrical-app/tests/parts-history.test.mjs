import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyRows, importsOf, readHistorySheets } from '../js/lib/parts-history.js';
import { buildParts, historyRecords } from '../js/lib/parts.js';
import { signatureOf } from '../js/lib/invoice-table.js';

const HEAD = ['Invoice Date', 'Invoice #', 'Supplier', 'Part Number', 'Description', 'Qty', 'UOM', 'Unit Price', 'Extended', 'Job'];
const row = (d, n, s, p, q, price, job = '') => [d, n, s, p, `PART ${p}`, String(q), 'EA', String(price), (q * price).toFixed(2), job];
const vendors = [{ id: 'v-eecol', name: 'EECOL Electric Winnipeg' }, { id: 'v-old', name: 'Old Shop', active: false }];
const jobs = [{ id: 'j1', number: 'J-1043' }];

test('a purchase list is read by its headings, on every sheet that has one', () => {
  const out = readHistorySheets([{ name: 'Notes', rows: [['Hello']] }, { name: '2025', rows: [['EECOL purchase history'], HEAD, row('2025-03-02', '100', 'EECOL', 'QO120', 10, 12.5), row('2025-04-02', '101', 'EECOL', 'QO120', 5, 13)] }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].name, '2025');
  assert.deepEqual(out[0].lines.map((l) => [l.partNo, l.qty, l.amountCents, l.date]), [['QO120', 10, 12500, '2025-03-02'], ['QO120', 5, 6500, '2025-04-02']]);
});

test('a list longer than one read keeps every row', () => {
  const rows = Array.from({ length: 9000 }, (_, i) => row('2025-01-15', String(i), 'EECOL', `P${i}`, 1, 2));
  assert.equal(readHistorySheets([{ name: 'A', rows: [HEAD, ...rows] }])[0].lines.length, 9000);
});

test('headings without a date ask which column is which, and a remembered answer reads it', () => {
  const rows = [['Bought', 'Code', 'Description', 'Qty', 'Price', 'Amount'], ['2025-05-01', 'QO120', 'Breaker', '2', '12.00', '24.00'], ['2025-05-02', 'QO130', 'Breaker', '1', '14.00', '14.00']];
  const [s] = readHistorySheets([{ name: 'S', rows }]);
  assert.equal(s.needsColumns, true);
  const c = s.candidates[0];
  assert.equal(c.signature, signatureOf(c.columns));
  const layouts = { [c.signature]: { columns: { bought: 'date', code: 'partNo', description: 'description', qty: 'qty', price: 'price', amount: 'amount' } } };
  const [again] = readHistorySheets([{ name: 'S', rows }], layouts);
  assert.equal(again.lines.length, 2);
  assert.equal(again.lines[0].date, '2025-05-01');
});

test('rows find their supplier and job; undated, billed and repeated ones are left out', () => {
  const lines = readHistorySheets([{ name: 'S', rows: [HEAD, row('2025-03-02', '100', 'EECOL Electric', 'A1', 1, 5, 'J-1043'), row('', '102', 'EECOL', 'A2', 1, 5), row('2025-03-04', '200', 'EECOL', 'A3', 1, 5), row('2025-03-05', '103', 'Corner Hardware', 'A4', 1, 5), row('2025-03-02', '100', 'EECOL', 'A1', 1, 5)] }])[0].lines;
  const bills = [{ id: 'b', status: 'paid', vendorId: 'v-eecol', number: '200' }];
  const r = historyRows(lines, { vendors, jobs, bills });
  assert.deepEqual(r.dropped, { noDate: 1, billed: 1, repeated: 0 });
  assert.deepEqual(r.rows.map((x) => [x.vendorId, x.supplier ?? null, x.jobId ?? null]), [['v-eecol', null, 'j1'], [null, 'Corner Hardware', null], ['v-eecol', null, null]]);
  assert.deepEqual(r.unknownSuppliers, ['Corner Hardware']);
  // The same file again adds nothing.
  const stored = historyRecords(r.rows, { batchId: 'x', file: 'a.xlsx', at: '2025-06-01T00:00:00Z' }).map((h, i) => ({ id: `h${i}`, ...h }));
  const again = historyRows(lines, { vendors, jobs, bills, history: stored });
  assert.equal(again.rows.length, 0);
  assert.equal(again.dropped.repeated, 3);
  assert.deepEqual(importsOf(stored).map((b) => [b.file, b.count, b.from, b.to]), [['a.xlsx', 3, '2025-03-02', '2025-03-05']]);
  // And they are purchases like any other.
  const a1 = buildParts({ history: stored, vendors }).find((p) => p.partNos.includes('A1'));
  assert.equal(a1.qty, 2);
});

test('a list with no supplier column takes the one picked', () => {
  const rows = [['Date', 'Part Number', 'Description', 'Qty', 'Unit Price', 'Extended'], ['2025-03-02', 'Q1', 'Thing', '2', '5.00', '10.00']];
  const lines = readHistorySheets([{ name: 'S', rows }])[0].lines;
  assert.equal(historyRows(lines, { vendors }).noSupplier, 1);
  assert.equal(historyRows(lines, { vendors, vendorId: 'v-eecol' }).rows[0].vendorId, 'v-eecol');
});

test('projects kept on a sheet of their own are matched by line ID, never by position', () => {
  const HEADS = ['PartNumber', 'Description', 'Quantity', 'UnitPrice', 'PricingUnit', 'LineTotal', 'InvoiceDate', 'PO', 'InvoiceNumber', 'Vendor', 'PurchaseLineID', 'Project', 'Project2'];
  const line = (n, po, wrong, qty = 2) => [`P${n}`, `Part ${n}`, String(qty), '5', 'E', String(qty * 5), '2025-03-02', po, `10${n}`, 'EECOL', `EECOL|10${n}|P${n}   `, '', wrong];
  const list = { name: 'Purchase History', rows: [HEADS, line(1, 'SHOP', 'Barn'), line(2, 'SHOP', '0'), line(3, 'BARN', 'House'), line(4, 'X', 'House'), line(5, 'X', 'Barn', 0)] };
  const given = { name: 'Project Assignment', rows: [['PurchaseLineID', 'Project', 'PO'], ['EECOL|104|P4', 'House', 'X'], ['EECOL|103|P3', '', 'BARN'], ['EECOL|102|P2', 'Barn', 'SHOP'], ['EECOL|101|P1', 'House', 'SHOP'], ['EECOL|105|P5', '', 'X']] };
  const read = readHistorySheets([list, given]), s = read.find((x) => x.name === 'Purchase History');
  assert.deepEqual(s.lines.map((l) => l.job ?? null), ['House', 'Barn', null, 'House']);
  assert.deepEqual(s.projects, { from: 'Project Assignment', count: 3, differ: 3, column: 'Project2' });
  assert.equal(s.nothing, 1); // ordered, nothing shipped
  assert.ok(s.lines.every((l) => !('row' in l)));
  const r = historyRows(s.lines, { vendors, jobs: [{ id: 'barn', number: '1', title: 'Barn' }] });
  // Nobody gave line 3 a project, so its PO doesn't either.
  assert.deepEqual(r.rows.map((x) => x.jobId ?? null), [null, 'barn', null, null]);
  assert.deepEqual(r.unknownJobs.map((j) => [j.name, j.count]), [['House', 2]]);
});

test('another sheet that only shares part numbers does not hand out projects', () => {
  const rows = [HEAD, row('2025-03-02', '100', 'EECOL', 'A1', 1, 5), row('2025-03-03', '101', 'EECOL', 'A2', 1, 5)];
  const [s] = readHistorySheets([{ name: 'S', rows }, { name: 'Kits', rows: [['Part Number', 'Project'], ['A1', 'Barn'], ['A2', 'Barn']] }]);
  assert.deepEqual(s.lines.map((l) => l.job ?? null), [null, null]);
  assert.equal(s.projects, undefined);
});
