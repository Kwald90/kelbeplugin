// Parts and prices (docs/office/supplier-invoices.md): what was bought, from whom, for how much and
// for which job, worked out from the supplier bills themselves. There is no second copy of the
// numbers: correct a bill and every price here follows. Imported spreadsheets of past purchases
// (collection priceHistory) are read alongside the bills and never touch the books.
//
// A part is a price-book item, or (until someone adds it) a supplier's part number. An item can
// carry many suppliers' numbers (item.supplierParts), so linking a number once pulls in every past
// purchase without editing an old bill, closed months included. Merged items follow item.mergedInto.
//
//   buildParts({ bills, history, items, vendors })   every part with its purchases and price summary
//   partIndex({ items, vendors }).resolve(line)      which part a line is
//   suggestItems(line, items)                        likely price-book matches, for a person to confirm
//   priceCheck(part, purchase)                       this price against the last one paid
//   priceChanges(parts, { since })                   what went up or down
//   jobParts(...), jobTotals(...)                    what a job used, with prices
//   splitLine(line, shares)                          one line across several jobs, to the cent
//   shelfUses({ stockMoves, items }, { jobId })      what was taken off the shelf for jobs, and brought back
//
// Pure: no DOM, no network, no clock of its own.
import { SUPPLIERS, domainOf } from './supplier-mail.js';
import { exactCost, itemUnitCents } from './stock-counts.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
// eslint-disable-next-line no-control-regex
const ASCII = /^[\x00-\x7f]*$/;
const compact = (s) => {
  const t = String(s ?? '');
  return (ASCII.test(t) ? t : t.normalize('NFKD').replace(/[̀-ͯ]/g, '')).toUpperCase().replace(/[^A-Z0-9]+/g, '');
};
// Years of invoices are tens of thousands of lines: dates and ids compare as plain text, names with one shared collator.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = new Intl.Collator().compare;
/** A part number as a key: "BRK-QO 120" and "brkqo120" are the same number. */
export const normPart = (s) => compact(s).slice(0, 60);
export const MAX_SUPPLIER_PARTS = 100;

// ---- suppliers ------------------------------------------------------------------------------------

/** One wholesaler, however many branch records the company keeps for it: a known name's key, else the record id. */
export function supplierFamily(vendor) {
  if (!vendor) return 'unknown';
  const name = ` ${String(`${vendor.name || ''} ${vendor.companyName || ''}`).toLowerCase()} `;
  const d = domainOf(vendor.email);
  const s = SUPPLIERS.find((x) => (d && x.domains.some((b) => d === b || d.endsWith(`.${b}`))) || x.words.some((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(name)));
  return s ? s.key : vendor.id;
}

// ---- units ------------------------------------------------------------------------------------------

const UNIT_OF = {
  E: 'EA', EA: 'EA', EACH: 'EA', PC: 'EA', PCS: 'EA', FT: 'FT', FEET: 'FT', LF: 'FT', CFT: 'FT', MFT: 'FT', M: 'M', MTR: 'M', ML: 'M',
  BX: 'BOX', BOX: 'BOX', PK: 'PKG', PKG: 'PKG', PACK: 'PKG', RL: 'ROLL', ROLL: 'ROLL', CS: 'CASE', CASE: 'CASE', PR: 'PAIR', PAIR: 'PAIR',
  SPL: 'SPOOL', SPOOL: 'SPOOL', REEL: 'REEL', CL: 'COIL', COIL: 'COIL', LG: 'LENGTH', LEN: 'LENGTH', DZ: 'DOZEN', KG: 'KG', LB: 'LB', LBS: 'LB', L: 'L', BAG: 'BAG', SET: 'SET', KIT: 'KIT', LOT: 'LOT',
};
const FT_PER_M = 3.280839895;
export const UNIT_LABEL = { EA: 'each', FT: 'ft', M: 'm', BOX: 'box', PKG: 'pkg', ROLL: 'roll', CASE: 'case', PAIR: 'pair', SPOOL: 'spool', REEL: 'reel', COIL: 'coil', LENGTH: 'length', DOZEN: 'dozen', KG: 'kg', LB: 'lb', L: 'L', BAG: 'bag', SET: 'set', KIT: 'kit', LOT: 'lot' };
export const unitLabel = (u) => (u ? UNIT_LABEL[u] || String(u).toLowerCase() : 'unit');

/**
 * What one unit really cost: { unit, qty, dollars }, from the amount charged, so rounding on the page
 * never matters. "2 C" of a part priced per hundred is 200 pieces.
 */
export function unitCost(line) {
  let qty = num(line?.qty);
  const cents = line?.amountCents == null ? null : num(line.amountCents);
  if (!qty || cents == null) return null;
  const u = String(line.uom || '').trim().toUpperCase();
  let unit = u ? (UNIT_OF[u] || (u === 'C' ? 'EA' : u.slice(0, 8))) : null;
  if (u === 'C' && num(line.per || 1) === 1) qty *= 100;
  if (!unit && num(line.per) > 1) unit = null;
  return { unit, qty, dollars: Math.abs(cents / 100 / qty) };
}

/** A price in another unit (feet and metres convert; a missing unit matches any). Null when they can't be compared. */
export function convertPrice(dollars, from, to) {
  if (!from || !to || from === to) return dollars;
  if (from === 'FT' && to === 'M') return dollars * FT_PER_M;
  if (from === 'M' && to === 'FT') return dollars / FT_PER_M;
  return null;
}
export function convertQty(qty, from, to) {
  if (!from || !to || from === to) return qty;
  if (from === 'FT' && to === 'M') return qty / FT_PER_M;
  if (from === 'M' && to === 'FT') return qty * FT_PER_M;
  return null;
}

/** "$12.45", "$0.6250", "$1.1890": cents when it is whole cents, up to 4 decimals when it isn't. */
export function fmtUnitPrice(dollars) {
  if (dollars == null || !Number.isFinite(dollars)) return '—';
  return `$${dollars.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

// ---- which part is this line? ---------------------------------------------------------------------

/** The item a merged item ended up as (follows up to 10 merges). */
export function resolveItem(id, byId) {
  let it = byId.get(id) || null;
  for (let i = 0; it?.mergedInto && i < 10; i++) { const next = byId.get(it.mergedInto); if (!next || next === it) break; it = next; }
  return it;
}

/**
 * The number that is the same next time. Anixter sells some things under a number made up for that one order
 * ("IO-700A0BC1-19": order and line), with the product's own number under it.
 */
export const productNo = (line) => (line?.mfrNo && /^IO-[A-Z0-9]+-\d+$/i.test(String(line.partNo || '').trim()) ? line.mfrNo : line?.partNo) || null;

/** Is a part number specific enough to be the same thing at any supplier ("QO120" yes, "1204" no)? */
const distinctive = (n) => n.length >= 4 && /[A-Z]/.test(n) && /\d/.test(n);

/** Name of a line without the part number some bills put in front of it. */
export function lineName(line) {
  const d = String(line?.description || '').trim();
  const p = String(line?.partNo || '').trim();
  return (p && d.toUpperCase().startsWith(p.toUpperCase()) ? d.slice(p.length).replace(/^[\s·:,-]+/, '') : d) || p || 'Item';
}

/**
 * Looks parts up: resolve(line, vendorId) -> { key, itemId, via }. `via` says why: 'line' (someone
 * linked it), 'supplier' (the item carries this supplier's number), 'barcode', 'sku', or null when
 * the part isn't in the price book yet.
 */
export function partIndex({ items = [], vendors = [] } = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const family = new Map(vendors.map((v) => [v.id, supplierFamily(v)]));
  const famByName = new Map(vendors.map((v) => [String(v.name || '').toLowerCase(), supplierFamily(v)]));
  const alias = new Map(), sku = new Map(), code = new Map();
  const put = (m, k, id) => { if (k && !m.has(k)) m.set(k, id); };
  for (const it of items) {
    const id = resolveItem(it.id, byId)?.id || it.id;
    for (const sp of Array.isArray(it.supplierParts) ? it.supplierParts : []) {
      const n = normPart(sp?.partNo);
      if (n) put(alias, `${sp.supplier || family.get(sp.vendorId) || 'unknown'}:${n}`, id);
    }
    // The single supplier number the price-list import keeps.
    if (it.supplierSku) put(alias, `${famByName.get(String(it.supplier || '').toLowerCase()) || 'any'}:${normPart(it.supplierSku)}`, id);
    if (distinctive(normPart(it.sku))) put(sku, normPart(it.sku), id);
    const bc = String(it.barcode || '').replace(/\D/g, '');
    if (bc.length >= 8) put(code, bc, id);
  }
  const familyOf = (vendorId) => family.get(vendorId) || (vendorId ? vendorId : 'unknown');
  function resolve(line, vendorId = null) {
    const fam = line?.family || familyOf(vendorId);
    const n = normPart(productNo(line));
    if (line?.itemId) { const it = resolveItem(line.itemId, byId); if (it) return { key: `item:${it.id}`, itemId: it.id, via: 'line' }; }
    const hit = (id, via) => ({ key: `item:${id}`, itemId: id, via });
    if (n) {
      const a = alias.get(`${fam}:${n}`) || alias.get(`any:${n}`);
      if (a) return hit(a, 'supplier');
    }
    const upc = String(line?.upc || '').replace(/\D/g, '');
    if (upc.length >= 8 && code.has(upc)) return hit(code.get(upc), 'barcode');
    if (n && sku.has(n)) return hit(sku.get(n), 'sku');
    const mfr = normPart(line?.mfrNo);
    if (distinctive(mfr) && sku.has(mfr)) return hit(sku.get(mfr), 'sku');
    if (n) return { key: `sup:${fam}:${n}`, itemId: null, via: null };
    const d = compact(lineName(line)).slice(0, 80);
    return d ? { key: `desc:${fam}:${d}`, itemId: null, via: null } : { key: null, itemId: null, via: null };
  }
  return { resolve, familyOf, byId };
}

const STOP = new Set(['THE', 'AND', 'WITH', 'FOR', 'OF', 'A', 'IN', 'PER', 'TYPE', 'X']);
const WORDS = { BRKR: 'BREAKER', BKR: 'BREAKER', RECEP: 'RECEPTACLE', RECPT: 'RECEPTACLE', REC: 'RECEPTACLE', COND: 'CONDUIT', CONN: 'CONNECTOR', CPLG: 'COUPLING', SW: 'SWITCH', WHT: 'WHITE', WH: 'WHITE', BLK: 'BLACK', BK: 'BLACK', GRN: 'GREEN', IVY: 'IVORY', DPLX: 'DUPLEX', SQ: 'SQUARE', PNL: 'PANEL', CU: 'COPPER', AL: 'ALUMINUM' };
/** Description -> words and sizes ("14/2", "20A", '1/2"' keep their slash: two parts that differ there are different parts). */
function tokens(s) {
  const t = String(s || '').normalize('NFKD').toUpperCase().replace(/["”]/g, ' IN ').replace(/(\d)\s*-\s*(\d)/g, '$1-$2').split(/[^A-Z0-9/.#-]+/).map((x) => x.replace(/^[-./]+|[-./]+$/g, '')).filter((x) => x && !STOP.has(x));
  const out = { words: new Set(), sizes: new Set() };
  for (const x of t) (/\d/.test(x) ? out.sizes : out.words).add(WORDS[x] || x);
  return out;
}
const share = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };

/** Price-book items a line could be, best first: [{ item, score 0..1 }]. Never linked without a person. */
export function suggestItems(line, items = [], { max = 5, min = 0.45 } = {}) {
  const t = tokens(lineName(line));
  const n = normPart(line?.partNo);
  if (!t.words.size && !t.sizes.size && !n) return [];
  const out = [];
  for (const it of items) {
    if (it.mergedInto) continue;
    const u = tokens(`${it.name || ''}`);
    const words = t.words.size + u.words.size ? (2 * share(t.words, u.words)) / (t.words.size + u.words.size) : 0;
    const sizes = t.sizes.size + u.sizes.size ? (2 * share(t.sizes, u.sizes)) / (t.sizes.size + u.sizes.size) : 1;
    let score = words * 0.6 + sizes * 0.4;
    // Sizes on both sides and none in common: 14/2 is not 12/2.
    if (t.sizes.size && u.sizes.size && !share(t.sizes, u.sizes)) score *= 0.4;
    const s = normPart(it.sku);
    if (n && s && s.length >= 4 && (n.includes(s) || s.includes(n))) score = Math.max(score, 0.75);
    if (score >= min) out.push({ item: it, score: Math.round(score * 100) / 100 });
  }
  return out.sort((a, b) => b.score - a.score || String(a.item.name).localeCompare(String(b.item.name))).slice(0, max);
}

/** The item with one more supplier number (the same number at that supplier is replaced, not repeated). */
export function withSupplierPart(item, { supplier, vendorId = null, partNo, uom = null }) {
  const n = normPart(partNo);
  const list = (Array.isArray(item?.supplierParts) ? item.supplierParts : []).filter((x) => !(x.supplier === supplier && normPart(x.partNo) === n));
  if (!n) return list;
  return [...list, { supplier, vendorId, partNo: String(partNo).trim().slice(0, 60), ...(uom ? { uom: String(uom).slice(0, 8) } : {}) }].slice(-MAX_SUPPLIER_PARTS);
}

/** Merge `from` into `into`: the patches to save on each. Bills are not touched; both histories join. */
export function mergeItems(into, from, { family = () => 'any' } = {}) {
  let parts = Array.isArray(into.supplierParts) ? into.supplierParts : [];
  const add = [...(Array.isArray(from.supplierParts) ? from.supplierParts : []), ...(from.supplierSku ? [{ supplier: family(from.supplier), partNo: from.supplierSku }] : [])];
  for (const sp of add) parts = withSupplierPart({ supplierParts: parts }, sp);
  return { into: { supplierParts: parts, ...(!into.barcode && from.barcode ? { barcode: from.barcode } : {}) }, from: { mergedInto: into.id } };
}

// ---- purchases ----------------------------------------------------------------------------------------

/** Every bought line, oldest first: from bills that count (open or paid) and imported history. `jobId` (null: no job) keeps one job's. */
export function collectPurchases({ bills = [], history = [], items = [], vendors = [], index = null, jobId } = {}) {
  const ix = index || partIndex({ items, vendors });
  const out = [], families = new Map();
  const familyOfName = (name) => {
    if (!families.has(name)) families.set(name, supplierFamily({ id: `name:${compact(name).slice(0, 40)}`, name }));
    return families.get(name);
  };
  const add = (line, base) => {
    if (jobId !== undefined && base.jobId !== jobId) return;
    const c = unitCost(line);
    if (!c) return;
    const r = ix.resolve(line, base.vendorId);
    if (!r.key) return;
    out.push({ ...base, key: r.key, itemId: r.itemId, via: r.via, partNo: productNo(line), name: lineName(line), unit: c.unit, qty: c.qty, dollars: c.dollars, amountCents: num(line.amountCents), credit: num(line.amountCents) < 0 || c.qty < 0, uom: line.uom || null, per: line.per || null });
  };
  for (const b of bills) {
    if (!b || !['open', 'paid'].includes(b.status)) continue;
    (b.lines || []).forEach((l, i) => {
      if (!l || (l.costType && l.costType !== 'material')) return;
      add(l, { source: 'bill', billId: b.id, lineIndex: i, date: b.date || '', vendorId: b.vendorId || null, number: b.number || '', jobId: l.jobId || b.jobId || null });
    });
  }
  for (const h of history) {
    (h?.rows || []).forEach((l, i) => add({ ...l, family: l.vendorId || !l.supplier ? null : familyOfName(l.supplier) },
      { source: 'history', historyId: h.id, lineIndex: i, date: l.date || '', vendorId: l.vendorId || null, supplier: l.supplier || null, number: l.invoiceNumber || '', jobId: l.jobId || null }));
  }
  return out.sort((a, b) => byText(a.date, b.date) || byText(String(a.billId || a.historyId), String(b.billId || b.historyId)) || a.lineIndex - b.lineIndex);
}

const pct = (now, was) => (was > 0 ? Math.round(((now - was) / was) * 1000) / 10 : null);
/** Smaller than this is rounding on the page, not a price change. */
export const CHANGE_MIN_PCT = 0.5;

/** The invoice a purchase is on: one line split over two jobs is still one purchase. */
const buyKey = (p) => p.billId || `${p.historyId}:${p.number}:${p.date}`;
const countBuys = (list) => new Set(list.map(buyKey)).size;

/** One part's numbers from its purchases (oldest first). Prices are in `unit`, the latest unit bought in. */
export function summarizePart(purchases, { item = null, today = '' } = {}) {
  const bought = purchases.filter((p) => !p.credit && p.dollars > 0);
  const last = bought[bought.length - 1] || null;
  const unit = last?.unit || bought.find((p) => p.unit)?.unit || null;
  const priced = bought.map((p) => ({ ...p, price: convertPrice(p.dollars, p.unit, unit) })).filter((p) => p.price != null);
  const latest = priced[priced.length - 1] || null;
  // The previous price is from an earlier invoice, not another line of the same one.
  const previous = latest ? [...priced].reverse().find((p) => buyKey(p) !== buyKey(latest)) || null : null;
  let qty = 0, cents = 0, same = 0, sameCents = 0;
  for (const p of purchases) {
    cents += p.amountCents;
    const q = convertQty(p.qty, p.unit, unit);
    if (q != null) { qty += q; same += Math.abs(q); sameCents += Math.abs(p.amountCents); }
  }
  const bySup = new Map();
  const supKey = (p) => p.vendorId || `name:${p.supplier || ''}`;
  for (const p of priced) bySup.set(supKey(p), { vendorId: p.vendorId, supplier: p.supplier || null, price: p.price, date: p.date, partNo: p.partNo, billId: p.billId || null });
  for (const [k, s] of bySup) s.count = countBuys(priced.filter((p) => supKey(p) === k));
  const suppliers = [...bySup.values()].sort((a, b) => a.price - b.price);
  const prices = priced.map((p) => p.price);
  const yearAgo = today ? `${Number(today.slice(0, 4)) - 1}${today.slice(4)}` : '';
  const year = priced.filter((p) => !yearAgo || p.date >= yearAgo);
  return {
    unit, last: latest, previous, changePct: latest && previous ? pct(latest.price, previous.price) : null,
    low: prices.length ? Math.min(...prices) : null, high: prices.length ? Math.max(...prices) : null, average: same ? sameCents / 100 / same : null,
    qty: Math.round(qty * 1000) / 1000, spentCents: cents, count: countBuys(purchases), firstDate: purchases[0]?.date || '', suppliers, priced,
    yearSpentCents: purchases.filter((p) => !yearAgo || p.date >= yearAgo).reduce((s, p) => s + p.amountCents, 0), yearCount: countBuys(year),
    bookCents: item?.costCents ?? null,
  };
}

/**
 * Every part: [{ key, item, name, partNos, purchases, ...summary }], most recently bought first.
 * Price-book items never bought are included with `all: true`.
 */
export function buildParts({ bills = [], history = [], items = [], vendors = [], today = '', all = false } = {}) {
  const index = partIndex({ items, vendors });
  const groups = new Map();
  for (const p of collectPurchases({ bills, history, items, vendors, index })) { const g = groups.get(p.key); if (g) g.push(p); else groups.set(p.key, [p]); }
  if (all) for (const it of items) if (!it.mergedInto && !groups.has(`item:${it.id}`)) groups.set(`item:${it.id}`, []);
  const out = [];
  for (const [key, purchases] of groups) {
    const item = key.startsWith('item:') ? index.byId.get(key.slice(5)) || null : null;
    const nums = [...new Set([...purchases.map((p) => p.partNo).filter(Boolean).reverse(), ...(item?.supplierParts || []).map((s) => s.partNo)])];
    out.push({ key, item, itemId: item?.id || null, name: item?.name || purchases[purchases.length - 1]?.name || 'Item', partNos: nums, purchases, ...summarizePart(purchases, { item, today }) });
  }
  return out.sort((a, b) => byText(String(b.last?.date || b.firstDate), String(a.last?.date || a.firstDate)) || byName(a.name, b.name));
}

/** Does a part match typed words? Name, part numbers, SKU, category and supplier names; every word must hit. */
export function partMatches(part, q, { vendorNames = new Map() } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [part.name, part.item?.sku, part.item?.category, ...part.partNos, ...part.suppliers.map((s) => vendorNames.get(s.vendorId) || s.supplier || '')].join(' ').toLowerCase();
  const tight = hay.replace(/[^a-z0-9 ]/g, '');
  return words.every((w) => hay.includes(w) || (w.replace(/[^a-z0-9]/g, '') && tight.includes(w.replace(/[^a-z0-9]/g, ''))));
}

/**
 * A price against what was paid before it: { previous, changePct, cheaper }, or null with nothing to
 * compare. `cheaper` is another supplier's latest price when it beats this one by more than 2%.
 */
export function priceCheck(part, { dollars, unit = null, date = '', vendorId = null, billId = null } = {}) {
  if (!part || !(dollars > 0)) return null;
  const at = (p) => convertPrice(p.dollars, p.unit, unit);
  const before = part.purchases.filter((p) => !p.credit && p.dollars > 0 && (!billId || p.billId !== billId) && (!date || !p.date || p.date <= date) && at(p) != null);
  const previous = before[before.length - 1];
  if (!previous) return null;
  const latest = new Map();
  for (const p of before) if ((p.vendorId || p.supplier) && p.vendorId !== vendorId) latest.set(p.vendorId || p.supplier, p);
  const best = [...latest.values()].sort((a, b) => at(a) - at(b))[0] || null;
  return {
    previous: { ...previous, price: at(previous) }, changePct: pct(dollars, at(previous)),
    cheaper: best && at(best) < dollars * 0.98 ? { ...best, price: at(best), savePct: Math.abs(pct(at(best), dollars)) } : null,
  };
}

/** Parts whose latest price differs from the one before, biggest money first. */
export function priceChanges(parts, { since = '', minPct = CHANGE_MIN_PCT } = {}) {
  return parts.filter((p) => p.last && p.previous && p.last.date >= since && p.changePct != null && Math.abs(p.changePct) >= minPct)
    .map((p) => ({ part: p, changePct: p.changePct, from: p.previous.price, to: p.last.price, date: p.last.date, impactCents: Math.round((p.last.price - p.previous.price) * (convertQty(p.last.qty, p.last.unit, p.unit) || 0) * 100) }))
    .sort((a, b) => Math.abs(b.impactCents) - Math.abs(a.impactCents) || Math.abs(b.changePct) - Math.abs(a.changePct));
}

/** Parts another supplier sold for less last time: what the difference would have been on the latest purchase. */
export function savings(parts, { since = '' } = {}) {
  return parts.map((p) => {
    if (!p.last || p.last.date < since || p.suppliers.length < 2) return null;
    const best = p.suppliers[0];
    if (best.vendorId === p.last.vendorId && best.supplier === (p.last.supplier || null)) return null;
    const cents = Math.round((p.last.price - best.price) * (convertQty(p.last.qty, p.last.unit, p.unit) || 0) * 100);
    return cents > 0 && best.price < p.last.price * 0.98 ? { part: p, best, saveCents: cents, savePct: Math.abs(pct(best.price, p.last.price)) } : null;
  }).filter(Boolean).sort((a, b) => b.saveCents - a.saveCents);
}

// ---- taken for a job, and brought back -----------------------------------------------------------------------------

/** Out of a place and not into another: taken. */
export const isTaken = (m) => Boolean(m?.fromLocationId) && !m.toLocationId && num(m.qty) > 0 && m.use !== 'receive' && m.use !== 'adjust' && !m.countId;
/** Into a place from a job: brought back. */
export const isBrought = (m) => Boolean(m?.toLocationId) && !m.fromLocationId && num(m.qty) > 0 && m.use !== 'receive' && m.use !== 'adjust' && !m.countId;

/** What a move cost, in cents with decimals: the server's stamp, else the item's cost now. */
export const moveUnit = (m, item) => exactCost(m?.unitCostExact, m?.unitCostCents) ?? itemUnitCents(item);

/**
 * Everything taken for jobs and brought back from them: [{ moveId, itemId, name, unit, qty, unitCents,
 * cents, date, jobId, by, back }]. Returns are negative. `jobId` keeps one job's.
 */
export function shelfUses({ stockMoves = [], items = [] } = {}, { jobId } = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = [];
  for (const m of stockMoves) {
    if (!m?.jobId || (jobId !== undefined && m.jobId !== jobId)) continue;
    const back = !isTaken(m) && isBrought(m);
    if (!back && !isTaken(m)) continue;
    const item = resolveItem(m.itemId, byId);
    const unitCents = moveUnit(m, byId.get(m.itemId));
    const cents = Math.round(num(m.qty) * unitCents);
    out.push({ moveId: m.id, itemId: item?.id || m.itemId || null, name: item?.name || 'Item no longer in the price book', unit: item?.unit || '', qty: back ? -num(m.qty) : num(m.qty), unitCents, cents: back ? -cents : cents, date: m.date || String(m.createdAt || '').slice(0, 10), jobId: m.jobId, by: m.by || null, back });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
/** jobId -> cents taken from the shelf (brought back taken off). */
export function shelfByJob(sources, only) {
  const out = new Map();
  for (const u of shelfUses(sources, only === undefined ? {} : { jobId: only })) out.set(u.jobId, (out.get(u.jobId) || 0) + u.cents);
  return out;
}

/** One job's shelf use, a row per item, what was brought back taken off: [{ itemId, name, unit, qty, costCents, lastDate }]. */
export function jobShelfRows(jobId, sources) {
  const rows = new Map();
  for (const u of jobId ? shelfUses(sources, { jobId }) : []) {
    const r = rows.get(u.itemId) || { itemId: u.itemId, name: u.name, unit: u.unit, qty: 0, costCents: 0, lastDate: '' };
    r.qty = Math.round((r.qty + u.qty) * 1000) / 1000; r.costCents += u.cents; if (u.date > r.lastDate) r.lastDate = u.date;
    rows.set(u.itemId, r);
  }
  return [...rows.values()].filter((r) => r.qty || r.costCents).sort((a, b) => b.costCents - a.costCents || a.name.localeCompare(b.name));
}

// ---- jobs -----------------------------------------------------------------------------------------------

/** What one job used: a row per part with quantity, price range and cost, biggest cost first. */
export function jobParts(jobId, { bills = [], history = [], items = [], vendors = [] } = {}) {
  const rows = new Map();
  const index = partIndex({ items, vendors });
  for (const p of collectPurchases({ bills, history, items, vendors, index, jobId })) {
    const r = rows.get(p.key) || { key: p.key, itemId: p.itemId, name: index.byId.get(p.itemId)?.name || p.name, partNo: p.partNo, purchases: [] };
    r.purchases.push(p); rows.set(p.key, r);
  }
  return [...rows.values()].map((r) => {
    const s = summarizePart(r.purchases);
    return { ...r, unit: s.unit, qty: s.qty, low: s.low, high: s.high, average: s.average, costCents: s.spentCents, lastDate: s.last?.date || '', suppliers: s.suppliers.length };
  }).sort((a, b) => b.costCents - a.costCents || a.name.localeCompare(b.name));
}

/**
 * A job's purchase totals: materials (from the lines), other bill lines, and the job's share of each
 * bill's tax as printed. Tax is shared by the lines' amounts, never worked out from a rate. What was taken
 * off the shelf for the job (shelfCents, before tax) counts as its cost, and comes off stock and shop.
 */
export function jobTotals(jobId, sources = {}) {
  return totalsByJob(sources, jobId).get(jobId) || finish(newTotals());
}

const newTotals = () => ({ materialCents: 0, otherCents: 0, taxCents: 0, shelfCents: 0, bills: 0, lines: 0, taxes: {} });
const finish = (t) => { t.totalCents = t.materialCents + t.shelfCents + t.otherCents + t.taxCents; return t; };

/** jobId -> totals in one pass over the bills; with `only`, just that job's. */
function totalsByJob({ bills = [], history = [], stockMoves = [], items = [] } = {}, only) {
  const jobs = new Map();
  const of = (id) => { if (!jobs.has(id)) jobs.set(id, newTotals()); return jobs.get(id); };
  for (const b of bills) {
    if (!b || !['open', 'paid'].includes(b.status)) continue;
    const lines = (b.lines || []).filter(Boolean);
    const all = lines.reduce((s, l) => s + num(l.amountCents), 0);
    const parts = new Map(); // jobId -> its share of this bill, before tax
    for (const l of lines) {
      const id = l.jobId || b.jobId || null, c = num(l.amountCents);
      if (only !== undefined && id !== only) continue;
      const t = of(id);
      if (!parts.has(id)) t.bills++;
      parts.set(id, (parts.get(id) || 0) + c);
      t.lines++;
      if (!l.costType || l.costType === 'material') t.materialCents += c; else t.otherCents += c;
    }
    for (const [id, part] of parts) {
      const t = of(id);
      for (const x of b.taxes || []) { const c = all ? Math.round((num(x.cents) * part) / all) : 0; t.taxCents += c; t.taxes[x.id || 'Tax'] = (t.taxes[x.id || 'Tax'] || 0) + c; }
    }
  }
  for (const h of history) {
    for (const r of h?.rows || []) {
      if (r?.jobId === undefined || (only !== undefined && r.jobId !== only)) continue;
      const t = of(r.jobId); t.materialCents += num(r.amountCents); t.lines++;
    }
  }
  let taken = 0;
  for (const [id, cents] of shelfByJob({ stockMoves, items })) { taken += cents; if (only === undefined || only === id) of(id).shelfCents = cents; }
  // Stock that was there before the invoices were is used too: stock and shop never goes below nothing.
  const stock = jobs.get(null);
  if (stock && taken) stock.shelfCents = -Math.max(0, Math.min(taken, stock.materialCents));
  for (const t of jobs.values()) finish(t);
  return jobs;
}

/** Jobs with purchases: [{ jobId, ...totals }], biggest first. jobId null is stock and shop. */
export function jobsWithParts(sources) {
  return [...totalsByJob(sources)].filter(([jobId, t]) => (jobId ? t.lines || t.shelfCents : t.bills)).map(([jobId, t]) => ({ jobId, ...t })).sort((a, b) => b.totalCents - a.totalCents);
}

/**
 * One line across several jobs: `shares` [{ qty, jobId }] must add up to the line's quantity. The
 * amounts add up to the line's exactly (the last cent goes to the largest shares first).
 */
export function splitLine(line, shares) {
  const total = num(line.qty);
  const sum = shares.reduce((s, x) => s + num(x.qty), 0);
  if (!total || shares.some((x) => !num(x.qty) || Math.sign(num(x.qty)) !== Math.sign(total))) throw new Error('Each share needs a quantity.');
  if (Math.abs(sum - total) > 1e-6) throw new Error(`The shares add up to ${Math.round(sum * 1000) / 1000}, not ${total}.`);
  const cents = Math.round(num(line.amountCents));
  const raw = shares.map((x) => (cents * num(x.qty)) / total);
  const out = raw.map((x) => Math.trunc(x));
  let left = cents - out.reduce((s, x) => s + x, 0);
  const order = raw.map((x, i) => [Math.abs(x - Math.trunc(x)), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i);
  for (let k = 0; left; k = (k + 1) % order.length) { out[order[k]] += Math.sign(left); left -= Math.sign(left); }
  return shares.map((x, i) => ({ ...line, qty: num(x.qty), jobId: x.jobId || null, amountCents: out[i], unitCents: Math.round(out[i] / num(x.qty)), ...shelfShare(line, x, total) }));
}

/** The shelf part of a split line: what goes to a job is off the shelf, the rest keeps its share. */
function shelfShare(line, share, total) {
  if (!line.shelf) return {};
  if (share.jobId) return { shelf: null };
  return { shelf: { ...line.shelf, qty: Math.round((num(line.shelf.qty) * num(share.qty) * 1000) / total) / 1000 } };
}

// ---- imported history ------------------------------------------------------------------------------------

export const HISTORY_ROWS_PER_RECORD = 200;
/** Rows of an imported list -> priceHistory records (200 rows each), all sharing `batchId` so an import can be undone. */
export function historyRecords(rows, { batchId, file = '', at }) {
  const out = [];
  for (let i = 0; i < rows.length; i += HISTORY_ROWS_PER_RECORD) out.push({ batchId, file: String(file).slice(0, 200), importedAt: at, part: out.length + 1, rows: rows.slice(i, i + HISTORY_ROWS_PER_RECORD) });
  return out;
}

// ---- exports ---------------------------------------------------------------------------------------------

export const PART_CSV = ['Part', 'SKU', 'Part numbers', 'Unit', 'Last price', 'Previous price', 'Change %', 'Lowest', 'Highest', 'Average', 'Last bought', 'Last supplier', 'Times bought', 'Quantity', 'Total spent'];
const d4 = (n) => (n == null ? '' : Number(n.toFixed(4)));
export const partCsvRow = (p, vendorNames = new Map()) => [p.name, p.item?.sku || '', p.partNos.join(' / '), unitLabel(p.unit), d4(p.last?.price), d4(p.previous?.price), p.changePct ?? '', d4(p.low), d4(p.high), d4(p.average), p.last?.date || '', vendorNames.get(p.last?.vendorId) || p.last?.supplier || '', p.count, p.qty, (p.spentCents / 100).toFixed(2)];
export const PURCHASE_CSV = ['Date', 'Supplier', 'Invoice', 'Part number', 'Description', 'Quantity', 'Unit', 'Price', 'Amount', 'Job'];
export const purchaseCsvRow = (p, { vendorNames = new Map(), jobNames = new Map() } = {}) => [p.date, vendorNames.get(p.vendorId) || p.supplier || '', p.number, p.partNo || '', p.name, p.qty, unitLabel(p.unit), d4(p.dollars), (p.amountCents / 100).toFixed(2), jobNames.get(p.jobId) || ''];
