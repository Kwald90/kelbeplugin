// Parts & prices: Overview's numbers, billing a customer at cost plus a markup, the workbook with
// projects by name, and the copy on the company's own drive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartBuckets, overview, periodRange, spendLines, topOf } from '../js/lib/parts-overview.js';
import { chargeInvoice, chargeLine, chargeRows, lineTotal, partLine, sellCents, toMarkup } from '../js/lib/parts-charge.js';
import { historyRows, newJobTitle, onlyHere, readHistorySheets, sameLists } from '../js/lib/parts-history.js';
import { letterhead } from '../js/lib/invoice-fields.js';
import { roleOf, sheetRows } from '../js/lib/invoice-table.js';
import { restoreConflicts, unbilledTm } from '../js/lib/tm.js';
import { endingOf, placeOf, safeName } from '../js/lib/parts-copy.js';
import { buildParts, jobShelfRows } from '../js/lib/parts.js';

const vendors = [{ id: 'v1', name: 'EECOL Electric' }, { id: 'v2', name: 'Anixter' }];
const line = (partNo, qty, amountCents, o = {}) => ({ partNo, description: `PART ${partNo}`, qty, uom: 'EA', per: 1, price: amountCents / qty / 100, amountCents, costType: 'material', ...o });
const bills = [
  { id: 'b1', status: 'open', vendorId: 'v1', number: '1', date: '2026-02-10', jobId: 'j1', totalCents: 0, lines: [line('A1', 10, 5000, { billable: true }), line('W1', 100, 6500, { uom: 'M', billable: true }), { description: 'Freight', qty: 1, amountCents: 1500, costType: 'other', billable: true }] },
  { id: 'b2', status: 'paid', vendorId: 'v1', number: '2', date: '2025-11-05', jobId: null, lines: [line('A1', 2, 1100), line('B2', 1, 900, { jobId: 'j2' })] },
  { id: 'b3', status: 'void', vendorId: 'v1', number: '3', date: '2026-02-11', jobId: 'j1', lines: [line('A1', 10, 999999)] },
];
const history = [{ id: 'h1', rows: [{ date: '2025-01-15', vendorId: null, supplier: 'EECOL', invoiceNumber: '88', partNo: 'A1', description: 'PART A1', qty: 4, uom: 'EA', price: 4, per: 1, amountCents: 1600, jobId: 'j1' }, { date: '2025-01-16', supplier: 'Corner Store', partNo: 'Z', description: 'Tape', qty: 1, price: 3, per: 1, amountCents: 300 }] }];
const src = { bills, history, items: [], vendors };

test('overview: totals, projects, suppliers and months, with voids left out and names joined to their supplier', () => {
  const o = overview(src);
  assert.equal(o.cents, 5000 + 6500 + 1500 + 1100 + 900 + 1600 + 300);
  assert.equal(o.invoices, 3, 'two bills and one imported invoice number');
  assert.deepEqual(o.jobs.map((j) => [j.jobId, j.cents, j.first, j.last]), [['j1', 14600, '2025-01-15', '2026-02-10'], ['j2', 900, '2025-11-05', '2025-11-05']]);
  assert.deepEqual(o.noJob, { cents: 1400, lines: 2 });
  assert.deepEqual(o.suppliers.map((s) => [s.vendorId || s.supplier, s.cents]), [['v1', 16600], ['Corner Store', 300]]);
  assert.equal(o.months.length, 14, 'January 2025 to February 2026, empty months too');
  assert.equal(o.months.reduce((s, m) => s + m.cents, 0), o.cents);
  assert.equal(o.jobs.reduce((s, j) => s + j.cents, 0) + o.noJob.cents, o.cents);
});

test('overview: a period, a supplier and a project', () => {
  const all = spendLines(src);
  assert.equal(overview(null, { all, from: '2026-01-01', to: '2026-12-31' }).cents, 13000);
  assert.equal(overview(null, { all, supplier: 'Corner Store' }).cents, 300);
  assert.equal(overview(null, { all, jobId: 'j2' }).cents, 900);
  assert.equal(overview(null, { all, jobId: null }).cents, 1400);
  assert.equal(overview(null, { all, from: '2030-01-01', to: '2030-02-01' }).months.length, 0);
});

test('periods and what they are compared with', () => {
  assert.deepEqual(periodRange('year', '2026-03-09'), { from: '2026-01-01', to: '2026-03-09', before: { from: '2025-01-01', to: '2025-03-09' } });
  assert.deepEqual(periodRange('12m', '2026-03-09'), { from: '2025-03-10', to: '2026-03-09', before: { from: '2024-03-10', to: '2025-03-09' } });
  assert.deepEqual(periodRange('last', '2026-03-09').from, '2025-01-01');
  assert.equal(periodRange('year', '2028-02-29').before.to, '2027-02-28');
  assert.equal(periodRange('all', '2026-03-09').before, null);
});

test('the chart: months, then quarters, then years; a long tail is one bar', () => {
  const m = (n) => Array.from({ length: n }, (_, i) => ({ month: `${2020 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, cents: 100 }));
  assert.equal(chartBuckets(m(12)).by, 'month');
  const q = chartBuckets(m(36)); assert.equal(q.by, 'quarter'); assert.deepEqual([q.rows.length, q.rows[0].cents, q.rows[0].label], [12, 300, 'Jan to Mar 2020']);
  assert.equal(chartBuckets(m(96)).rows.length, 8);
  const rows = Array.from({ length: 12 }, (_, i) => ({ cents: 12 - i }));
  assert.deepEqual(topOf(rows, 8).rest, { cents: 10, count: 4 });
  assert.equal(topOf(rows.slice(0, 9), 8).rest, null, 'never "1 more"');
});

test('billing a project: one row a part, freight on its own, nothing twice', () => {
  const { rows, billed } = chargeRows('j1', src, []);
  assert.equal(billed, 0);
  assert.deepEqual(rows.map((r) => [r.partNo, r.qty, r.costCents, r.kind]), [['A1', 14, 6600, 'material'], ['W1', 100, 6500, 'material'], [null, 1, 1500, 'other']]);
  const made = chargeInvoice(rows, { markupPct: 20 });
  assert.deepEqual(made.tm.billLineIds.sort(), ['b1#0', 'b1#1', 'b1#2']);
  assert.deepEqual(made.tm.historyLineIds, ['h1#0']);
  const inv = { id: 'i1', status: 'draft', ...made };
  assert.deepEqual([chargeRows('j1', src, [inv]).rows.length, chargeRows('j1', src, [inv]).billed], [0, 4]);
  assert.equal(chargeRows('j1', src, [{ ...inv, status: 'void' }]).rows.length, 3, 'voiding frees them');
  // The time-and-material builder sees them as billed too, and a void can't come back over a newer one.
  const u = unbilledTm({ job: { id: 'j1', billingMode: 'tm' }, settings: {}, bills, invoices: [inv] });
  assert.equal(u.materials.length, 0);
  assert.equal(restoreConflicts({ ...inv, id: 'old', status: 'void' }, [inv]).length, 4);
});

test('the markup comes out right, whatever the unit', () => {
  assert.deepEqual(chargeLine({ name: 'Breaker', unit: 'EA', qty: 10, costCents: 5000 }, 25), { itemId: null, labourHours: 0, kind: 'material', description: 'Breaker', qty: 10, unitCents: 625 });
  assert.equal(chargeLine({ name: 'Wire', unit: 'M', qty: 75, costCents: 9000 }, 10).description, 'Wire (per m)');
  // Screws at 4.3 cents: whole cents would be 7% off, so it is one amount.
  const screws = chargeLine({ name: 'Screws', unit: 'EA', qty: 1000, costCents: 4300 }, 0);
  assert.deepEqual([screws.qty, screws.unitCents, screws.description], [1, 4300, '1,000 Screws']);
  for (const [qty, cost, pct] of [[3, 1000, 15], [250.5, 33333, 22.5], [7, 1, 0], [12, 98765, 40]]) {
    const l = chargeLine({ name: 'x', unit: 'EA', qty, costCents: cost }, pct), want = Math.round(cost * (1 + pct / 100));
    assert.ok(Math.abs(lineTotal(l) - want) <= Math.max(1, want * 0.005), `${qty} at ${cost} +${pct}%: ${lineTotal(l)} against ${want}`);
    assert.ok(Number.isInteger(l.unitCents));
  }
  // A return: the credit is one negative amount.
  assert.deepEqual([chargeLine({ name: 'Back', unit: 'EA', qty: -2, costCents: -500 }, 10)].map((l) => [l.qty, l.unitCents])[0], [1, -550]);
  const one = chargeInvoice([{ name: 'a', qty: 1, costCents: 1000, refs: [] }, { name: 'b', qty: 2, costCents: 500, refs: [] }], { markupPct: 10, oneLine: 'Materials' });
  assert.deepEqual(one.lines.map((l) => [l.description, l.qty, l.unitCents]), [['Materials', 1, 1650]]);
});

test('markup typed the way people type it', () => {
  assert.deepEqual(['25', '25%', ' 12,5 ', '0', '', 'abc', '-5', '5000'].map(toMarkup), [25, 25, 12.5, 0, null, null, null, null]);
  const [p] = buildParts({ bills: [bills[1]], vendors }).filter((x) => x.partNos.includes('A1'));
  assert.equal(sellCents(p, 20), 660);
  assert.deepEqual(partLine(p, 20), { itemId: null, description: 'PART A1', qty: 1, unitCents: 660, labourHours: 0, kind: 'material' });
});

const HEAD = ['PartNumber', 'Description', 'Quantity', 'UnitPrice', 'PricingUnit', 'LineTotal', 'InvoiceDate', 'PO', 'InvoiceNumber', 'Vendor', 'PurchaseLineID', 'Project', 'Project2'];
const buy = (p, q, price, u, total, d, n, job = '') => [p, `THING ${p}`, String(q), String(price), u, String(total), d, 'SHOP', n, 'Eecol', `Eecol|${n}`, job, ''];
const mine = [buy('F1', 10, 2, 'E', 20, '2025-01-05', 'WP 1', 'barn reno'), buy('F2', 200, 150, 'C', 300, '2025-01-06', 'WP 2', 'Barn  Reno'), buy('F3', 25, 28043.36, 'KM', 701.08, '2025-02-01', 'WP 3', 'Shop')];

test('someone’s own workbook: headings written as one word, a backup tab, projects by name', () => {
  assert.deepEqual(HEAD.map(roleOf), ['partNo', 'description', 'qty', 'price', 'per', 'amount', 'date', 'po', 'invoiceNumber', 'supplier', null, 'job', null]);
  const sheets = readHistorySheets([
    { name: 'PriceHistory', rows: [['PartNumber', 'UnitPrice', 'InvoiceDate'], ['F1', '2', '2025-01-05'], ['F2', '150', '2025-01-06'], ['F3', '28043.36', '2025-02-01']] },
    { name: 'PurchaseHistory_Backup', rows: [HEAD, ...mine] }, { name: 'Purchase History', rows: [HEAD, ...mine] }]);
  const at = sheets.findIndex((s) => s.name === 'Purchase History'), same = sameLists(sheets);
  assert.equal(same.has(at), false);
  assert.ok(sheets.every((s, i) => i === at || !s.lines.length || same.get(i) === at));
  const r = historyRows(sheets[at].lines, { vendors, jobs: [{ id: 'j9', number: 'J-9', title: 'Shop' }] });
  assert.deepEqual(r.rows.map((x) => [x.partNo, x.amountCents, x.vendorId, x.jobId || null]), [['F1', 2000, 'v1', null], ['F2', 30000, 'v1', null], ['F3', 70108, 'v1', 'j9']]);
  assert.deepEqual(r.unknownJobs, [{ name: 'Barn reno', count: 2, cents: 32000, last: '2025-01-06' }], 'the same project however it is typed');
  // Once it is a job, its lines find it.
  const again = historyRows(sheets[at].lines, { vendors, jobs: [{ id: 'j9', title: 'Shop' }, { id: 'j10', title: 'Barn reno' }] });
  assert.deepEqual([again.unknownJobs.length, again.rows.filter((x) => x.jobId === 'j10').length], [0, 2]);
});

test('a backup tab can hold purchases that are nowhere else: they are found, and nothing counts twice', () => {
  const read = (...tabs) => { const s = readHistorySheets(tabs.map(([name, rows]) => ({ name, rows: [HEAD, ...rows] }))); return [s, onlyHere(s, sameLists(s))]; };
  const newer = [buy('F1', 5, 2, 'E', 10, '2026-08-11', '2000101'), buy('F9', 1, 7, 'E', 7, '2026-08-11', '2000101'), buy('F2', 100, 150, 'C', 150, '2026-09-11', '2000202')];
  let [s, x] = read(['Purchase History', mine], ['PurchaseHistory_Backup', [...newer, ...mine]]);
  assert.deepEqual([...x].map(([i, e]) => [s[i].name, e.lines.map((l) => l.partNo), e.invoices, e.differ]), [['PurchaseHistory_Backup', ['F1', 'F9', 'F2'], 2, 0]]);
  // A true copy has nothing of its own, whatever way its numbers are written.
  const long = (n, how) => mine.map((r, i) => r.map((c, k) => (k === 8 ? how(`12345${i}`) : c)));
  [, x] = read(['Purchase History', long(0, (n) => `WP 0${n}`)], ['Backup', long(0, (n) => n)]);
  assert.equal(x.size, 0);
  // The same invoice with another amount is a question for a person, never a purchase to add.
  [, x] = read(['Purchase History', mine], ['Backup', [...mine.slice(0, 2), buy('F3', 25, 30000, 'KM', 750, '2025-02-01', 'WP 3')]]);
  assert.deepEqual([...x.values()].map((e) => [e.lines.length, e.differ]), [[0, 1]]);
  // No invoice number, and on no other sheet: said, not added.
  [, x] = read(['Purchase History', mine], ['Backup', [...mine, buy('F7', 1, 5, 'E', 5, '2026-03-01', '')]]);
  assert.deepEqual([...x.values()].map((e) => [e.lines.length, e.differ, e.loose]), [[0, 0, 1]]);
  // Two backups with the same newer invoices: once.
  [s, x] = read(['Purchase History', mine], ['Backup', [...mine, ...newer]], ['Old backup', [...mine, ...newer]]);
  assert.equal([...x.values()].reduce((n, e) => n + e.lines.length, 0), 3);
  // A price list worked out from the purchases is not a list of purchases.
  s = readHistorySheets([{ name: 'Purchase History', rows: [HEAD, ...mine] }, { name: 'PriceHistory', rows: [['PartNumber', 'UnitPrice', 'InvoiceDate'], ['F1', '2', '2025-01-05'], ['F2', '150', '2025-01-06'], ['F3', '9', '2026-02-01']] }]);
  assert.equal(onlyHere(s, sameLists(s)).size, 0);
});

test('two sheets of different purchases are both kept; a job number beats a name', () => {
  const s = (name, day) => ({ name, columns: [{ role: 'amount' }], lines: [1, 2, 3].map((n) => ({ partNo: `P${n}`, date: `${day}-0${n}` })) });
  assert.equal(sameLists([s('2024', '2024-05'), s('2025', '2025-05')]).size, 0);
  const l = [{ date: '2025-01-05', partNo: 'A', description: 'A', qty: 1, price: 1, per: 1, amountCents: 100, job: 'J-7' }];
  assert.equal(historyRows(l, { jobs: [{ id: 'name', title: 'J-7', number: 'J-1' }, { id: 'no', number: 'J-7', title: 'x' }] }).rows[0].jobId, 'no');
  assert.equal(newJobTitle('  north   barn '), 'North barn');
});

test('names on the drive work on Windows and exFAT', () => {
  assert.deepEqual(placeOf({ date: '2025-03-02', number: 'WP 0957/945' }, 'EECOL: Electric?'), { dirs: ['2025', 'EECOL Electric'], base: '2025-03-02 EECOL Electric WP 0957 945' });
  assert.deepEqual(placeOf({}, null), { dirs: ['No date', 'Unknown supplier'], base: 'Unknown supplier' });
  assert.equal(safeName('CON'), 'Unnamed'); assert.equal(safeName('..'), 'Unnamed'); assert.equal(safeName('a. '), 'a');
  assert.deepEqual([endingOf({ contentType: 'application/pdf' }), endingOf({ filename: 'x.XLSM' }), endingOf({})], ['pdf', 'xlsm', 'bin']);
});

test('a spreadsheet’s own headings are never taken for the supplier', () => {
  assert.equal(letterhead(sheetRows([['Our code', 'What it is', 'How many', 'Each', 'Line'], ['QO120', 'Breaker', '4', '13', '52']])), null);
  assert.equal(letterhead(sheetRows([['Prairie Wire'], ['Our code', 'What it is', 'How many', 'Each', 'Line']])), 'Prairie Wire');
});

test('billing: the same part from two suppliers is one row for the customer', () => {
  const two = [bills[0], { id: 'b9', status: 'open', vendorId: 'v2', number: '9', date: '2026-03-01', jobId: 'j1', lines: [line('ZZ-1', 5, 3000, { description: 'PART A1' })] }];
  const r = chargeRows('j1', { bills: two, vendors }).rows.find((x) => x.name === 'PART A1');
  assert.deepEqual([r.qty, r.costCents, r.refs.length], [15, 8000, 2]);
});

// Ten elbows bought for the shelf at $2.00, three taken for j2 and one brought back.
const shelfSrc = {
  ...src,
  items: [{ id: 'pvc', name: 'PVC 90 1/2', unit: 'each', sku: 'P90', stock: { shop: 8 } }],
  bills: [...bills, { id: 'b9', status: 'open', vendorId: 'v1', number: '9', date: '2026-02-12', jobId: null, lines: [line('P90', 10, 2000, { itemId: 'pvc', shelf: { qty: 10, locationId: 'shop' } })] }],
  stockMoves: [
    { id: 'm0', itemId: 'pvc', toLocationId: 'shop', qty: 10, use: 'receive', billId: 'b9', unitCostCents: 200, unitCostExact: 200, date: '2026-02-12' },
    { id: 'm1', itemId: 'pvc', fromLocationId: 'shop', jobId: 'j2', qty: 3, use: 'job', unitCostCents: 200, unitCostExact: 200, date: '2026-02-20' },
    { id: 'm2', itemId: 'pvc', toLocationId: 'shop', jobId: 'j2', qty: 1, use: 'return', returnOf: 'm1', unitCostCents: 200, unitCostExact: 200, date: '2026-02-21' },
  ],
};

test('taken off the shelf: the job’s cost goes up, what was spent does not', () => {
  const before = overview({ ...shelfSrc, stockMoves: [] }), o = overview(shelfSrc);
  assert.equal(o.cents, before.cents, 'spent once, when it was bought');
  assert.equal(o.shelfCents, 400);
  assert.equal(o.jobs.find((j) => j.jobId === 'j2').cents, before.jobs.find((j) => j.jobId === 'j2').cents + 400);
  assert.equal(o.noJob.cents, before.noJob.cents - 400);
  assert.equal(o.jobs.reduce((s, j) => s + j.cents, 0) + o.noJob.cents, o.cents);
  assert.deepEqual(jobShelfRows('j2', shelfSrc), [{ itemId: 'pvc', name: 'PVC 90 1/2', unit: 'each', qty: 2, costCents: 400, lastDate: '2026-02-21' }]);
  assert.deepEqual(jobShelfRows('j1', shelfSrc), []);
});

test('billing a customer for shelf stock: once, less what came back', () => {
  const { rows } = chargeRows('j2', shelfSrc);
  const r = rows.find((x) => x.itemId === 'pvc');
  assert.deepEqual([r.qty, r.costCents, [...r.refs].sort()], [2, 400, ['move:m1', 'move:m2']]);
  const inv = chargeInvoice([r], { markupPct: 25 });
  assert.equal(inv.lines[0].qty * inv.lines[0].unitCents, 500);
  const again = chargeRows('j2', shelfSrc, [{ id: 'inv', status: 'sent', ...inv }]);
  assert.equal(again.rows.some((x) => x.itemId === 'pvc'), false);
});
