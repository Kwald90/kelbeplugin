// Shelf stock (services/shelf.js, docs/modules/shelf.md): an invoice filed onto the shelf fills it, and
// moving a line to a job, voiding or deleting the invoice empties it again; taking and bringing back put
// the cost on the job and never show the crew a price; counting; boxes; the shopping list; purchase orders
// are not counted twice; and the toolbox's rules. Every route file the server has is really switched on.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, call, ownerTenant, testConfig } from './support/app.js';
import { buildApp } from '../src/app.js';
import { jobTotals } from '../../electrical-app/js/lib/parts.js';

let t, app, A, B, office, foreman, sam;
const mut = (o) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, op: 'upsert', ...o });
const push = (token, mutations) => call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations: mutations.map(mut) } });
const ok = async (token, mutations) => { const r = await push(token, mutations); for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x)); };
const get = async (token, url) => { const r = await call(app, { url: `/api/v1/${url}`, token }); assert.equal(r.status, 200, `${url} ${JSON.stringify(r.body)}`); return r.body; };
const all = async (token, coll) => (await get(token, `${coll}?limit=200`)).data;
const post = (token, url, body) => call(app, { method: 'POST', url: `/api/v1/shelf/${url}`, token, body });
const patch = (token, coll, id, body) => call(app, { method: 'PATCH', url: `/api/v1/${coll}/${id}`, token, body });
const item = (id) => get(A.token, `items/${id}`);
const by = async (name) => (await all(A.token, 'items')).find((i) => i.name === name);

const L = (description, partNo, qty, uom, amountCents, o = {}) => ({ description: `${partNo} · ${description}`, partNo, qty, uom, amountCents, unitCents: Math.round(amountCents / qty), itemId: null, jobId: null, costType: 'material', billable: false, ...o });
const bill = (id, lines, o = {}) => ({ collection: 'bills', id, data: { kind: 'bill', vendorId: 'v1', number: `INV-${id}`, date: '2026-12-01', dueDate: '2026-12-31', status: 'open', jobId: null, lines, taxes: [], taxProvince: 'MB', totalCents: lines.reduce((s, l) => s + l.amountCents, 0), ...o } });

before(async () => {
  if (skip) return;
  t = await createTestDatabase('shelf');
  app = await buildApp({ config: testConfig(), db: t.db, oidcProviders: {}, logStream: new Writable({ write(c, e, cb) { cb(); } }) });
  await app.ready();
  A = await ownerTenant(t, app, 'Shelf Electric');
  B = await ownerTenant(t, app, 'Other Electric');
  for (const [id, name, role] of [['emp-off', 'Olive Office', 'office'], ['emp-fran', 'Fran Foreman', 'foreman'], ['emp-sam', 'Sam Sparks', 'electrician']]) {
    assert.equal((await call(app, { method: 'POST', url: '/api/v1/employees', token: A.token, body: { id, name, role } })).status, 201);
  }
  office = await addMember(t, app, A.tenantId, { role: 'office', employeeId: 'emp-off' });
  foreman = await addMember(t, app, A.tenantId, { role: 'foreman', employeeId: 'emp-fran' });
  sam = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-sam' });
  await ok(A.token, [
    { collection: 'settings', id: 'settings', data: { company: { name: 'Shelf Electric', province: 'MB' }, markupPct: 50 } },
    { collection: 'jobs', id: 'repair', data: { number: 'J-1', title: 'Repair 2027', status: 'in-progress' } },
    { collection: 'vendors', id: 'v1', data: { name: 'Corner Supply', active: true } },
  ]);
});
after(async () => { await app?.close(); await t?.close(); });

test('every route file is switched on', () => {
  const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  // Written and tested, never switched on: they email customers or nothing in the app calls them. Take one
  // off this list when it is.
  const waiting = ['receivables.js', 'reports.js', 'tickets.js'];
  const missing = readdirSync(new URL('../src/routes/v1/', import.meta.url)).filter((f) => f.endsWith('.js') && !src.includes(`./routes/v1/${f}'`));
  assert.deepEqual(missing, waiting);
});

describe('the shelf', { skip }, () => {
  test('ten PVC 90s bought for the shelf, two taken for a repair: the shelf goes down by what the repair goes up', async () => {
    await ok(office.token, [bill('b1', [L('PVC 90 1/2', 'PVC-9', 10, 'EA', 2505), L('Marrette small', 'MR-1', 2, 'BX', 3240), L('Freight', 'FRT', 1, 'EA', 900, { costType: 'other' }), L('Panel', 'PNL-1', 1, 'EA', 20000, { jobId: 'repair' })], { taxes: [{ id: 'GST', cents: 100 }] })]);
    assert.equal((await all(A.token, 'stockMoves')).length, 0, 'nothing goes on the shelf by itself');
    const r = await post(office.token, 'bills/b1', { all: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.added, r.body.onShelf], [2, 2], 'freight and the panel for the job stay off');
    const pvc = await by('PVC 90 1/2');
    const shop = (await all(A.token, 'locations'))[0];
    assert.equal(shop.name, 'Shop');
    assert.deepEqual([pvc.stock[shop.id], pvc.avgCostCents, pvc.avgCostExact, pvc.costCents, pvc.priceCents], [10, 251, 250.5, 251, 377]);

    const taken = await post(sam.token, 'take', { items: [{ itemId: pvc.id, qty: 2 }], jobId: 'repair' });
    assert.equal(taken.status, 201, JSON.stringify(taken.body));
    assert.deepEqual([taken.body.moves[0].left, taken.body.moves[0].short], [8, false]);
    assert.ok(!JSON.stringify(taken.body).includes('Cents'));
    const src = { bills: await all(A.token, 'bills'), items: await all(A.token, 'items'), stockMoves: await all(A.token, 'stockMoves') };
    assert.deepEqual([jobTotals('repair', src).shelfCents, jobTotals(null, src).shelfCents], [501, -501]);
    const move = src.stockMoves.find((m) => m.jobId === 'repair');
    assert.deepEqual([move.unitCostExact, move.by, move.fromLocationId], [250.5, sam.label || move.by, shop.id]);
    const seen = (await all(sam.token, 'stockMoves')).find((m) => m.id === move.id);
    assert.ok(!('unitCostCents' in seen) && !('unitCostExact' in seen), 'the crew never sees a cost');
    const seenItem = (await all(sam.token, 'items')).find((i) => i.id === pvc.id);
    assert.ok(!('avgCostExact' in seenItem) && !('avgCostCents' in seenItem));

    // One comes back; more than is out can't.
    assert.equal((await post(sam.token, `back/${move.id}`, { qty: 3 })).status, 422);
    const back = await post(sam.token, `back/${move.id}`, { qty: 1 });
    assert.deepEqual([back.status, back.body.out], [201, 1], JSON.stringify(back.body));
    assert.equal((await item(pvc.id)).stock[shop.id], 9);
    assert.equal(jobTotals('repair', { ...src, stockMoves: await all(A.token, 'stockMoves') }).shelfCents, 250);
    assert.equal((await post(sam.token, `back/${move.id}`, {})).body.out, 0);
    assert.equal((await post(sam.token, `back/${move.id}`, {})).status, 409);
  });

  test('100 in a box: counted one by one from then on, to a part of a cent', async () => {
    const r = await post(office.token, 'bills/b1', { lines: [{ index: 1, pack: { qty: 1000, unit: 'each' } }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = await by('Marrette small');
    const shop = (await all(A.token, 'locations'))[0].id;
    assert.deepEqual([m.stock[shop], m.unit, m.packs, m.avgCostExact, m.costCents], [2000, 'each', { BOX: 1000 }, 1.62, 2]);
    // The next invoice counts by itself.
    await ok(office.token, [bill('b2', [L('Marrette small', 'MR-1', 1, 'BX', 1620)])]);
    assert.equal((await post(office.token, 'bills/b2', { all: true })).body.added, 0);
    assert.equal((await by('Marrette small')).stock[shop], 3000);
  });

  test('the shelf follows the invoice: a line to a job, a new quantity, void, back again, deleted', async () => {
    const shop = (await all(A.token, 'locations'))[0].id;
    await ok(office.token, [bill('b3', [L('Lock nut 1/2', 'LN-5', 50, 'EA', 1000), L('Strap 1/2', 'ST-5', 20, 'EA', 600)])]);
    await post(office.token, 'bills/b3', { all: true });
    const nut = (await by('Lock nut 1/2')).id, strap = (await by('Strap 1/2')).id;
    const at = async () => [(await item(nut)).stock[shop] ?? 0, (await item(strap)).stock[shop] ?? 0];
    const lines = async () => (await get(A.token, 'bills/b3')).lines;
    assert.deepEqual(await at(), [50, 20]);
    let ls = await lines();
    assert.equal((await patch(office.token, 'bills', 'b3', { lines: [ls[0], { ...ls[1], jobId: 'repair' }] })).status, 200);
    assert.deepEqual(await at(), [50, 0], 'on a job now: off the shelf');
    assert.deepEqual((await item(strap)).stock, {}, 'and not shown as run out: it was never shelf stock');
    ls = await lines();
    assert.equal((await patch(office.token, 'bills', 'b3', { lines: [{ ...ls[0], shelf: { ...ls[0].shelf, qty: 40 } }, { ...ls[1], jobId: null }] })).status, 200);
    assert.deepEqual(await at(), [40, 20], 'and back on it');
    const before = (await all(A.token, 'stockMoves')).length;
    assert.equal((await patch(office.token, 'bills', 'b3', { notes: 'nothing to do with stock' })).status, 200);
    assert.equal((await all(A.token, 'stockMoves')).length, before, 'no move when nothing changed');
    await patch(office.token, 'bills', 'b3', { status: 'void' });
    assert.deepEqual(await at(), [0, 0]);
    await patch(office.token, 'bills', 'b3', { status: 'open' });
    assert.deepEqual(await at(), [40, 20]);
    assert.equal((await item(nut)).avgCostExact, 25);
    // Deleted from a phone (sync), taken off the shelf by the server.
    const v = (await get(A.token, 'bills/b3')).version;
    await ok(office.token, [{ collection: 'bills', id: 'b3', op: 'delete', baseVersion: v, data: null }]);
    assert.deepEqual(await at(), [0, 0]);
    const off = await post(office.token, 'bills/b2', { lines: [{ index: 0, on: false }] });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal((await by('Marrette small')).stock[shop], 2000);
    // Used up is different: it keeps its place at zero, and is on the shopping list.
    await ok(office.token, [bill('b3u', [L('Used up bushing', 'UB-1', 2, 'EA', 400)])]);
    await post(office.token, 'bills/b3u', { all: true });
    const ub = (await by('Used up bushing')).id;
    assert.equal((await post(office.token, 'take', { items: [{ itemId: ub, qty: 2 }], jobId: 'repair' })).status, 201);
    await patch(office.token, 'bills', 'b3u', { notes: 'x' });
    assert.equal((await item(ub)).stock[shop], 0);
  });

  test('more than is there has to be said twice; the shop’s own use; another place', async () => {
    const shop = (await all(A.token, 'locations'))[0].id;
    const id = (await by('PVC 90 1/2')).id;
    const r = await post(sam.token, 'take', { items: [{ itemId: id, qty: 6 }, { itemId: id, qty: 6 }], shop: true });
    assert.deepEqual([r.status, r.body.error?.code ?? r.body.code, (r.body.error?.details ?? r.body.details)?.short?.[0].have], [409, 'not_enough', 10], JSON.stringify(r.body));
    assert.equal((await item(id)).stock[shop], 10, 'nothing moved');
    assert.equal((await post(sam.token, 'take', { items: [{ itemId: id, qty: 1 }] })).status, 422, 'taken for what?');
    const own = await post(sam.token, 'take', { items: [{ itemId: id, qty: 12 }], shop: true, force: true });
    assert.deepEqual([own.status, own.body.moves[0].left, own.body.moves[0].short], [201, -2, true]);
    assert.equal((await get(A.token, `stockMoves/${own.body.moves[0].id}`)).ownUseReason, 'shop');
    // Counting puts it right, and says where it sits.
    assert.equal((await post(sam.token, 'count', { items: [{ itemId: id, qty: 5 }] })).status, 403, 'the crew does not count');
    const c = await post(foreman.token, 'count', { items: [{ itemId: id, qty: 5, spot: { aisle: '2', row: '2', bin: 'A' } }] });
    assert.deepEqual(c.body.items[0], { itemId: id, name: 'PVC 90 1/2', was: -2, now: 5 });
    assert.deepEqual((await item(id)).spots[shop], { aisle: '2', row: '2', bin: 'A' });
    await ok(office.token, [{ collection: 'locations', id: 'van', data: { name: 'Van', kind: 'van' } }]);
    assert.equal((await post(sam.token, 'take', { items: [{ itemId: id, qty: 2 }], toLocationId: 'van' })).status, 201);
    assert.deepEqual((await item(id)).stock, { [shop]: 3, van: 2 });
    // Nobody said where from: the shop hasn't enough, the van has none more, so the fullest place.
    assert.equal((await post(sam.token, 'take', { items: [{ itemId: id, qty: 3 }], jobId: 'repair' })).body.moves[0].left, 0);
  });

  test('the shopping list clears itself when the invoice comes in; the crew writes on it but doesn’t order', async () => {
    const id = (await by('PVC 90 1/2')).id;
    await ok(sam.token, [{ collection: 'shopList', id: 's1', data: { itemId: id, name: 'PVC 90 1/2', qty: 20, status: 'need', by: 'emp-sam', byName: 'Sam' } }, { collection: 'shopList', id: 's2', data: { name: 'Coffee', qty: 1, status: 'need' } }]);
    assert.notEqual((await push(sam.token, [{ collection: 'shopList', id: 's3', data: { name: 'x', status: 'ordered', orderedAt: '2026-12-02T00:00:00Z' } }])).body.results[0].status, 'ok');
    assert.equal((await patch(foreman.token, 'shopList', 's1', { status: 'ordered', orderedAt: '2026-12-02T00:00:00Z' })).status, 200);
    assert.equal((await patch(sam.token, 'shopList', 's1', { qty: 2 })).status, 403, 'ordered already');
    await ok(office.token, [bill('b4', [L('PVC 90 1/2', 'PVC-9', 20, 'EA', 6000)])]);
    await post(office.token, 'bills/b4', { all: true });
    assert.deepEqual([(await get(A.token, 'shopList/s1')).status, (await get(A.token, 'shopList/s1')).doneBy, (await get(A.token, 'shopList/s2')).status], ['done', 'b4', 'need']);
  });

  test('a purchase order and its invoice never fill the shelf twice', async () => {
    const shop = (await all(A.token, 'locations')).find((l) => l.kind === 'shop').id, id = (await by('PVC 90 1/2')).id;
    await ok(office.token, [{ collection: 'purchaseOrders', id: 'po1', data: { number: 'PO-1', vendorId: 'v1', status: 'sent', date: '2026-12-01', lines: [{ itemId: id, description: 'PVC', qty: 5, unit: 'ea', unitCents: 300 }, { itemId: id, description: 'PVC', qty: 5, unit: 'ea', unitCents: 300 }] } }]);
    const was = (await item(id)).stock[shop];
    assert.equal((await call(app, { method: 'POST', url: '/api/v1/receiving/po1', token: sam.token, body: { lines: [{ index: 0, qty: 5 }], toLocationId: shop } })).status, 201);
    await ok(office.token, [bill('b5', [0, 1].map((index) => L('PVC 90 1/2', 'PVC-9', 5, 'EA', 1500, { itemId: id, poLine: { purchaseOrderId: 'po1', index } })))]);
    assert.equal((await post(office.token, 'bills/b5', { all: true })).status, 200);
    assert.equal((await item(id)).stock[shop], was + 10, 'the received line once, the other from its invoice');
    const again = await call(app, { method: 'POST', url: '/api/v1/receiving/po1', token: sam.token, body: { lines: [{ index: 1, qty: 5 }], toLocationId: shop } });
    assert.deepEqual([again.status, again.body.error?.code ?? again.body.code], [409, 'on_shelf_already'], JSON.stringify(again.body));
  });

  test('switched off, invoices still work; another company sees nothing', async () => {
    await ok(A.token, [{ collection: 'settings', id: 'settings', data: { company: { name: 'Shelf Electric', province: 'MB' }, markupPct: 50, modules: { shelf: false, inventory: false, parts: true } }, baseVersion: (await get(A.token, 'settings/settings')).version }]);
    const r = await post(office.token, 'bills/b4', { all: true });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((await patch(office.token, 'bills', 'b4', { status: 'void' })).status, 200);
    await ok(A.token, [{ collection: 'settings', id: 'settings', data: { company: { name: 'Shelf Electric', province: 'MB' }, markupPct: 50 }, baseVersion: (await get(A.token, 'settings/settings')).version }]);
    const id = (await by('PVC 90 1/2')).id;
    assert.equal((await post(B.token, 'take', { items: [{ itemId: id, qty: 1 }], shop: true })).status, 422);
    assert.equal((await post(B.token, 'bills/b1', { all: true })).status, 404);
    assert.equal((await call(app, { method: 'POST', url: '/api/v1/shelf/take', body: { items: [{ itemId: id, qty: 1 }], shop: true } })).status, 401);
    assert.equal((await post(sam.token, 'bills/b1', { all: true })).status, 403, 'invoices are for the office');
  });
});

describe('the toolbox', { skip }, () => {
  test('the office adds tools, the crew signs them out, nobody rewrites the history', async () => {
    await ok(office.token, [{ collection: 'tools', id: 't1', data: { name: 'Hammer drill', serial: 'K42AD2210', priceCents: 19900, status: 'in' } }]);
    assert.ok(!('priceCents' in await get(sam.token, 'tools/t1')), 'the crew never sees what it cost');
    assert.equal((await patch(sam.token, 'tools', 't1', { status: 'out', jobId: 'repair', holderId: 'emp-sam', outAt: '2026-12-10T10:00:00Z' })).status, 200);
    assert.equal((await get(A.token, 'tools/t1')).priceCents, 19900, 'and can’t lose it either');
    for (const bad of [{ serial: 'X' }, { name: 'Mine' }, { status: 'sold' }]) assert.equal((await patch(sam.token, 'tools', 't1', bad)).status, 403, JSON.stringify(bad));
    assert.notEqual((await push(sam.token, [{ collection: 'tools', id: 't2', data: { name: 'New' } }])).body.results[0].status, 'ok');
    assert.equal((await call(app, { method: 'DELETE', url: '/api/v1/tools/t1', token: sam.token })).status, 403);
    await ok(sam.token, [{ collection: 'toolMoves', id: 'tm1', data: { toolId: 't1', kind: 'out', at: '2026-12-10T10:00:00Z', jobId: 'repair', byName: 'Sam' } }]);
    assert.equal((await patch(office.token, 'toolMoves', 'tm1', { byName: 'Someone else' })).status, 403);
    assert.equal((await call(app, { method: 'DELETE', url: '/api/v1/toolMoves/tm1', token: A.token })).status, 403);
    assert.equal((await call(app, { url: '/api/v1/tools/t1', token: B.token })).status, 404);
  });
});
