// Shelf stock (docs/modules/shelf.md): what is in the shop, where it sits, what it is worth, and what
// to buy next. Pure: the Shelf stock screen, Parts & prices, the server and the tests all use it.
//
// Stock lives where it always has: items.stock { [locationId]: qty }, with a stockMoves record for
// every change. An invoice puts things on the shelf through its own lines:
//
//   bill line .shelf = { qty, locationId }     this line is on the shelf, in the item's own unit
//
// and the server keeps the shelf in line with the bill (services/shelf.js): file it and stock goes up,
// move the line to a job or void the bill and it comes back down. The receipts a bill made are added up
// per item, place and price, so changing a quantity makes one small correction, never a second receipt.
//
// Costs are before tax, in cents with up to 4 decimals: a $0.0162 marrette stays $0.0162.
import { convertQty, isBrought, isTaken, lineName, resolveItem, supplierFamily, unitCost, unitLabel, withSupplierPart } from './parts.js';
export { isBrought, isTaken, moveUnit, shelfByJob, shelfUses } from './parts.js';
import { exactCost, itemUnitCents, onHandTotal } from './stock-counts.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r3 = (n) => Math.round(n * 1000) / 1000;
const r4 = (n) => Math.round(n * 10000) / 10000;
const text = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

// ---- spots: aisle, row and bin ----------------------------------------------------------------------

/** { aisle, row, bin } tidied, or null when it says nothing. */
export function cleanSpot(s) {
  const out = { aisle: text(s?.aisle, 20), row: text(s?.row, 20), bin: text(s?.bin, 20) };
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return Object.keys(out).length ? out : null;
}
export const spotOf = (item, locationId) => cleanSpot(item?.spots?.[locationId]);
/** "Aisle 2 · Row 2 · A". */
export function spotLabel(spot) {
  const s = cleanSpot(spot);
  if (!s) return '';
  return [s.aisle ? `Aisle ${s.aisle}` : null, s.row ? `Row ${s.row}` : null, s.bin ? (s.aisle || s.row ? s.bin : `Bin ${s.bin}`) : null].filter(Boolean).join(' · ');
}
/** "2-2-A", for a shelf label seen from across the aisle. */
export const spotShort = (spot) => { const s = cleanSpot(spot); return s ? [s.aisle, s.row, s.bin].filter(Boolean).join('-') : ''; };
/** Walking order: aisle, row, bin; things without a spot last. */
export function compareSpots(a, b) {
  const x = cleanSpot(a), y = cleanSpot(b);
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  for (const k of ['aisle', 'row', 'bin']) { const c = byName(x[k] || '', y[k] || ''); if (c) return c; }
  return 0;
}

// ---- units ------------------------------------------------------------------------------------------------

/** 'ea', 'each', 'EA', 'pc' -> 'EA'; 'box' -> 'BOX'. Null when nobody said. */
export function unitKey(u) {
  const t = String(u ?? '').trim();
  return t ? unitCost({ qty: 1, amountCents: 1, uom: t })?.unit || null : null;
}

/**
 * How much of the item one bought line is, in the item's own unit: { qty, sure }. A box of 100 counts
 * as 100 when the item says how many are in a box (item.packs { BOX: 100 }; '*' for a line that prints no
 * unit). `sure` is false when the units differ and nobody has said how many are in one.
 */
export function lineStock(line, item) {
  const c = unitCost(line);
  if (!c) return null;
  const want = unitKey(item?.unit);
  const qty = Math.abs(c.qty);
  const pack = packOf(item, c.unit);
  if (pack) return { qty: r3(qty * pack), sure: true, unit: want };
  const same = convertQty(qty, c.unit, want);
  if (same != null) return { qty: r3(same), sure: true, unit: want || c.unit };
  return { qty: r3(qty), sure: false, unit: want };
}

/** A new price-book item for a bought line. `item` fields only; nothing is saved here. */
export function newItemFromLine(line, { vendorId = null, vendor = null, markupPct = 0, today = '' } = {}) {
  const c = unitCost(line);
  const cost = c ? Math.round(c.dollars * 100) : 0;
  return {
    sku: String(line.mfrNo || line.partNo || '').slice(0, 60), name: (lineName(line) || 'Item').slice(0, 200), category: 'Material', unit: c?.unit ? unitLabel(c.unit) : 'each',
    costCents: cost, priceCents: Math.round(cost * (1 + (Number(markupPct) || 0) / 100)), labourHours: 0, lastCostUpdate: today,
    ...(line.upc ? { barcode: String(line.upc) } : {}),
    supplierParts: line.partNo ? withSupplierPart({}, { supplier: vendor ? supplierFamily(vendor) : line.family || 'unknown', vendorId, partNo: line.partNo, uom: line.uom || null }) : [],
  };
}

/** How many are in one bought unit, when somebody said so; else 0. */
export const packKey = (unit) => unit || '*';
export const packOf = (item, unit) => Math.max(0, num(item?.packs?.[packKey(unit)]));
/** What a price per bought unit is per item unit: a $42 box of 100 is 42 cents each. */
export const perItemUnit = (dollars, unit, item) => dollars / (packOf(item, unit) || 1);

// ---- a bill's lines on the shelf ------------------------------------------------------------------------------

const LIVE = ['open', 'paid'];
/** Can this line go on the shelf? Material that was bought (not a credit), and not for a job. */
export function shelfable(line, bill) {
  if (!line || line.jobId || bill?.jobId) return false;
  if (line.costType && line.costType !== 'material') return false;
  return num(line.qty) > 0 && num(line.amountCents) > 0;
}
export const onShelf = (line) => num(line?.shelf?.qty) > 0 && Boolean(line?.shelf?.locationId);
export const billOnShelf = (bill) => Boolean(bill?.lines?.some((l) => onShelf(l)));

const keyOf = (x) => `${x.itemId}|${x.locationId}|${r4(x.unitCents)}`;

/** What a bill's lines put on the shelf: [{ itemId, locationId, qty, unitCents }]. `inStock(line)` says a purchase order already did. */
export function billShelf(bill, { byId = new Map(), inStock = () => false } = {}) {
  if (!bill || !LIVE.includes(bill.status)) return [];
  const out = new Map();
  for (const l of bill.lines || []) {
    if (!onShelf(l) || !l.itemId || !shelfable(l, bill) || inStock(l)) continue;
    const qty = r3(num(l.shelf.qty));
    const row = { itemId: resolveItem(l.itemId, byId)?.id || l.itemId, locationId: l.shelf.locationId, unitCents: r4(num(l.amountCents) / qty) };
    const k = keyOf(row);
    out.set(k, { ...row, qty: r3((out.get(k)?.qty || 0) + qty) });
  }
  return [...out.values()];
}

/** The receipts a bill has made so far, corrections taken off: same shape as billShelf. */
export function shelvedSoFar(moves = [], billId) {
  const out = new Map();
  for (const m of moves) {
    if (!m || m.billId !== billId || m.use !== 'receive' || !m.itemId) continue;
    const row = { itemId: m.itemId, locationId: m.toLocationId || m.fromLocationId, unitCents: r4(exactCost(m.unitCostExact, m.unitCostCents) ?? 0) };
    if (!row.locationId) continue;
    const k = keyOf(row), was = out.get(k)?.qty || 0;
    out.set(k, { ...row, qty: r3(was + (m.toLocationId ? num(m.qty) : -num(m.qty))) });
  }
  return [...out.values()].filter((x) => x.qty);
}

/** What has to change to bring the shelf in line: takeaways first, then additions ({ ..., qty } signed). */
export function shelfChanges(want, have) {
  const left = new Map(have.map((x) => [keyOf(x), x]));
  const out = [];
  for (const w of want) {
    const h = left.get(keyOf(w));
    left.delete(keyOf(w));
    const d = r3(w.qty - (h?.qty || 0));
    if (d) out.push({ ...w, qty: d });
  }
  for (const h of left.values()) if (h.qty) out.push({ ...h, qty: -h.qty });
  return out.sort((a, b) => a.qty - b.qty);
}

// ---- what is on the shelf ---------------------------------------------------------------------------------------

/** Below its minimum (items without one are never "low"). */
export const isShort = (item) => num(item?.reorderPoint) > 0 && onHandTotal(item) < num(item.reorderPoint);
/** Something that belongs on the shelf: has stock, has had stock, has a spot or a minimum. */
export const isStocked = (item) => Object.keys(item?.stock || {}).length > 0 || num(item?.reorderPoint) > 0 || Object.values(item?.spots || {}).some((s) => cleanSpot(s));

/**
 * The shelf, one row an item: { item, qty, unitCents, worthCents, spot, short, out }. With a place, the
 * quantity there; without, everywhere. Worth never counts below zero.
 */
export function shelfRows({ items = [], locationId = null, all = false } = {}) {
  const out = [];
  for (const item of items) {
    if (!all && !isStocked(item)) continue;
    if (item.mergedInto && !onHandTotal(item)) continue;
    if (locationId && !(locationId in (item.stock || {})) && !spotOf(item, locationId)) continue;
    const total = r3(onHandTotal(item));
    const qty = locationId ? r3(num(item.stock?.[locationId])) : total;
    const unitCents = itemUnitCents(item);
    const place = locationId || Object.keys(item.spots || {}).find((id) => cleanSpot(item.spots[id])) || null;
    out.push({ item, qty, total, unitCents, worthCents: Math.max(0, Math.round(qty * unitCents)), spot: spotOf(item, place), placeId: place, short: isShort(item), out: total <= 0 });
  }
  return out;
}
export const shelfWorth = (rows) => rows.reduce((s, r) => s + r.worthCents, 0);

/** Every word must be in the name, SKU, barcode, category, spot or a supplier's number. */
export function shelfMatches(row, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const i = row.item;
  const hay = [i.name, i.sku, i.barcode, i.category, spotLabel(row.spot), spotShort(row.spot), ...(i.supplierParts || []).map((s) => s.partNo)].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** The first place a company keeps stock: the shop, else the first there is. */
export const mainPlace = (locations = []) => [...locations].sort((a, b) => (a.kind === 'shop' ? 0 : 1) - (b.kind === 'shop' ? 0 : 1) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || byName(a.name || '', b.name || ''))[0] || null;

// ---- brought back ----------------------------------------------------------------------------------

/** How many of a taken move are still out (what was brought back against it is taken off). */
export function stillOut(move, moves = []) {
  if (!isTaken(move)) return 0;
  return Math.max(0, r3(num(move.qty) - moves.reduce((s, m) => s + (m?.reversesId === move.id && isBrought(m) ? num(m.qty) : 0), 0)));
}

// ---- the shopping list ------------------------------------------------------------------------------------------------

export const SHOP_STATUSES = ['need', 'ordered', 'done'];

/** How many to buy to be back at the level: up to maxStock, else to the minimum, at least one. */
export function wantQty(item) {
  const min = num(item?.reorderPoint), max = num(item?.maxStock), have = onHandTotal(item);
  return Math.max(1, Math.ceil((max > min ? max : min) - have) || 1);
}

/**
 * What to buy: things somebody wrote down, and everything below its minimum that isn't on the list
 * already. [{ id, itemId, item, name, qty, unit, vendorId, note, status, by, auto, have, spot }], needs first.
 */
export function shoppingRows({ shopList = [], items = [] } = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = [], seen = new Set();
  const stock = (item) => (item ? { have: r3(onHandTotal(item)), spot: shelfSpot(item), min: num(item.reorderPoint) } : { have: null, spot: null, min: 0 });
  for (const s of shopList) {
    if (!s || s.status === 'done') continue;
    const item = s.itemId ? resolveItem(s.itemId, byId) : null;
    if (item) seen.add(item.id);
    out.push({ id: s.id, itemId: item?.id || null, item, name: item?.name || s.name || 'Item', qty: num(s.qty) || 1, unit: s.unit || item?.unit || '', vendorId: s.vendorId || item?.preferredVendorId || null, note: s.note || '', status: s.status === 'ordered' ? 'ordered' : 'need', by: s.byName || '', orderedAt: s.orderedAt || null, poId: s.poId || null, auto: false, ...stock(item) });
  }
  for (const item of items) {
    if (item.mergedInto || seen.has(item.id) || !isShort(item)) continue;
    out.push({ id: null, itemId: item.id, item, name: item.name || 'Item', qty: wantQty(item), unit: item.unit || '', vendorId: item.preferredVendorId || null, note: '', status: 'need', by: '', orderedAt: null, poId: null, auto: true, ...stock(item) });
  }
  return out.sort((a, b) => (a.status === b.status ? 0 : a.status === 'need' ? -1 : 1) || byName(a.name, b.name));
}
const shelfSpot = (item) => { for (const s of Object.values(item?.spots || {})) { const c = cleanSpot(s); if (c) return c; } return null; };

/** Group rows by supplier, suppliers in name order, "no supplier yet" last. `prices(row)` -> { vendorId, dollars, unit } | null. */
export function bySupplier(rows, { names = new Map(), priceOf = () => null } = {}) {
  const groups = new Map();
  for (const row of rows) {
    const p = priceOf(row);
    const id = row.vendorId || p?.vendorId || null;
    if (!groups.has(id)) groups.set(id, { vendorId: id, name: (id && names.get(id)) || '', rows: [], cents: 0, unpriced: 0 });
    const g = groups.get(id);
    const cents = p?.dollars > 0 ? Math.round(p.dollars * 100 * row.qty) : null;
    g.rows.push({ ...row, price: p, cents });
    if (cents == null) g.unpriced++; else g.cents += cents;
  }
  return [...groups.values()].sort((a, b) => (a.vendorId ? 0 : 1) - (b.vendorId ? 0 : 1) || byName(a.name, b.name));
}

const unitText = (u) => (u && !['each', 'ea'].includes(String(u).toLowerCase()) ? ` ${u}` : '');
/** The list as plain text, to send to a counter or a friend: no prices, never a spot. */
export function shoppingText(groups, { title = 'Shopping list' } = {}) {
  const out = [title];
  for (const g of groups) {
    out.push('', g.name || 'Any supplier');
    for (const r of g.rows) {
      const part = (r.item?.supplierParts || []).find((s) => s.vendorId && s.vendorId === g.vendorId)?.partNo || r.item?.sku || '';
      out.push(`${r.qty}${unitText(r.unit)}  ${r.name}${part ? `  (${part})` : ''}${r.note ? `  ${r.note}` : ''}`);
    }
  }
  return out.join('\n');
}

// ---- links on labels ------------------------------------------------------------------------------------------------------

export const itemPath = (id) => `#/shelf/item/${encodeURIComponent(id)}`;
/** The item or place a scanned label is for: { itemId } | { locationId } | { toolId } | null. */
export function readLabel(code) {
  const s = String(code || '').trim();
  const m = /#\/(shelf\/item|shelf\/place|toolbox\/tool)\/([^/?#\s]+)/.exec(s);
  if (!m) return null;
  let id = m[2];
  try { id = decodeURIComponent(id); } catch { /* as printed */ }
  return m[1] === 'shelf/item' ? { itemId: id } : m[1] === 'shelf/place' ? { locationId: id } : { toolId: id };
}

/** Barcodes come as 12 or 13 digits for the same product: compare without the leading zero. */
export const codeKey = (s) => { const t = String(s ?? '').trim().toUpperCase(); const d = t.replace(/[\s-]/g, ''); return /^\d{8,14}$/.test(d) ? d.replace(/^0+/, '') : t; };
/** The price-book item a scanned code belongs to: barcode, SKU or any supplier's number. */
export function itemByCode(code, items = []) {
  const label = readLabel(code);
  const byId = new Map(items.map((i) => [i.id, i]));
  if (label) return label.itemId ? resolveItem(label.itemId, byId) : null;
  const k = codeKey(code);
  if (!k) return null;
  const hit = items.find((i) => [i.barcode, ...(i.barcodes || [])].some((b) => b && codeKey(b) === k)) || items.find((i) => i.sku && codeKey(i.sku) === k) || items.find((i) => (i.supplierParts || []).some((s) => s.partNo && codeKey(s.partNo) === k));
  return hit ? resolveItem(hit.id, byId) : null;
}
