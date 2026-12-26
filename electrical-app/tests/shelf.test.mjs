// Shelf stock without a browser or a server (js/lib/shelf.js, stock-counts.js, parts.js): spots, how much a
// bought line is, keeping the shelf in line with a bill, the shopping list, labels, and what jobs took.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/lib/shelf.js';
import { averageWithout, avgCostAsOf, exactCost, itemUnitCents, movingAverage, movingAverageExact, valuationByLocation } from '../js/lib/stock-counts.js';
import { jobsWithParts, jobTotals, splitLine } from '../js/lib/parts.js';
import { moveUnitCents } from '../js/lib/rst.js';

const line = (o) => ({ description: 'PVC 90 1/2', qty: 10, uom: 'EA', amountCents: 2500, costType: 'material', itemId: 'pvc', ...o });
const bill = (lines, o = {}) => ({ id: 'b1', status: 'open', date: '2026-12-01', number: 'X-1', lines, ...o });

describe('spots', () => {
  test('aisle, row and bin in words and in walking order', () => {
    assert.equal(S.spotLabel({ aisle: '2', row: '2', bin: 'A' }), 'Aisle 2 · Row 2 · A');
    assert.equal(S.spotLabel({ bin: 'A7' }), 'Bin A7');
    assert.equal(S.spotLabel({ aisle: ' ' }), '');
    assert.equal(S.cleanSpot({ aisle: '', row: null }), null);
    assert.equal(S.spotShort({ aisle: 2, row: 2, bin: 'A' }), '2-2-A');
    const list = [{ aisle: '10', row: '1' }, null, { aisle: '2', row: '2', bin: 'B' }, { aisle: '2', row: '2', bin: 'A' }, { aisle: '2', row: '1', bin: 'Z' }];
    assert.deepEqual(list.sort(S.compareSpots).map(S.spotShort), ['2-1-Z', '2-2-A', '2-2-B', '10-1', '']);
  });
});

describe('how much one bought line is', () => {
  test('same unit, feet and metres, and a box somebody counted', () => {
    assert.deepEqual(S.lineStock(line(), { unit: 'ea' }), { qty: 10, sure: true, unit: 'EA' });
    assert.equal(S.lineStock(line({ qty: 100, uom: 'M' }), { unit: 'ft' }).qty, 328.084);
    assert.deepEqual(S.lineStock(line({ qty: 2, uom: 'BX' }), { unit: 'each' }), { qty: 2, sure: false, unit: 'EA' });
    assert.deepEqual(S.lineStock(line({ qty: 2, uom: 'BX' }), { unit: 'each', packs: { BOX: 100 } }), { qty: 200, sure: true, unit: 'EA' });
    assert.equal(S.lineStock(line({ qty: 2, uom: null }), { unit: 'each', packs: { '*': 100 } }).qty, 200, 'a line that prints no unit');
    assert.equal(S.lineStock(line({ qty: 2, uom: 'EA' }), { unit: 'each', packs: { EA: 50 } }).qty, 100, '"EA" that is really a box');
    assert.equal(S.perItemUnit(42, 'BOX', { unit: 'each', packs: { BOX: 100 } }), 0.42);
    assert.equal(S.lineStock({ qty: 0, amountCents: 5 }, {}), null);
  });
  test('a new item keeps the maker’s number, the unit and the price', () => {
    const it = S.newItemFromLine({ description: 'BRK-1 · Breaker 20A', partNo: 'BRK-1', qty: 2, uom: 'EA', amountCents: 2620, upc: '785901234567' }, { vendorId: 'v', vendor: { id: 'v', name: 'Corner Supply' }, markupPct: 30, today: '2026-12-01' });
    assert.deepEqual([it.name, it.sku, it.unit, it.costCents, it.priceCents, it.barcode], ['Breaker 20A', 'BRK-1', 'each', 1310, 1703, '785901234567']);
    assert.deepEqual(it.supplierParts, [{ supplier: 'v', vendorId: 'v', partNo: 'BRK-1', uom: 'EA' }]);
  });
});

describe('a bill and its shelf', () => {
  const on = (qty = 10, o = {}) => line({ shelf: { qty, locationId: 'shop' }, ...o });
  test('only bought material without a job counts', () => {
    assert.equal(S.billShelf(bill([on(), on(5, { jobId: 'j' }), on(5, { costType: 'other' }), on(5, { amountCents: -500 }), line()])).length, 1);
    assert.deepEqual(S.billShelf(bill([on()], { jobId: 'j' })), []);
    assert.deepEqual(S.billShelf(bill([on()], { status: 'void' })), []);
    assert.deepEqual(S.billShelf(bill([on()], { status: 'draft' })), []);
    assert.deepEqual(S.billShelf(bill([on()]), { inStock: () => true }), [], 'a purchase order already received it');
    assert.deepEqual(S.billShelf(bill([on()]))[0], { itemId: 'pvc', locationId: 'shop', unitCents: 250, qty: 10 });
  });
  test('the difference, never a second receipt', () => {
    const moves = [{ billId: 'b1', use: 'receive', itemId: 'pvc', toLocationId: 'shop', qty: 10, unitCostCents: 250, unitCostExact: 250 }];
    const have = () => S.shelvedSoFar(moves, 'b1');
    assert.deepEqual(S.shelfChanges(S.billShelf(bill([on()])), have()), []);
    const less = S.shelfChanges(S.billShelf(bill([on(8, { amountCents: 2000 })])), have());
    assert.deepEqual(less.map((c) => c.qty), [-2]);
    moves.push({ billId: 'b1', use: 'receive', itemId: 'pvc', fromLocationId: 'shop', qty: 2, unitCostCents: 250, unitCostExact: 250 });
    assert.equal(have()[0].qty, 8);
    const dearer = S.shelfChanges(S.billShelf(bill([on(8, { amountCents: 2400 })])), have());
    assert.deepEqual(dearer.map((c) => [c.qty, c.unitCents]), [[-8, 250], [8, 300]], 'out at the old price first, then in at the new one');
    assert.deepEqual(S.shelfChanges([], have()).map((c) => c.qty), [-8], 'voided: all of it comes off');
  });
  test('merged items go to the one that was kept', () => {
    const byId = new Map([['pvc', { id: 'pvc', mergedInto: 'keep' }], ['keep', { id: 'keep' }]]);
    assert.equal(S.billShelf(bill([on()]), { byId })[0].itemId, 'keep');
  });
  test('a split line keeps its share on the shelf and the job’s part leaves it', () => {
    const [job, stock] = splitLine(on(), [{ qty: 4, jobId: 'j' }, { qty: 6, jobId: null }]);
    assert.equal(job.shelf, null);
    assert.equal(stock.shelf.qty, 6);
    assert.equal(splitLine(line(), [{ qty: 10, jobId: null }])[0].shelf, undefined);
  });
});

describe('what things cost', () => {
  test('parts of a cent are kept, and only believed while they agree', () => {
    assert.equal(exactCost(1.62, 2), 1.62);
    assert.equal(exactCost(1.62, 5), 5, 'somebody else set the whole cents since');
    assert.equal(exactCost(1.62, null), null);
    assert.equal(itemUnitCents({ avgCostExact: 1.62, avgCostCents: 2, costCents: 9 }), 1.62);
    assert.equal(moveUnitCents({ unitCostExact: 1.62, unitCostCents: 2 }, {}), 1.62);
    assert.equal(moveUnitCents({}, { costCents: 7 }), 7);
  });
  test('the average moves, and moves back when a receipt was wrong', () => {
    assert.equal(movingAverage(4, 1200, 4, 1500), 1350);
    assert.equal(movingAverageExact(100, 1.62, 50, 2.1), 1.78);
    assert.equal(averageWithout(150, 1.78, 50, 2.1), 1.62);
    assert.equal(averageWithout(10, 250, 10, 250), 250, 'nothing left: the last price stays');
    assert.equal(averageWithout(0, null, 1, 5), null);
  });
  test('valuation of cheap parts by the thousand, corrections included', () => {
    const item = { id: 'm', name: 'Marrette', costCents: 2, avgCostCents: 2, avgCostExact: 1.62, stock: { shop: 1000 } };
    const moves = [
      { id: '1', itemId: 'm', use: 'receive', toLocationId: 'shop', qty: 1200, unitCostCents: 2, unitCostExact: 1.62, date: '2026-12-01', createdAt: '2026-12-01T10:00:00Z' },
      { id: '2', itemId: 'm', use: 'receive', fromLocationId: 'shop', qty: 200, unitCostCents: 2, unitCostExact: 1.62, date: '2026-12-01', createdAt: '2026-12-01T11:00:00Z' }];
    assert.equal(avgCostAsOf(item, moves), 2);
    assert.equal(valuationByLocation({ items: [item], stockMoves: moves, locations: [{ id: 'shop', name: 'Shop' }] })[0].valueCents, 1620, 'not $20.00');
  });
});

describe('the shelf', () => {
  const items = [
    { id: 'nut', name: 'Lock nut 1/2', unit: 'each', costCents: 21, stock: { shop: 0 }, reorderPoint: 5, maxStock: 50, spots: { shop: { aisle: '2', row: '2', bin: 'A' } }, preferredVendorId: 'v1' },
    { id: 'pvc', name: 'PVC 90', unit: 'each', avgCostCents: 250, stock: { shop: 8, van: 2 }, supplierParts: [{ supplier: 'v1', vendorId: 'v1', partNo: 'PVC-9' }] },
    { id: 'book', name: 'Only in the price book', stock: {} },
    { id: 'old', name: 'Merged away', stock: {}, mergedInto: 'pvc', reorderPoint: 3 },
    { id: 'neg', name: 'Taken before it was counted', costCents: 100, stock: { shop: -3 } },
  ];
  test('rows, worth and search', () => {
    const rows = S.shelfRows({ items });
    assert.deepEqual(rows.map((r) => r.item.id), ['nut', 'pvc', 'neg']);
    assert.equal(S.shelfWorth(rows), 2500, 'below nothing is worth nothing, not less');
    assert.deepEqual(rows.map((r) => [r.short, r.out]), [[true, true], [false, false], [false, true]]);
    assert.equal(S.shelfRows({ items, locationId: 'van' }).length, 1);
    assert.ok(S.shelfMatches(rows[0], 'aisle 2 lock') && S.shelfMatches(rows[0], '2-2-a') && S.shelfMatches(rows[1], 'pvc-9') && !S.shelfMatches(rows[1], 'nut'));
    assert.equal(S.mainPlace([{ id: 'v', kind: 'van', name: 'A' }, { id: 's', kind: 'shop', name: 'Z' }]).id, 's');
    assert.equal(S.mainPlace([]), null);
  });
  test('the shopping list: what ran low by itself, what somebody wrote down once', () => {
    const rows = S.shoppingRows({ items, shopList: [{ id: 's1', name: 'Tape', qty: 2, status: 'need', byName: 'Sam' }, { id: 's2', itemId: 'old', qty: 10, status: 'ordered' }, { id: 's3', name: 'Gone', status: 'done' }] });
    assert.deepEqual(rows.map((r) => [r.name, r.qty, r.status, r.auto]), [['Lock nut 1/2', 50, 'need', true], ['Tape', 2, 'need', false], ['PVC 90', 10, 'ordered', false]]);
    assert.equal(S.shoppingRows({ items, shopList: [{ id: 's', itemId: 'nut', qty: 5, status: 'ordered' }] }).filter((r) => r.itemId === 'nut').length, 1, 'ordered already: not asked for twice');
    const groups = S.bySupplier(rows.filter((r) => r.status === 'need'), { names: new Map([['v1', 'Corner Supply']]), priceOf: (r) => (r.itemId === 'nut' ? { vendorId: 'v1', dollars: 0.214, unit: 'EA' } : null) });
    assert.deepEqual(groups.map((g) => [g.name, g.cents, g.unpriced]), [['Corner Supply', 1070, 0], ['', 0, 1]]);
    assert.equal(S.shoppingText(groups), 'Shopping list\n\nCorner Supply\n50  Lock nut 1/2\n\nAny supplier\n2  Tape');
  });
  test('labels and barcodes', () => {
    assert.deepEqual(S.readLabel(`https://app.example.com/${S.itemPath('a b')}`), { itemId: 'a b' });
    assert.deepEqual(S.readLabel('https://x/#/toolbox/tool/t1'), { toolId: 't1' });
    assert.equal(S.readLabel('785901234567'), null);
    const withCodes = [{ id: 'a', name: 'A', barcode: '0785901234567' }, { id: 'b', name: 'B', sku: 'QO120', barcodes: ['12345678'] }, ...items];
    assert.equal(S.itemByCode('785901234567', withCodes).id, 'a', '12 and 13 digits are the same product');
    assert.equal(S.itemByCode('12345678', withCodes).id, 'b');
    assert.equal(S.itemByCode('qo120', withCodes).id, 'b');
    assert.equal(S.itemByCode('PVC-9', withCodes).id, 'pvc');
    assert.equal(S.itemByCode('https://x/#/shelf/item/old', withCodes).id, 'pvc');
    assert.equal(S.itemByCode('nothing', withCodes), null);
  });
});

describe('what jobs took', () => {
  const items = [{ id: 'pvc', name: 'PVC 90', costCents: 250 }];
  const taken = { id: 'm1', itemId: 'pvc', fromLocationId: 'shop', jobId: 'repair', qty: 2, unitCostCents: 250, date: '2026-12-08' };
  const back = { id: 'm2', itemId: 'pvc', toLocationId: 'shop', jobId: 'repair', qty: 1, unitCostCents: 250, date: '2026-12-09', reversesId: 'm1' };
  const bills = [bill([line({ shelf: { qty: 10, locationId: 'shop' } })], { taxes: [{ id: 'GST', cents: 125 }] })];
  test('ten bought for the shelf, two taken for a repair: the shelf goes down by what the repair goes up', () => {
    const src = { bills, items, stockMoves: [taken] };
    assert.equal(jobTotals('repair', src).totalCents, 500);
    assert.deepEqual(jobsWithParts(src).map((j) => [j.jobId, j.materialCents, j.shelfCents, j.totalCents]), [[null, 2500, -500, 2125], ['repair', 0, 500, 500]]);
    assert.equal(jobTotals(null, src).totalCents, 2125, 'tax stays with the invoice');
  });
  test('brought back comes off again, and can’t come back twice', () => {
    assert.equal(jobTotals('repair', { bills, items, stockMoves: [taken, back] }).totalCents, 250);
    assert.equal(S.stillOut(taken, [taken, back]), 1);
    assert.equal(S.stillOut(back, []), 0);
    assert.deepEqual(S.shelfUses({ stockMoves: [taken, back], items }).map((u) => [u.qty, u.cents, u.back]), [[2, 500, false], [-1, -250, true]]);
  });
  test('stock that was there before the invoices never makes stock and shop negative; receipts and counts are not use', () => {
    assert.equal(jobTotals(null, { bills, items, stockMoves: [{ ...taken, qty: 40 }] }).shelfCents, -2500);
    assert.deepEqual(S.shelfUses({ stockMoves: [{ ...back, use: 'receive' }, { ...back, use: 'adjust' }, { ...taken, jobId: null }, { ...taken, toLocationId: 'van' }], items }), []);
  });
});
