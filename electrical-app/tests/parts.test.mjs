// Parts and prices (js/lib/parts.js) and reading sheets (js/lib/invoice-table.js): one part under
// several suppliers' numbers, true unit prices from C and M pricing, price changes, cheaper suppliers,
// job breakdowns and splits to the cent, past purchases from a spreadsheet. All data is made up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../js/lib/parts.js';
import * as T from '../js/lib/invoice-table.js';

const vendors = [
  { id: 'v-e1', name: 'EECOL Winnipeg' }, { id: 'v-e2', name: 'Eecol Brandon' }, { id: 'v-w', name: 'Westburne', email: 'desk@westburne.ca' }, { id: 'v-x', name: 'Corner Hardware' },
];
const line = (partNo, qty, amountCents, o = {}) => ({ partNo, description: o.description || `${partNo} · THING ${partNo}`, qty, amountCents, uom: 'EA', costType: 'material', ...o });
const bill = (id, date, vendorId, lines, o = {}) => ({ id, date, vendorId, number: id.toUpperCase(), status: 'open', lines, taxes: [], ...o });

describe('unit prices', () => {
  test('come from the amount charged, so C and M pricing and cents rounding do not matter', () => {
    assert.deepEqual(P.unitCost({ qty: 75, uom: 'M', per: 1000, amountCents: 8918 }), { unit: 'M', qty: 75, dollars: 89.18 / 75 });
    assert.deepEqual(P.unitCost({ qty: 100, uom: 'FT', per: 100, amountCents: 6250 }), { unit: 'FT', qty: 100, dollars: 0.625 });
    assert.deepEqual(P.unitCost({ qty: 2, uom: 'C', per: 1, amountCents: 12500 }), { unit: 'EA', qty: 200, dollars: 0.625 }, 'two hundred pieces');
    assert.deepEqual(P.unitCost({ qty: 100, uom: 'C', per: 100, amountCents: 6250 }), { unit: 'EA', qty: 100, dollars: 0.625 });
    assert.equal(P.unitCost({ qty: 0, amountCents: 100 }), null);
    assert.equal(P.unitCost({ qty: 3, amountCents: null }), null);
  });
  test('feet and metres compare; a box and an each do not', () => {
    assert.equal(P.convertPrice(1, 'FT', 'M').toFixed(4), '3.2808');
    assert.equal(P.convertPrice(P.convertPrice(1, 'FT', 'M'), 'M', 'FT').toFixed(6), '1.000000');
    assert.equal(P.convertPrice(1, 'BOX', 'EA'), null);
    assert.equal(P.convertPrice(1, null, 'EA'), 1);
  });
  test('print whole cents as money and finer prices to four decimals', () => {
    assert.equal(P.fmtUnitPrice(12.45), '$12.45');
    assert.equal(P.fmtUnitPrice(0.625), '$0.625');
    assert.equal(P.fmtUnitPrice(1189), '$1,189.00');
    assert.equal(P.fmtUnitPrice(null), '—');
  });
});

describe('which part a line is', () => {
  const items = [
    { id: 'i-brk', sku: 'QO120', name: 'Breaker 1P 20A QO', supplierParts: [{ supplier: 'eecol', partNo: 'BRK-QO120' }] },
    { id: 'i-old', sku: 'X9', name: 'Old', mergedInto: 'i-brk' },
    { id: 'i-num', sku: '1204', name: 'Numeric SKU' },
    { id: 'i-bc', sku: 'ZZZ', name: 'Barcoded', barcode: '0785901234567' },
  ];
  const ix = P.partIndex({ items, vendors });
  test('by the supplier number on the item, whatever the punctuation and whichever branch', () => {
    assert.deepEqual(ix.resolve({ partNo: 'brk qo-120' }, 'v-e1'), { key: 'item:i-brk', itemId: 'i-brk', via: 'supplier' });
    assert.equal(ix.resolve({ partNo: 'BRK-QO120' }, 'v-e2').itemId, 'i-brk');
    assert.equal(ix.resolve({ partNo: 'BRK-QO120' }, 'v-w').itemId, null, 'a number at one supplier says nothing about another');
  });
  test('by a distinctive SKU or a barcode anywhere, never by a bare number', () => {
    assert.deepEqual(ix.resolve({ partNo: 'QO120' }, 'v-w'), { key: 'item:i-brk', itemId: 'i-brk', via: 'sku' });
    assert.equal(ix.resolve({ partNo: '1204' }, 'v-w').itemId, null);
    assert.equal(ix.resolve({ partNo: 'whatever', upc: '0785901234567' }, 'v-w').via, 'barcode');
  });
  test('a link on the line wins, and follows merges', () => {
    assert.equal(ix.resolve({ itemId: 'i-old', partNo: 'nope' }, 'v-w').itemId, 'i-brk');
  });
  test('no part number: the description at that supplier', () => {
    const a = ix.resolve({ description: 'GFCI receptacle 20A' }, 'v-x'), b = ix.resolve({ description: 'gfci  RECEPTACLE 20a' }, 'v-x');
    assert.equal(a.key, b.key); assert.equal(a.itemId, null);
  });
  test('suggestions respect sizes: 14/2 is not 12/2', () => {
    const wire = [{ id: 'a', name: 'NMD90 14/2 white 150m' }, { id: 'b', name: 'NMD90 12/2 yellow 150m' }, { id: 'c', name: 'Receptacle duplex 15A white' }];
    const s = P.suggestItems({ partNo: 'NMD14/2150', description: 'NMD90 14/2 WHITE 150M' }, wire);
    assert.equal(s[0].item.id, 'a');
    assert.ok(s[0].score > (s.find((x) => x.item.id === 'b')?.score || 0) + 0.15);
    assert.equal(P.suggestItems({ description: 'RECPT DPLX 15A WHT' }, wire)[0].item.id, 'c', 'counter shorthand');
  });
  test('merging keeps both numbers and never touches a bill', () => {
    const m = P.mergeItems(items[0], { id: 'i-2', supplierSku: 'WB-1', supplier: 'Westburne', barcode: '123456789012' }, { family: () => 'westburne' });
    assert.deepEqual(m.into.supplierParts.map((x) => [x.supplier, x.partNo]), [['eecol', 'BRK-QO120'], ['westburne', 'WB-1']]);
    assert.equal(m.into.barcode, '123456789012');
    assert.deepEqual(m.from, { mergedInto: 'i-brk' });
  });
});

describe('history and prices', () => {
  const items = [{ id: 'i-brk', sku: 'QO120', name: 'Breaker', costCents: 1200, supplierParts: [{ supplier: 'eecol', partNo: 'BRK-QO120' }] }];
  const bills = [
    bill('b1', '2026-08-01', 'v-e1', [line('BRK-QO120', 10, 12000, { jobId: 'j1' })]),
    bill('b2', '2026-10-01', 'v-w', [line('QO120', 5, 5500)], { jobId: 'j2' }),
    bill('b3', '2026-11-20', 'v-e2', [line('BRK-QO120', 20, 27000), line('BRK-QO120', 2, 2700)], { jobId: 'j1' }),
    bill('b4', '2026-11-25', 'v-e1', [line('BRK-QO120', -4, -5400)], { jobId: 'j1', kind: 'receipt', status: 'paid' }),
    bill('b5', '2026-12-01', 'v-e1', [line('BRK-QO120', 100, 1)], { status: 'draft' }),
    bill('b6', '2026-12-01', 'v-e1', [line('BRK-QO120', 100, 1)], { status: 'void' }),
  ];
  const parts = P.buildParts({ bills, items, vendors, today: '2026-12-25' });
  const p = parts[0];
  test('one part from three suppliers records; drafts and voids do not count; a return is not a price', () => {
    assert.equal(parts.length, 1);
    assert.equal(p.itemId, 'i-brk');
    assert.equal(p.purchases.length, 5);
    assert.equal(p.last.price, 13.5);
    assert.equal(p.previous.price, 11, 'the invoice before, not another line of the same one');
    assert.equal(p.changePct, 22.7);
    assert.deepEqual([p.low, p.high], [11, 13.5]);
    assert.equal(p.qty, 33, '10 + 5 + 20 + 2 - 4');
    assert.equal(p.spentCents, 12000 + 5500 + 27000 + 2700 - 5400);
    assert.deepEqual(p.suppliers.map((s) => [s.vendorId, s.price]), [['v-w', 11], ['v-e1', 12], ['v-e2', 13.5]], 'cheapest first');
  });
  test('checking a new invoice: against the last price, and a cheaper supplier', () => {
    const c = P.priceCheck(p, { dollars: 14.85, unit: 'EA', date: '2026-12-02', vendorId: 'v-e2' });
    assert.equal(c.changePct, 10);
    assert.equal(c.cheaper.vendorId, 'v-w');
    assert.equal(P.priceCheck(p, { dollars: 5, unit: 'BOX', date: '2026-12-02' }), null, 'a box price is not compared with an each price');
    assert.equal(P.priceCheck(null, { dollars: 1 }), null);
  });
  test('what changed, and what a cheaper supplier would have saved', () => {
    const [c] = P.priceChanges(parts, { since: '2026-11-01' });
    assert.deepEqual([c.changePct, c.from, c.to, c.impactCents], [22.7, 11, 13.5, 500]);
    assert.deepEqual(P.priceChanges(parts, { since: '2026-12-10' }), []);
    const [s] = P.savings(parts);
    assert.deepEqual([s.best.vendorId, s.saveCents], ['v-w', 500]);
  });
  test('adding a supplier number to an item pulls in past purchases without editing a bill', () => {
    const b = [bill('b9', '2026-01-05', 'v-x', [line('CH-77', 3, 4500)])];
    assert.equal(P.buildParts({ bills: b, items, vendors })[0].itemId, null);
    const linked = [{ ...items[0], supplierParts: P.withSupplierPart(items[0], { supplier: 'v-x', partNo: 'CH-77' }) }];
    assert.equal(P.buildParts({ bills: b, items: linked, vendors })[0].itemId, 'i-brk');
    assert.equal(linked[0].supplierParts.length, 2);
    assert.equal(P.withSupplierPart(linked[0], { supplier: 'v-x', partNo: 'ch 77' }).length, 2, 'the same number is not added twice');
  });
  test('search finds parts by any supplier number, loosely typed', () => {
    const names = new Map(vendors.map((v) => [v.id, v.name]));
    for (const q of ['breaker', 'brkqo120', 'qo-120', 'westburne break']) assert.ok(P.partMatches(p, q, { vendorNames: names }), q);
    assert.equal(P.partMatches(p, 'receptacle', { vendorNames: names }), false);
  });
});

describe('jobs', () => {
  const bills = [
    bill('b1', '2026-10-01', 'v-w', [line('A1-X', 10, 10000), line('B2-X', 2, 5000, { jobId: 'j2' }), line('FRT', 1, 1000, { costType: 'other' })], { jobId: 'j1', taxes: [{ id: 'GST', cents: 800 }, { id: 'RST', cents: 1120 }] }),
    bill('b2', '2026-10-05', 'v-w', [line('A1-X', 5, 6000)], { jobId: 'j1' }),
  ];
  test('items used on a job with quantity, price range and cost, and its share of the tax as printed', () => {
    const rows = P.jobParts('j1', { bills, vendors });
    assert.deepEqual(rows.map((r) => [r.partNo, r.qty, r.low, r.high, r.costCents]), [['A1-X', 15, 10, 12, 16000]]);
    const t = P.jobTotals('j1', { bills });
    assert.deepEqual([t.materialCents, t.otherCents, t.taxes, t.totalCents], [16000, 1000, { GST: 550, RST: 770 }, 16000 + 1000 + 1320]);
    assert.equal(P.jobTotals('j2', { bills }).taxCents, 250 + 350);
    assert.deepEqual(P.jobsWithParts({ bills }).map((j) => j.jobId), ['j1', 'j2']);
  });
  test('a line split across jobs adds up to the cent', () => {
    const out = P.splitLine(line('W', 100, 10001), [{ qty: 33, jobId: 'a' }, { qty: 33, jobId: 'b' }, { qty: 34, jobId: null }]);
    assert.equal(out.reduce((s, l) => s + l.amountCents, 0), 10001);
    assert.deepEqual(out.map((l) => [l.qty, l.jobId]), [[33, 'a'], [33, 'b'], [34, null]]);
    const neg = P.splitLine(line('W', -3, -1000), [{ qty: -1, jobId: 'a' }, { qty: -1, jobId: 'b' }, { qty: -1, jobId: 'c' }]);
    assert.equal(neg.reduce((s, l) => s + l.amountCents, 0), -1000);
    assert.throws(() => P.splitLine(line('W', 10, 100), [{ qty: 4 }, { qty: 5 }]), /add up to 9, not 10/);
    assert.throws(() => P.splitLine(line('W', 10, 100), [{ qty: 0 }, { qty: 10 }]), /needs a quantity/);
  });
});

describe('spreadsheets', () => {
  test('an invoice as a sheet: labels above, table, totals below, numbers without decimals', () => {
    const rows = T.sheetRows([['Westburne'], ['Invoice Number', '7704999'], ['Invoice Date', '2026-11-30'], ['Customer PO', 'SHOP'], [],
      ['Item Number', 'Description', 'Qty Ordered', 'Qty Shipped', 'UOM', 'Unit Price', 'Extended Price'], ['QO120', 'Breaker 20A', '12', '10', 'EA', '13', '130'], ['EMT050', 'EMT 1/2', '100', '100', 'C', '68.4', '68.4'],
      [], ['', '', '', '', '', 'Subtotal', '198.4'], ['', '', '', '', '', 'GST', '9.92'], ['', '', '', '', '', 'Total', '208.32']]);
    const d = T.readDocument({ rows });
    assert.deepEqual([d.supplier.key, d.number, d.date, d.po, d.subtotalCents, d.totalCents, d.addsUp], ['westburne', '7704999', '2026-11-30', 'SHOP', 19840, 20832, true]);
    assert.deepEqual(d.lines.map((l) => [l.partNo, l.qty, l.per, l.amountCents, l.checked]), [['QO120', 10, 1, 13000, true], ['EMT050', 100, 100, 6840, true]]);
    assert.equal(T.readPurchaseList(rows), null, 'one invoice, not a list of purchases');
  });
  test('a list of past purchases: date, supplier and invoice on every row', () => {
    const rows = T.sheetRows([['Date', 'Supplier', 'Invoice #', 'Part #', 'Description', 'Qty', 'Unit', 'Price', 'Total', 'Job'],
      ['2026-02-01', 'Eecol', 'IN1', 'BRK-QO120', 'Breaker', '4', 'EA', '11.95', '47.80', 'Smith'], ['2026-03-01', 'Eecol', 'IN2', 'BRK-QO120', 'Breaker', '2', 'EA', '12.10', '24.20', '']]);
    const l = T.readPurchaseList(rows);
    assert.equal(l.rows.length, 2);
    assert.deepEqual([l.rows[0].date, l.rows[0].supplier, l.rows[0].invoiceNumber, l.rows[0].job, l.rows[0].price], ['2026-02-01', 'Eecol', 'IN1', 'Smith', 11.95]);
    const history = P.historyRecords(l.rows, { batchId: 'imp1', file: 'eecol.xlsx', at: '2026-12-25T00:00:00Z' });
    const parts = P.buildParts({ history, bills: [bill('b1', '2026-11-20', 'v-e1', [line('BRK-QO120', 1, 1300)])], vendors });
    assert.equal(parts.length, 1, 'the spreadsheet and the invoice are the same part');
    assert.deepEqual([parts[0].previous.price, parts[0].last.price], [12.1, 13]);
  });
  test('formulas, scripts and huge cells are only ever text', () => {
    const rows = T.sheetRows([['Part No', 'Description', 'Qty', 'Price', 'Amount'], ['=HYPERLINK("http://x")', '<img onerror=alert(1)>'.repeat(200), '1', '2.00', '2.00']]);
    const t = T.readTable(rows);
    assert.ok(t.lines[0].description.length <= 300);
  });
});

describe('solving a line', () => {
  test('finds the quantity and the price unit that explain the amount', () => {
    assert.deepEqual(T.solveLine({ ordered: 5, shipped: 2, price: 3.1, amount: 6.2 }).qty, 2);
    assert.equal(T.solveLine({ qty: 40, price: 187.5, amount: 75 }).per, 100);
    assert.equal(T.solveLine({ qty: 75, price: 3180, amount: 238.5 }).per, 1000);
    assert.equal(T.solveLine({ qty: 10, price: 9.8, discount: 15, amount: 83.3 }).discountPct, 15);
    assert.equal(T.solveLine({ qty: 100, price: 68.4, per: 100, amount: 68.4 }).checked, true);
  });
  test('says so when nothing explains it', () => {
    assert.deepEqual(T.solveLine({ qty: 4, price: 12.45, amount: 59.8 }).flags, ['math']);
    assert.deepEqual(T.solveLine({ qty: 4, amount: 59.8 }).flags, ['price']);
    assert.deepEqual(T.solveLine({ qty: 4, price: 2 }).flags, ['amount']);
    assert.equal(T.solveLine({ qty: 4 }), null);
  });
  test('reads numbers the ways invoices print them', () => {
    const n = (s) => T.readNumber(s)?.n ?? null;
    assert.deepEqual(['1,189.00', '$62.50/C', '(4.10)', '12.5-', '2 EA', '-3', '$ 4.00 CR', '.45'].map(n), [1189, 62.5, -4.1, -12.5, 2, -3, -4, 0.45]);
    assert.deepEqual(['14/2', 'QO120', '', 'N/A', '1/2"'].map(n), [null, null, null, null, null]);
    assert.equal(T.readNumber('62.50/C').unit, 'C');
  });
});

test('the price axis is round numbers that hold every price', async () => {
  const { priceAxis } = await import('../js/lib/parts-item-ui.js');
  assert.deepEqual(priceAxis(10.64, 15.46), { min: 10, max: 16, ticks: 3, decimals: 0 });
  for (const [lo, hi] of [[0.38, 0.44], [0.66, 0.6840], [12.4, 12.41], [950, 1300], [0, 0.0002]]) {
    const a = priceAxis(lo, hi);
    assert.ok(a.min <= lo && a.max >= hi && a.ticks >= 2 && a.ticks <= 6, JSON.stringify([lo, hi, a]));
  }
});

test('a line split over two jobs is one purchase', () => {
  const bill = (id, date, lines) => ({ id, status: 'open', vendorId: 'v1', date, number: id, lines });
  const l = (qty, jobId) => ({ partNo: 'QO120', description: 'BREAKER', qty, uom: 'EA', price: 13.1, per: 1, amountCents: Math.round(qty * 1310), jobId });
  const [p] = P.buildParts({ bills: [bill('B1', '2026-11-18', [l(8, 'a'), l(4, 'b')]), bill('B2', '2026-12-10', [l(10, 'a')])], vendors: [{ id: 'v1', companyName: 'Westburne' }], items: [], history: [], today: '2026-12-20' });
  assert.equal(p.purchases.length, 3);
  assert.deepEqual([p.count, p.yearCount, p.suppliers[0].count, p.qty], [2, 2, 2, 22]);
});

describe('years of invoices', () => {
  const today = '2026-12-25';
  test('all jobs in one pass gives each job the totals its own page shows', () => {
    const bills = Array.from({ length: 60 }, (_, i) => bill(`b${i}`, `2026-0${1 + (i % 9)}-10`, vendors[i % 4].id, [
      line(`P${i % 7}`, 2, 1001 + i, { jobId: ['j1', 'j2', null][i % 3] }), line('FRT', 1, 333, { costType: 'other' }), line(`P${i % 5}`, 1, 777),
    ], { jobId: [null, 'j2', 'j3'][i % 3], status: i % 11 ? 'open' : 'void', taxes: [{ id: 'GST', cents: 107 + i }] }));
    const history = [{ id: 'h', rows: [{ partNo: 'P1', qty: 1, amountCents: 500, jobId: 'j9' }, { partNo: 'P1', qty: 1, amountCents: 900, jobId: null }] }];
    const all = P.jobsWithParts({ bills, history });
    assert.deepEqual(all.map((x) => x.jobId).sort(), ['j1', 'j2', 'j3', 'j9', null].sort());
    for (const { jobId, ...t } of all) assert.deepEqual(t, P.jobTotals(jobId, { bills, history }));
    assert.equal(P.jobTotals('nobody', { bills }).totalCents, 0);
    const parts = P.collectPurchases({ bills, history, vendors });
    assert.deepEqual(P.collectPurchases({ bills, history, vendors, jobId: 'j2' }), parts.filter((x) => x.jobId === 'j2'));
    assert.deepEqual(P.collectPurchases({ bills, history, vendors, jobId: null }), parts.filter((x) => x.jobId === null), 'null is stock, not everything');
  });

  test('prices are worked out once and again only when a bill, item, supplier or import changes', async () => {
    const { store } = await import('../js/store.js');
    const { partsOf, sources } = await import('../js/lib/parts-ui.js');
    await store.open({ kind: 'demo' });
    const ctx = { store, ui: { today: () => today } };
    const v = store.add('vendors', { name: 'EECOL Winnipeg' });
    const b = store.add('bills', bill('n1', '2026-11-02', v.id, [line('QO120', 2, 2400)], { receipt: 'data:big' }));
    const first = partsOf(ctx);
    assert.equal(first[0].last.price, 12);
    assert.equal('receipt' in sources(store).bills[0], false);
    store.add('clients', { name: 'Someone' });
    assert.equal(partsOf(ctx), first, 'a client has nothing to do with prices');
    store.update('bills', b.id, { lines: [line('QO120', 2, 2600)] });
    assert.equal(partsOf(ctx)[0].last.price, 13);
    store.applyRemote('bills', b.id, { ...store.get('bills', b.id), lines: [line('QO120', 2, 3000)] }, 5);
    assert.equal(partsOf(ctx)[0].last.price, 15, 'a change from another device counts');
    store.add('items', { name: 'Never bought', sku: 'NB1' });
    assert.equal(partsOf(ctx).length, 1);
    assert.equal(partsOf(ctx, { all: true }).length, 2);
    assert.throws(() => partsOf(ctx).push(1), TypeError, 'shared by every screen, so nobody can change it');
    await store.close();
    assert.equal(partsOf(ctx).length, 0, 'nothing stays behind after signing out');
  });
});

test('money is in Canadian dollars until a company picks another; a US invoice says its US amount', async () => {
  const ui = await import('../js/ui.js'), { usTotal } = await import('../js/lib/parts-ui.js');
  assert.equal(ui.fmtMoney(159716), '$1,597.16');
  assert.equal(ui.setCurrency(undefined), false, 'nothing saved: still Canadian');
  assert.equal(ui.fmtMoney(159716), '$1,597.16');
  assert.equal(ui.setCurrency('USD'), true); assert.equal(ui.fmtMoney(159716), 'US$1,597.16');
  assert.equal(ui.setCurrency(null), true); assert.equal(ui.fmtMoney(159716), '$1,597.16');
  assert.equal(usTotal({ source: { currency: 'USD', rate: 1.3184, originalCents: 293668 } }), 'US $2,936.68');
  assert.equal(usTotal({ source: { kind: 'upload' } }), null); assert.equal(usTotal(null), null);
});

test('a number made up for one order is not the part: its own number under it is', () => {
  const ix = P.partIndex({ vendors: [{ id: 'v', name: 'Anixter' }] });
  const key = (partNo, mfrNo) => ix.resolve({ partNo, mfrNo, description: 'THHN 10 GY' }, 'v').key;
  assert.equal(key('IO-700A0BC1-01', '51020304'), key('IO-711B0XY2-07', '51020304'));
  assert.notEqual(key('IO-700A0BC1-01', '51020304'), key('IO-700A0BC1-02', '51020305'));
  assert.equal(P.productNo({ partNo: 'QRS-AB2', mfrNo: 'AB2' }), 'QRS-AB2');
  assert.equal(P.productNo({ partNo: 'IO-700A0BC1-01' }), 'IO-700A0BC1-01');
});
