// Shelf stock (docs/modules/shelf.md): taking things off the shelf for a job, bringing them back,
// counting, and keeping the shelf in line with the supplier bills that filled it.
//
//   afterBillWrite   every write to a bill ends here: what its lines put on the shelf (line.shelf) is
//                    compared with the receipts it has made, and the difference is moved. Nothing is
//                    ever edited: a correction is a receipt the other way, dated in an open period.
//   take / giveBack  several items at once, for a job, the shop's own use or another place
//   count            what is really there; the difference is an adjustment
//   shelveLines      put a bill's lines on the shelf or take them off, adding the items the price book lacks
//
// Quantities go out to anybody; costs are stamped here, as the system actor `receiving`, the only writer
// allowed to (auth/access.js restoreServerFields), so a crew member never sees or sets a price.
import { ApiError, notFound } from '../errors.js';
import { appendAudit } from './audit.js';
import { loadLocks } from './period-lock.js';
import { systemPrincipal } from '../integrations/state.js';
import { addDay, dayIn } from '../../../electrical-app/js/lib/closing.js';
import { receiptDestination } from '../../../electrical-app/js/lib/costing.js';
import { partIndex, unitCost, unitLabel } from '../../../electrical-app/js/lib/parts.js';
import { billOnShelf, billShelf, cleanSpot, isShort, isTaken, lineStock, mainPlace, newItemFromLine, onShelf, packKey, packOf, shelfable, shelfChanges, shelvedSoFar, stillOut, unitKey } from '../../../electrical-app/js/lib/shelf.js';
import { averageWithout, exactCost, movingAverageExact, onHandTotal } from '../../../electrical-app/js/lib/stock-counts.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r3 = (n) => Math.round(n * 1000) / 1000;
const LABEL = 'Shelf stock';
const bad = (code, message, details) => new ApiError(422, code, message, details);

const list = async (tx, table, where = 'true', params = []) => {
  const { rows } = await tx.query(`SELECT id, data FROM ${table} WHERE tenant_id = $1 AND deleted_at IS NULL AND ${where} ORDER BY created_at, id`, [tx.tenantId, ...params]);
  return rows.map((r) => ({ ...r.data, id: r.id }));
};
const one = async (tx, table, id, { lock = false } = {}) => {
  const { rows } = await tx.query(`SELECT id, data FROM ${table} WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [tx.tenantId, id]);
  return rows[0] ? { ...rows[0].data, id: rows[0].id } : null;
};
const writer = (tx, label = LABEL, request = {}) => ({ sys: systemPrincipal(tx.tenantId, 'receiving', LABEL), who: { actor: { type: 'system', id: 'receiving', label }, request } });
const today = async (tx) => { const l = await loadLocks(tx); return { locks: l, day: l.today || dayIn(new Date().toISOString(), l.zone) }; };

/** An item's average as exact cents and whole cents, from what it says now. */
const averageOf = (item) => exactCost(item.avgCostExact, item.avgCostCents) ?? (Number.isInteger(item.costCents) ? item.costCents : null);
const costFields = (exact) => (exact == null ? {} : { avgCostExact: exact, avgCostCents: Math.round(exact) });
const withStock = (item, locationId, delta) => ({ ...(item.stock || {}), [locationId]: r3(num(item.stock?.[locationId]) + delta) });

/** The module (or the plan) is off: the shelf is left as it was, and nothing about the bill is refused. */
const isOff = (e) => e instanceof ApiError && ['module_turned_off', 'feature_not_in_plan'].includes(e.code);

// ---- keeping up with the bills -----------------------------------------------------------------------

/** After a bill is written, voided or deleted (records.js afterWrite). `after` null: it is gone. */
export async function afterBillWrite(tx, records, { id, before, after, who }) {
  if (!billOnShelf(before) && !billOnShelf(after)) return;
  const moves = await list(tx, 'stock_moves', "data->>'billId' = $2", [id]);
  const items = new Map();
  const load = async (itemId) => { if (itemId && !items.has(itemId)) items.set(itemId, await one(tx, 'items', itemId, { lock: true })); return items.get(itemId) || null; };
  // Merged items: the stock goes to the item that was kept.
  const byId = new Map();
  for (const l of after?.lines || []) {
    for (let next = l?.itemId, i = 0; next && i < 10; i++) { const it = await load(next); if (!it) break; byId.set(it.id, it); next = it.mergedInto || null; }
  }
  const want = billShelf(after ? { ...after, id } : null, { byId, inStock: await receivedByOrder(tx, after) }).filter((w) => byId.has(w.itemId));
  const changes = shelfChanges(want, shelvedSoFar(moves, id));
  if (!changes.length) return;

  const { locks, day } = await today(tx);
  const from = locks.booksThrough ? addDay(locks.booksThrough, 1) : '';
  const bill = after || before;
  let date = /^\d{4}-\d{2}-\d{2}$/.test(bill?.date || '') ? bill.date : day;
  if (date > day) date = day;
  if (from && date < from) date = from;
  const ref = bill?.number ? `Invoice ${bill.number}` : 'Invoice';
  const by = writer(tx, who?.actor?.label ? `${LABEL}, ${who.actor.label}` : LABEL, who?.request);
  const touched = new Set(), came = new Set();
  try {
    for (const c of changes) {
      const item = await load(c.itemId);
      const qty = Math.abs(c.qty), back = c.qty < 0;
      await records.createRecord(tx, by.sys, 'stockMoves', {
        itemId: c.itemId, fromLocationId: back ? c.locationId : null, toLocationId: back ? null : c.locationId, jobId: null, qty, use: 'receive', date, billId: id,
        unitCostCents: Math.round(c.unitCents), unitCostExact: c.unitCents, note: back ? `${ref}: taken back off the shelf` : ref,
      }, by.who);
      if (!item) continue; // the item was deleted meanwhile: the correction is written, there is no shelf left to change
      const exact = back ? averageWithout(onHandTotal(item), averageOf(item), qty, c.unitCents) : movingAverageExact(onHandTotal(item), averageOf(item), qty, c.unitCents);
      items.set(item.id, { ...item, stock: withStock(item, c.locationId, c.qty), ...costFields(exact) });
      touched.add(item.id);
      if (!back) came.add(item.id);
    }
    for (const itemId of touched) {
      const it = await neverHere(tx, items.get(itemId));
      await records.patchRecord(tx, by.sys, 'items', itemId, { stock: it.stock, ...(it.avgCostExact == null ? {} : { avgCostExact: it.avgCostExact, avgCostCents: it.avgCostCents }) }, null, by.who);
    }
    await gotIt(tx, records, by, [...came], id);
  } catch (e) { if (!isOff(e)) throw e; }
}

/**
 * Something put on the shelf by mistake and taken back off (a drill that is a tool) was never shelf stock:
 * its empty place goes, so it isn't shown as run out. Something used up keeps its place at zero.
 */
async function neverHere(tx, item) {
  const empty = Object.keys(item.stock || {}).filter((l) => !num(item.stock[l]));
  if (!empty.length) return item;
  const moves = await list(tx, 'stock_moves', "data->>'itemId' = $2", [item.id]);
  const used = (l) => moves.some((m) => (m.fromLocationId === l || m.toLocationId === l) && !(m.use === 'receive' && m.billId));
  const stock = Object.fromEntries(Object.entries(item.stock).filter(([l]) => !empty.includes(l) || used(l)));
  return { ...item, stock };
}

/** Lines a purchase order already received into stock: line -> boolean. */
async function receivedByOrder(tx, bill) {
  const ids = [...new Set((bill?.lines || []).map((l) => l?.poLine?.purchaseOrderId).filter(Boolean))];
  if (!ids.length) return () => false;
  const pos = new Map((await list(tx, 'purchase_orders', 'id = ANY($2)', [ids])).map((p) => [p.id, p]));
  const stockMoves = await list(tx, 'stock_moves', "data->>'poId' = ANY($2)", [ids]);
  return (l) => { const po = pos.get(l?.poLine?.purchaseOrderId); return Boolean(po) && stockMoves.some((m) => m.poId === po.id && m.poLineIndex === l.poLine.index && m.toLocationId) && receiptDestination(po, l.poLine.index, { stockMoves }) === 'stock'; };
}

/** Things that came in are off the shopping list. */
export async function gotIt(tx, records, { sys, who }, itemIds, ref) {
  if (!itemIds.length) return;
  const rows = await list(tx, 'shop_list', "data->>'itemId' = ANY($2) AND coalesce(data->>'status', 'need') <> 'done'", [itemIds]);
  for (const r of rows) {
    try { await records.patchRecord(tx, sys, 'shopList', r.id, { status: 'done', doneAt: new Date().toISOString(), doneBy: ref }, null, who); } catch (e) { if (!isOff(e)) throw e; }
  }
}

// ---- places ----------------------------------------------------------------------------------------------

/** The place to use: the one asked for, else the shop, else a new one called Shop. */
export async function placeFor(tx, records, w, locationId = null) {
  const places = await list(tx, 'locations');
  if (locationId) { const p = places.find((x) => x.id === locationId); if (!p) throw bad('no_place', 'That place no longer exists.'); return p; }
  return mainPlace(places) || records.createRecord(tx, w.sys, 'locations', { name: 'Shop', kind: 'shop' }, w.who);
}

// ---- a bill's lines -----------------------------------------------------------------------------------------

/**
 * Which item a bill's lines are, adding to the price book what isn't there, and how much each puts on the
 * shelf. `choose(line, index)` -> null (leave it), { on: false } or { on: true, qty?, locationId?, pack? }.
 * Returns { lines, added }: the lines to save. Nothing about stock is written here.
 */
export async function shelveLines(tx, records, w, bill, choose, { locationId = null, settings = null } = {}) {
  const items = await list(tx, 'items'), vendors = await list(tx, 'vendors');
  const s = settings || (await one(tx, 'settings', 'settings')) || {};
  const { day } = await today(tx);
  const vendor = vendors.find((v) => v.id === bill.vendorId) || null;
  let index = partIndex({ items, vendors }), place = null, added = 0;
  const out = [];
  for (const [i, line] of (bill.lines || []).entries()) {
    const want = choose(line, i);
    if (!want) { out.push(line); continue; }
    if (want.on === false) { out.push({ ...line, shelf: null }); continue; }
    if (!shelfable(line, bill)) throw bad('not_stock', line?.jobId || bill.jobId ? `Line ${i + 1} is for a job. Take the job off it first.` : `Line ${i + 1} can't go on the shelf: only material that was bought can.`);
    let item = index.byId.get(index.resolve(line, bill.vendorId).itemId) || null;
    if (!item) {
      item = await records.createRecord(tx, w.sys, 'items', newItemFromLine(line, { vendorId: bill.vendorId || null, vendor, markupPct: s.markupPct, today: day }), w.who);
      items.push(item); index = partIndex({ items, vendors }); added++;
    }
    if (want.pack) item = await setPack(tx, records, w, item, line, want.pack, bill.id, (next) => { items[items.findIndex((x) => x.id === next.id)] = next; index = partIndex({ items, vendors }); });
    if (!place || (want.locationId && want.locationId !== place.id)) place = await placeFor(tx, records, w, want.locationId || locationId);
    const qty = want.qty > 0 ? r3(want.qty) : lineStock(line, item)?.qty;
    if (!(qty > 0)) throw bad('bad_qty', `Line ${i + 1} needs a quantity.`);
    out.push({ ...line, itemId: item.id, shelf: { qty, locationId: place.id } });
  }
  return { lines: out, added };
}

/**
 * "There are 100 in a box": the item remembers it, so the next invoice counts by itself. An item kept at
 * the price of a whole box goes to the price of one. Refused when the box is already counted as one
 * somewhere else on the shelf: those would all be wrong.
 */
async function setPack(tx, records, w, item, line, pack, billId, onChange) {
  const cost = unitCost(line), key = packKey(cost?.unit), qty = num(pack.qty);
  if (!cost || !(qty > 0)) throw bad('bad_pack', 'Say how many are in one.');
  const unit = String(pack.unit || item.unit || 'each').slice(0, 20), was = packOf(item, cost.unit);
  if (was === qty && unitKey(unit) === unitKey(item.unit)) return item;
  const moves = await list(tx, 'stock_moves', "data->>'itemId' = $2", [item.id]);
  const patch = { packs: { ...(item.packs || {}), [key]: qty } };
  const box = cost.dollars * 100;
  const priced = (n) => Math.abs(num(item.costCents) - box / n) <= 1;
  if (!was && !priced(qty) && priced(1) && moves.some((m) => m.billId !== billId)) {
    throw new ApiError(409, 'counted_by_pack', `${item.name} is already on the shelf counted by the ${cost.unit ? unitLabel(cost.unit) : 'package'}. Count it one by one there first.`);
  }
  if (priced(was || 1) && num(item.costCents) > 0) {
    patch.costCents = Math.round(box / qty);
    patch.priceCents = Math.round((num(item.priceCents) / num(item.costCents)) * (box / qty));
  }
  if (unitKey(unit) !== unitKey(item.unit)) {
    if (moves.some((m) => m.billId !== billId)) throw new ApiError(409, 'other_unit', `${item.name} is kept by the ${item.unit || 'piece'} on the shelf. Say how many ${item.unit || 'pieces'} are in one.`);
    patch.unit = unit;
  }
  const next = await records.patchRecord(tx, w.sys, 'items', item.id, patch, null, w.who);
  onChange(next);
  return next;
}

/** Put a filed bill's lines on the shelf, change how many, or take them off. */
export async function shelveBill(tx, records, p, billId, body, { request = {} } = {}) {
  const bill = await one(tx, 'bills', billId, { lock: true });
  if (!bill) throw notFound('No such invoice.');
  if (!['open', 'paid'].includes(bill.status)) throw new ApiError(409, 'not_filed', bill.status === 'void' ? 'This invoice is void.' : 'Finish this invoice first.');
  const w = writer(tx, `${LABEL}, ${p.actor?.label || 'the office'}`, request);
  const by = new Map((body.lines || []).map((l) => [l.index, l]));
  for (const i of by.keys()) if (!bill.lines?.[i]) throw bad('no_line', `There is no line ${i + 1} on this invoice.`);
  const { lines, added } = await shelveLines(tx, records, w, bill, (l, i) => (by.has(i) ? { on: true, ...by.get(i) } : body.all && shelfable(l, bill) && !onShelf(l) ? { on: true } : null), { locationId: body.locationId || null });
  // The person's own write, so a closed month or a missing permission is refused as it is on the bill itself.
  await records.patchRecord(tx, p, 'bills', billId, { lines }, null, { actor: p.actor, request });
  return { billId, added, onShelf: lines.filter((l) => onShelf(l)).length };
}

// ---- taking and bringing back ----------------------------------------------------------------------------------

/**
 * Take things off the shelf: { items: [{ itemId, qty }], fromLocationId?, jobId | shop | toLocationId, date?, note? }.
 * More than is there needs `force` (409 not_enough lists what is short). Returns quantities only.
 */
export async function take(tx, records, p, body, { request = {} } = {}) {
  const to = [body.jobId, body.toLocationId, body.shop].filter(Boolean).length;
  if (to !== 1) throw bad('where_to', 'Pick a job, the shop’s own use or another place.');
  const job = body.jobId ? await one(tx, 'jobs', body.jobId) : null;
  if (body.jobId && !job) throw bad('no_job', 'That job does not exist.');
  const person = p.actor?.label || 'the crew';
  const w = writer(tx, `${LABEL}, ${person}`, request);
  if (body.toLocationId && !(await one(tx, 'locations', body.toLocationId))) throw bad('no_place', 'That place no longer exists.');
  const { day } = await today(tx);
  const date = body.date && body.date <= day ? body.date : day;
  const wanted = new Map();
  for (const x of body.items) wanted.set(x.itemId, r3((wanted.get(x.itemId) || 0) + num(x.qty)));
  const main = body.fromLocationId ? null : mainPlace(await list(tx, 'locations'));
  const rows = [], short = [];
  for (const [itemId, qty] of [...wanted].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const item = await one(tx, 'items', itemId, { lock: true });
    if (!item) throw bad('no_item', 'One of these is no longer in the price book.');
    const from = body.fromLocationId || bestPlace(item, qty, main);
    if (!from) throw bad('no_place', 'Add a place to keep stock first.');
    if (from === body.toLocationId) throw bad('same_place', 'It is there already.');
    const have = r3(num(item.stock?.[from]));
    if (have < qty) short.push({ itemId, name: item.name || '', have, want: qty });
    rows.push({ item, qty, from });
  }
  if (short.length && !body.force) throw new ApiError(409, 'not_enough', short.map((s) => `${s.name}: ${s.have} on the shelf, taking ${s.want}`).join('. '), { short });
  const moves = [];
  for (const { item, qty, from } of rows) {
    const move = await records.createRecord(tx, w.sys, 'stockMoves', {
      itemId: item.id, fromLocationId: from, toLocationId: body.toLocationId || null, jobId: body.jobId || null, qty, date, by: person.slice(0, 80), note: body.note || '',
      ...(body.shop ? { use: 'own-use', ownUseReason: 'shop' } : body.toLocationId ? { use: 'transfer' } : {}),
    }, w.who);
    let stock = withStock(item, from, -qty);
    if (body.toLocationId) stock = withStock({ stock }, body.toLocationId, qty);
    const after = await records.patchRecord(tx, w.sys, 'items', item.id, { stock }, null, w.who);
    moves.push({ id: move.id, itemId: item.id, name: item.name || '', qty, left: r3(num(stock[from])), total: r3(onHandTotal(after)), short: isShort(after) || onHandTotal(after) <= 0 });
  }
  await appendAudit(tx, tx.tenantId, { actor: p.actor, request, action: 'shelf.take', collection: 'stockMoves', recordId: moves[0]?.id ?? null,
    summary: `${moves.map((m) => `${m.qty} ${m.name}`).join(', ')} ${job ? `to ${job.number || 'a job'}` : body.shop ? 'for the shop' : 'moved'}`.slice(0, 300) });
  return { moves };
}

/** Where to take it from when nobody said: the shop if it has enough, else wherever has the most. */
function bestPlace(item, qty, main) {
  const has = Object.entries(item.stock || {}).filter(([, n]) => num(n) > 0).sort((a, b) => num(b[1]) - num(a[1]));
  if (main && (num(item.stock?.[main.id]) >= qty || !has.length)) return main.id;
  return has[0]?.[0] || main?.id || null;
}

/** Bring back some of what was taken, at what it cost then: never more than is still out. */
export async function giveBack(tx, records, p, moveId, { qty = null, locationId = null } = {}, { request = {} } = {}) {
  const move = await one(tx, 'stock_moves', moveId, { lock: true });
  if (!move || !isTaken(move)) throw notFound('Nothing was taken here.');
  const backs = await list(tx, 'stock_moves', "data->>'reversesId' = $2", [moveId]);
  const out = stillOut(move, backs);
  const n = qty == null ? out : r3(num(qty));
  if (!(out > 0)) throw new ApiError(409, 'all_back', 'All of it is back already.');
  if (!(n > 0) || n > out) throw bad('bad_qty', `Between 0 and ${out} can come back.`);
  const item = await one(tx, 'items', move.itemId, { lock: true });
  if (!item) throw bad('no_item', 'This item is no longer in the price book.');
  const person = p.actor?.label || 'the crew', w = writer(tx, `${LABEL}, ${person}`, request);
  const to = locationId ? (await placeFor(tx, records, w, locationId)).id : move.fromLocationId;
  const { day } = await today(tx);
  const unit = exactCost(move.unitCostExact, move.unitCostCents);
  const back = await records.createRecord(tx, w.sys, 'stockMoves', {
    itemId: move.itemId, fromLocationId: null, toLocationId: to, jobId: move.jobId || null, qty: n, date: day, reversesId: moveId, by: person.slice(0, 80), note: 'Brought back',
    ...(move.use ? { use: move.use } : {}), ...(move.ownUseReason ? { ownUseReason: move.ownUseReason } : {}), ...(move.costCodeId ? { costCodeId: move.costCodeId } : {}),
    ...(unit == null ? {} : { unitCostCents: Math.round(unit), unitCostExact: unit }),
  }, w.who);
  await records.patchRecord(tx, w.sys, 'items', item.id, { stock: withStock(item, to, n) }, null, w.who);
  await appendAudit(tx, tx.tenantId, { actor: p.actor, request, action: 'shelf.back', collection: 'stockMoves', recordId: back.id, summary: `${n} ${item.name || ''} brought back`.slice(0, 300) });
  return { id: back.id, itemId: item.id, qty: n, out: r3(out - n) };
}

/** What is really on the shelf: { items: [{ itemId, qty, spot? }], locationId? }. Each difference is an adjustment. */
export async function count(tx, records, p, body, { request = {} } = {}) {
  const person = p.actor?.label || 'the office', w = writer(tx, `${LABEL}, ${person}`, request);
  const place = await placeFor(tx, records, w, body.locationId || null);
  const { day } = await today(tx);
  const done = [];
  for (const x of [...body.items].sort((a, b) => (a.itemId < b.itemId ? -1 : 1))) {
    const item = await one(tx, 'items', x.itemId, { lock: true });
    if (!item) throw bad('no_item', 'One of these is no longer in the price book.');
    const have = r3(num(item.stock?.[place.id])), diff = r3(num(x.qty) - have);
    const patch = {};
    if (diff) {
      await records.createRecord(tx, w.sys, 'stockMoves', { itemId: item.id, qty: Math.abs(diff), use: 'adjust', jobId: null, date: day, by: person.slice(0, 80), fromLocationId: diff < 0 ? place.id : null, toLocationId: diff > 0 ? place.id : null, note: `Counted ${num(x.qty)}, expected ${have}` }, w.who);
      patch.stock = withStock(item, place.id, diff);
    } else if (!(place.id in (item.stock || {}))) patch.stock = { ...(item.stock || {}), [place.id]: 0 };
    if (x.spot !== undefined) patch.spots = { ...(item.spots || {}), [place.id]: cleanSpot(x.spot) };
    if (Object.keys(patch).length) await records.patchRecord(tx, w.sys, 'items', item.id, patch, null, w.who);
    done.push({ itemId: item.id, name: item.name || '', was: have, now: num(x.qty) });
  }
  const changed = done.filter((d) => d.was !== d.now);
  await appendAudit(tx, tx.tenantId, { actor: p.actor, request, action: 'shelf.count', collection: 'items', recordId: done[0]?.itemId ?? null, summary: `Counted ${done.length} item${done.length === 1 ? '' : 's'} at ${place.name || 'the shop'}${changed.length ? `: ${changed.map((d) => `${d.name} ${d.was} to ${d.now}`).join(', ')}` : ', all as expected'}`.slice(0, 300) });
  return { locationId: place.id, items: done };
}

/** Is a line of this purchase order already on the shelf through its invoice? Then receiving it again would count it twice. */
export async function onShelfByBill(tx, poId, indexes) {
  const bills = await list(tx, 'bills', "data->>'status' IN ('open', 'paid') AND data->'lines' @> $2::jsonb", [JSON.stringify([{ poLine: { purchaseOrderId: poId } }])]);
  for (const b of bills) for (const l of b.lines || []) if (l?.poLine?.purchaseOrderId === poId && indexes.includes(l.poLine.index) && onShelf(l) && !l.jobId && !b.jobId) return { index: l.poLine.index, number: b.number || '' };
  return null;
}
