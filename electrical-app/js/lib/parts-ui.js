// Parts & prices, shared by its screens (docs/modules/parts.md): the records they work from, names,
// pickers (a job, a price-book item), small badges, and adding or linking a part.
import { api } from '../session.js';
import { isOpenJob, jobLabel, rankJobs } from './job-focus.js';
import { pickJobSheet } from './day-timeline.js';
import { FEATURE_PLAN } from '../plans.js';
import { vendorName } from './purchasing.js';
import { STOCK, withPoMemory } from './parts-review.js';
import { buildParts, convertPrice, fmtUnitPrice, normPart, suggestItems, supplierFamily, unitCost, unitLabel, withSupplierPart } from './parts.js';

export const SI = '/api/v1/supplier-invoices';
export const SM = '/api/v1/supplier-mail';
export const partHref = (key) => `#/parts/item/${encodeURIComponent(key)}`;
export const billHref = (id) => `#/parts/bills/${encodeURIComponent(id)}`;
export const jobHref = (id) => `#/parts/jobs/${encodeURIComponent(id || 'none')}`;

export function ensurePartsStyles() {
  for (const css of ['parts', 'purchasing']) {
    if (document.querySelector(`link[href$="css/${css}.css"]`)) continue;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `css/${css}.css` }));
  }
}

/** Signed in to a company (the demo and a device that never signed in have no server to read files). */
export const online = (ctx) => Boolean(ctx.auth?.synced);
/** Does the plan (with anything HQ added) have this feature? Everything is open in the demo. */
export function planHas(ctx, feature) {
  const ent = ctx.auth?.synced ? ctx.app?.session?.me?.entitlements : null;
  return !ent || !Object.hasOwn(FEATURE_PLAN, feature) || (ent.features || []).includes(feature);
}
export const canEdit = (ctx) => ctx.auth.can('invoices');

export const vendorNames = (store) => new Map(store.list('vendors').map((v) => [v.id, vendorName(v)]));
export const jobNames = (store) => new Map(store.list('jobs').map((j) => [j.id, jobLabel(j)]));
export const NO_JOB = 'Stock and shop';

/** What every price is worked out from. The bills' attached pages are left out: they are big and not needed. */
const read = (store) => ({ bills: store.list('bills', null, { omit: ['receipt'] }), history: store.list('priceHistory'), items: store.list('items'), vendors: store.list('vendors') });

// Kept until one of those records changes, so moving between these screens doesn't work out years of
// invoices again each time. Read only: everyone gets the same lists, so sort a copy.
let kept = { key: null };
function keptFor(store) {
  const key = store.revision('bills', 'priceHistory', 'items', 'vendors');
  if (kept.key !== key) {
    const src = read(store);
    for (const list of Object.values(src)) Object.freeze(list);
    kept = { key, src: Object.freeze(src), parts: new Map() };
  }
  return kept;
}
export const sources = (store) => keptFor(store).src;
/** Every part with its prices; `all` adds price-book items never bought. */
export function partsOf(ctx, { all = false } = {}) {
  const k = keptFor(ctx.store), today = ctx.ui.today(), id = `${today}:${all}`;
  if (!k.parts.has(id)) k.parts.set(id, Object.freeze(buildParts({ ...k.src, today, all })));
  return k.parts.get(id);
}

/** Pull what the server just wrote (a filed bill). Offline, the next sync brings it. */
export async function pull(ctx) {
  try { await (ctx.app?.sync || globalThis.kelbe?.sync)?.syncNow?.(); } catch { /* next cycle */ }
}

const setupCache = { at: 0, value: null };
/** AI accounts, folder keys and remembered columns (GET setup), kept for a minute. */
export async function setup(fresh = false) {
  if (fresh || !setupCache.value || Date.now() - setupCache.at > 60_000) { setupCache.value = await api.get(`${SI}/setup`); setupCache.at = Date.now(); }
  return setupCache.value;
}
export const forgetSetup = () => { setupCache.value = null; };

// ---- small pieces ---------------------------------------------------------------------------------

export const pctText = (n) => `${Math.abs(n) >= 10 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1).replace(/\.0$/, '')}%`;
/** "Up 12%" (red), "Down 4%" (green), or null when the price held. */
export function changeBadge(ui, pct, { min = 0.5 } = {}) {
  if (pct == null || Math.abs(pct) < min) return null;
  return ui.badge(`${pct > 0 ? 'Up' : 'Down'} ${pctText(pct)}`, pct > 0 ? 'danger' : 'success');
}
export const priceText = (dollars, unit) => (dollars == null ? '—' : `${fmtUnitPrice(dollars)}${unit ? ` / ${unitLabel(unit)}` : ''}`);
export const shortDate = (ui, d) => (d ? ui.fmtDate(d, d.slice(0, 4) === ui.today().slice(0, 4) ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }) : 'No date');
/** "24 ft", or just "24" when the unit is one of something or nobody printed it. */
export const qtyUnit = (n, unit) => (unit && unitLabel(unit) !== 'each' ? `${qtyText(n)} ${unitLabel(unit)}` : qtyText(n));
/** Both ends of a range, each with its year when they are not in the same one. */
export const dateRange = (ui, a, b) => { const o = { month: 'short', day: 'numeric', year: 'numeric' }; return a === b ? shortDate(ui, a) : a.slice(0, 4) === b.slice(0, 4) ? `${shortDate(ui, a)} to ${shortDate(ui, b)}` : `${ui.fmtDate(a, o)} to ${ui.fmtDate(b, o)}`; };
export const qtyText = (n) => (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });

/** A list that shows `step` rows at a time, so a price book of thousands opens at once. */
export function pagedList(ui, rows, render, { step = 60, header, footer, className } = {}) {
  const host = ui.h('div');
  let shown = step;
  const draw = () => {
    ui.clear(host).append(ui.listGroup({ header, footer, className }, rows.slice(0, shown).map(render),
      rows.length > shown ? ui.listRow({ title: `Show ${Math.min(step, rows.length - shown)} more`, subtitle: `${rows.length - shown} left`, icon: 'chevron-down', tone: 'gray', chevron: false, onClick: () => { shown += step; draw(); } }) : null));
  };
  draw();
  return host;
}

/** A sheet with a search field over a long list. search(q) -> [{ id, title, subtitle, icon, tone, badge, header }]. */
export function searchSheet(ui, { title, subtitle, placeholder = 'Search', search, emptyText = 'Try another word.' }) {
  const { h } = ui;
  return new Promise((resolve) => {
    let picked = null;
    const list = h('div');
    const paint = (q = '') => {
      const groups = [];
      for (const it of search(q.trim())) {
        if (!groups.length || it.header) groups.push({ header: it.header, rows: [] });
        groups.at(-1).rows.push(it);
      }
      ui.clear(list);
      if (!groups.length) { list.append(ui.empty({ compact: true, icon: 'search', title: 'Nothing matches', text: emptyText })); return; }
      for (const g of groups) list.append(ui.listGroup({ header: g.header || undefined }, g.rows.map((it) => ui.listRow({ icon: it.icon, tone: it.tone, title: it.title, subtitle: it.subtitle, badge: it.badge, multiline: true, chevron: false, dataset: { pick: String(it.id) }, onClick: () => { picked = it.id; sheet.close(); } }))));
    };
    paint();
    const sheet = ui.openSheet({
      title, subtitle, detent: 'large', body: h('div', { class: 'stack' }, ui.searchField({ placeholder, onInput: paint }), list),
      initialFocus: globalThis.matchMedia?.('(pointer: coarse)').matches ? null : 'input[type=search]', onClose: () => resolve(picked),
    });
    sheet.el?.classList?.add('pt-grouped');
  });
}

/** Pick a job: open ones first, finished ones found by typing. Resolves an id, '' for none, null when closed. */
export function pickJob(ctx, { title = 'Which job?', subtitle, current = null, noneLabel = NO_JOB, noneSub = 'Not for one job', also = null } = {}) {
  const all = ctx.store.list('jobs', (j) => j.status !== 'cancelled' || j.id === current);
  const jobs = [...rankJobs(all.filter(isOpenJob)), ...all.filter((j) => !isOpenJob(j)).sort((a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true }))];
  return pickJobSheet(ctx, { title, subtitle, jobs, current, noneLabel, noneSub, also });
}
/** The job for one line. Resolves '' for the invoice's own job, STOCK for stock on an invoice that has a job, else a job id; null when closed. */
export function pickLineJob(ctx, { invoiceJobId = null, current = null, title, subtitle } = {}) {
  const whole = invoiceJobId ? ctx.store.get('jobs', invoiceJobId) : null;
  return pickJob(ctx, { title, subtitle, current: current || '', ...(whole ? { noneLabel: 'Same as the invoice', noneSub: jobLabel(whole), also: { id: STOCK, title: NO_JOB } } : {}) });
}

/** An invoice's job suggestions, with the job earlier invoices with the same PO went to. */
export function suggestionsFor(ctx, inv) {
  const { store } = ctx;
  const known = (id) => store.get('jobs', id);
  return withPoMemory(inv.suggestions, inv.po, store.list('bills', (b) => b.source?.po, { omit: ['receipt'] }).filter((b) => b.id !== inv.billId), (id) => { const j = known(id); return Boolean(j && isOpenJob(j)); }).filter((x) => known(x.jobId));
}

// ---- the price book --------------------------------------------------------------------------------

const roundsBadly = (dollars) => { const c = Math.round(dollars * 100); return dollars > 0 && Math.abs(c / 100 - dollars) / dollars > 0.02; };

/** The fields of a new price-book item for a bought line. */
export function itemFromLine(ctx, line, vendorId) {
  const { store, ui } = ctx;
  const c = unitCost(line);
  const cost = c ? Math.round(c.dollars * 100) : 0;
  const markup = Number(store.settings().markupPct) || 0;
  const v = store.get('vendors', vendorId);
  return {
    sku: String(line.mfrNo || line.partNo || '').slice(0, 60), name: String(line.description || line.partNo || 'Item').slice(0, 200), category: 'Material', unit: c?.unit ? unitLabel(c.unit) : 'each',
    costCents: cost, priceCents: Math.round(cost * (1 + markup / 100)), labourHours: 0, lastCostUpdate: ui.today(),
    ...(line.upc ? { barcode: String(line.upc) } : {}),
    supplierParts: line.partNo ? withSupplierPart({}, { supplier: v ? supplierFamily(v) : line.family || 'unknown', vendorId: vendorId || null, partNo: line.partNo, uom: line.uom || null }) : [],
  };
}

/** Add a bought part to the price book after a look at the details. onDone(item). */
export function addItemSheet(ctx, line, vendorId, onDone) {
  const { store, ui } = ctx;
  const f = itemFromLine(ctx, line, vendorId), c = unitCost(line);
  const cats = [...new Set(store.list('items').map((i) => i.category).filter(Boolean))].sort().slice(0, 60);
  ui.formSheet({
    title: 'Add to price book', submitLabel: 'Add',
    fields: [
      { label: 'Name', name: 'name', value: f.name, required: true, span: true },
      { label: 'SKU', name: 'sku', value: f.sku, hint: 'The maker’s number matches it at every supplier' },
      { label: 'Category', name: 'category', type: 'select', value: cats.includes('Material') ? 'Material' : cats[0] || 'Material', options: cats.length ? cats : ['Material'] },
      { label: `Your cost (${f.unit})`, name: 'costCents', type: 'money', value: f.costCents, hint: c && roundsBadly(c.dollars) ? `You paid ${fmtUnitPrice(c.dollars)}. The price book keeps whole cents.` : 'From this invoice' },
      { label: 'Sell price', name: 'priceCents', type: 'money', value: f.priceCents },
    ],
    onSubmit: (v) => {
      if (!String(v.name || '').trim()) { ui.toast('Give it a name', 'error'); return false; }
      const item = store.add('items', { ...f, ...v, name: v.name.trim(), sku: String(v.sku || '').trim() });
      ui.toast('Added to the price book', 'success'); onDone?.(item);
    },
  });
}

/** Say a supplier's number is this price-book item: every past and future purchase of it joins. */
export function linkNumber(ctx, itemId, { vendorId, supplier, partNo, uom }) {
  const { store } = ctx;
  const item = store.get('items', itemId);
  if (!item || !normPart(partNo)) return item;
  const v = store.get('vendors', vendorId);
  const fam = v ? supplierFamily(v) : supplier ? supplierFamily({ id: `name:${normPart(supplier).slice(0, 40)}`, name: supplier }) : 'unknown';
  return store.update('items', itemId, { supplierParts: withSupplierPart(item, { supplier: fam, vendorId: vendorId || null, partNo, uom: uom || null }) }, { summary: `${item.name}: ${partNo} linked` });
}

/** Which price-book item is this? Suggestions first, then a search. Resolves an id, '__new', '' to unlink, or null. */
export function pickItem(ctx, line, { current = null, exclude = null, allowNew = true, title = 'Which price-book item?' } = {}) {
  const items = ctx.store.list('items', (i) => !i.mergedInto && i.id !== exclude);
  const sug = suggestItems(line, items);
  const row = (i, extra = {}) => ({ id: i.id, title: i.name, subtitle: [i.sku, i.category].filter(Boolean).join(' · '), icon: 'box', tone: 'blue', ...extra });
  return searchSheet(ctx.ui, {
    title, subtitle: [line.partNo, line.description].filter(Boolean).join(' · '), placeholder: 'Name or SKU',
    search: (q) => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const out = [];
      if (!q) {
        if (allowNew) out.push({ id: '__new', title: 'Add it as a new item', subtitle: 'With the cost on this invoice', icon: 'plus', tone: 'green' });
        if (current) out.push({ id: '', title: 'Not this item', subtitle: 'Take the link off this line', icon: 'x', tone: 'gray' });
        sug.forEach((s, n) => out.push(row(s.item, { header: n ? null : 'Looks like', badge: s.score >= 0.75 ? ctx.ui.badge('Close match', 'success') : null })));
      }
      const seen = new Set(q ? [] : sug.map((s) => s.item.id));
      items.filter((i) => !seen.has(i.id) && words.every((w) => `${i.name} ${i.sku || ''} ${i.category || ''}`.toLowerCase().includes(w))).slice(0, 50).forEach((i, n) => out.push(row(i, { header: n || q ? null : 'Price book' })));
      return out;
    },
  });
}

/** Offer the last paid price as the item's cost. Nothing changes the price book without this tap. */
export async function updateCost(ctx, part) {
  const { store, ui } = ctx;
  const it = part.item;
  if (!it || !part.last) return false;
  const inBook = convertPrice(part.last.price, part.unit, null);
  const cents = Math.round(inBook * 100);
  const ok = await ui.confirmDialog(`${it.name}: cost ${ui.fmtMoney(it.costCents || 0)} becomes ${ui.fmtMoney(cents)} per ${it.unit || unitLabel(part.unit)}. Quotes and invoices already made don’t change.${roundsBadly(inBook) ? ` You paid ${fmtUnitPrice(inBook)}; the price book keeps whole cents.` : ''}`, { title: 'Update price book cost?', okLabel: 'Update cost', danger: false });
  if (!ok) return false;
  store.update('items', it.id, { costCents: cents, lastCostUpdate: ui.today() }, { summary: `${it.name}: cost from the last invoice` });
  ui.toast('Cost updated', 'success');
  return true;
}
