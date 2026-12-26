// Shelf stock, shared by its screens (docs/modules/shelf.md): taking, bringing back and counting (through
// the server when there is a signal, on the device when there isn't), the take sheet, picking an item and
// reading a label. Costs show only to people who may see them; the server never sends them to anybody else.
import { api, isUnreachable } from '../session.js';
import { jobLabel, noteJobUse } from './job-focus.js';
import { online, pickJob, pull, qtyText, searchSheet } from './parts-ui.js';
import { openScanner, resolveScan } from './scanner.js';
import { codeKey, isStocked, itemByCode, itemPath, mainPlace, readLabel, shelfMatches, shelfRows, spotLabel, spotOf, wantQty } from './shelf.js';
import { onHandTotal } from './stock-counts.js';
import { toolByCode, toolPath } from './toolbox.js';

export function ensureShelfStyles() {
  for (const css of ['fielddocs', 'inventory-labels', 'parts', 'shelf']) {
    if (document.querySelector(`link[href$="css/${css}.css"]`)) continue;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `css/${css}.css` }));
  }
}

export const canTake = (ctx) => !ctx.readOnly && (ctx.auth.can('inventory') || ctx.auth.can('jobs'));
export const canCount = (ctx) => !ctx.readOnly && ctx.auth.can('inventory');
/** "8", "8 ft": a quantity in the item's own unit. */
export const amount = (n, item) => { const u = String(item?.unit || '').trim(); return u && !['ea', 'each', 'pc', 'pcs'].includes(u.toLowerCase()) ? `${qtyText(n)} ${u}` : qtyText(n); };
export const places = (store) => store.list('locations').sort((a, b) => (a.kind === 'shop' ? 0 : 1) - (b.kind === 'shop' ? 0 : 1) || String(a.name || '').localeCompare(String(b.name || '')));
export const placeName = (store, id) => store.get('locations', id)?.name || 'A place that was removed';
const r3 = (n) => Math.round(n * 1000) / 1000;

// ---- changing the shelf ----------------------------------------------------------------------------------

const NO_SIGNAL = 'This needs a signal. Try again when you have one.';
/** Send it to the server and bring back what changed. `local` does it here: in the demo, or with no signal when this person's own changes may touch stock. */
async function change(ctx, send, local) {
  if (online(ctx)) {
    try { const out = await send(); await pull(ctx); return out; } catch (e) {
      if (!isUnreachable(e)) throw e;
      if (!canCount(ctx)) throw new Error(NO_SIGNAL);
    }
  }
  return local(await import('../modules/inventory.js'));
}

/**
 * Take things off the shelf: { items: [{ itemId, qty }], jobId | shop | toLocationId, fromLocationId?, note? }.
 * Asks before going below what is there. Resolves the moves ([{ itemId, name, qty, left, total, short }]), or null.
 */
export async function takeItems(ctx, body) {
  const { store, ui } = ctx;
  const send = (force) => change(ctx, () => api.post('/api/v1/shelf/take', { ...body, ...(force ? { force } : {}) }), (inv) => {
    const main = mainPlace(store.list('locations'));
    const from = (it, qty) => body.fromLocationId || (main && (Number(it.stock?.[main.id]) || 0) >= qty ? main.id : Object.entries(it.stock || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || main?.id);
    const rows = body.items.map((x) => { const item = store.get('items', x.itemId); return { ...x, item, from: item ? from(item, x.qty) : null }; }).filter((x) => x.item);
    if (rows.some((x) => !x.from)) throw new Error('Add a place to keep stock first.');
    const short = rows.map((x) => ({ itemId: x.itemId, name: x.item.name || '', have: r3(Number(x.item.stock?.[x.from]) || 0), want: x.qty })).filter((s) => s.have < s.want);
    if (short.length && !force) throw Object.assign(new Error('Not enough'), { code: 'not_enough', details: { short } });
    const moves = [];
    for (const x of rows) {
      const { error, move } = inv.applyMove(store, { type: body.toLocationId ? 'transfer' : 'use', itemId: x.itemId, qty: x.qty, fromLocationId: x.from, toLocationId: body.toLocationId || null, jobId: body.jobId || null, date: ui.today(), note: body.note || '', ...(body.shop ? { use: 'own-use', ownUseReason: 'shop' } : {}) });
      if (error) throw new Error(error);
      const now = store.get('items', x.itemId), total = r3(onHandTotal(now));
      moves.push({ id: move.id, itemId: x.itemId, name: now.name || '', qty: x.qty, left: r3(Number(now.stock?.[x.from]) || 0), total, short: total <= 0 || (now.reorderPoint > 0 && total < now.reorderPoint) });
    }
    return { moves };
  });
  try { return (await send(false)).moves; } catch (e) {
    if (e.code !== 'not_enough') { ui.toast(e.message, 'error', 5000); return null; }
    const short = e.details?.short || [];
    const ok = await ui.confirmDialog(`${short.map((s) => `${s.name}: the shelf says ${qtyText(s.have)}, you are taking ${qtyText(s.want)}`).join('. ')}. If they are in your hand the count was off, so take them anyway and count that shelf when you can.`, { title: 'More than the shelf says', okLabel: 'Take anyway', danger: false });
    if (!ok) return null;
    try { return (await send(true)).moves; } catch (e2) { ui.toast(e2.message, 'error', 5000); return null; }
  }
}

/** Put some of a take back on the shelf. */
export async function bringBack(ctx, move, qty) {
  const { store, ui } = ctx;
  try {
    await change(ctx, () => api.post(`/api/v1/shelf/back/${encodeURIComponent(move.id)}`, { qty }), () => {
      const it = store.get('items', move.itemId);
      if (!it) throw new Error('This item is no longer in the price book.');
      store.update('items', it.id, { stock: { ...(it.stock || {}), [move.fromLocationId]: r3((Number(it.stock?.[move.fromLocationId]) || 0) + qty) } }, { summary: `stock ${it.name}` });
      store.add('stockMoves', { itemId: it.id, fromLocationId: null, toLocationId: move.fromLocationId, jobId: move.jobId || null, qty, date: ui.today(), reversesId: move.id, note: 'Brought back', ...(move.use ? { use: move.use } : {}), ...(move.ownUseReason ? { ownUseReason: move.ownUseReason } : {}) });
    });
    ui.toast('Back on the shelf', 'success');
    return true;
  } catch (e) { ui.toast(e.message, 'error', 5000); return false; }
}

/** Say how many are really there: [{ itemId, qty, spot? }] at one place. */
export async function countItems(ctx, items, locationId = null) {
  const { store, ui } = ctx;
  try {
    await change(ctx, () => api.post('/api/v1/shelf/count', { items, ...(locationId ? { locationId } : {}) }), () => {
      const place = locationId ? store.get('locations', locationId) : mainPlace(store.list('locations')) || store.add('locations', { name: 'Shop', kind: 'shop' });
      for (const x of items) {
        const it = store.get('items', x.itemId);
        if (!it) continue;
        const have = r3(Number(it.stock?.[place.id]) || 0), diff = r3(x.qty - have);
        if (diff) store.add('stockMoves', { itemId: it.id, qty: Math.abs(diff), use: 'adjust', jobId: null, date: ui.today(), fromLocationId: diff < 0 ? place.id : null, toLocationId: diff > 0 ? place.id : null, note: `Counted ${x.qty}, expected ${have}` });
        store.update('items', it.id, { stock: { ...(it.stock || {}), [place.id]: x.qty }, ...(x.spot !== undefined ? { spots: { ...(it.spots || {}), [place.id]: x.spot } } : {}) }, { summary: `count ${it.name}` });
      }
    });
    return true;
  } catch (e) { ui.toast(e.message, 'error', 5000); return false; }
}

// ---- the shopping list ---------------------------------------------------------------------------------------

/** Write something down to buy: an item, or just words. An item already on the list gets the larger quantity. */
export function addToList(ctx, { itemId = null, name = '', qty = null, note = '' }) {
  const { store, auth } = ctx;
  const item = itemId ? store.get('items', itemId) : null;
  const n = Number(qty) > 0 ? Number(qty) : item ? wantQty(item) : 1;
  const was = item ? store.list('shopList', (s) => s.itemId === item.id && (s.status || 'need') === 'need')[0] : null;
  if (was) return store.update('shopList', was.id, { qty: Math.max(Number(was.qty) || 0, n), ...(note ? { note } : {}) });
  const who = auth.who();
  return store.add('shopList', { itemId: item?.id || null, name: (item?.name || name).slice(0, 200), qty: n, unit: item?.unit || '', note, status: 'need', by: who.id, byName: String(who.name || '').slice(0, 80) });
}

// ---- small pieces ----------------------------------------------------------------------------------------------

/** − 2 +: a quantity made for thumbs and gloves. onChange(n) with a number above `min`. */
export function stepper(ui, value, onChange, { min = 0, label = 'How many', step = 1 } = {}) {
  const { h } = ui;
  const input = h('input', { type: 'text', inputmode: 'decimal', class: 'input shf-qty', value: qtyText(value).replace(/,/g, ''), 'aria-label': label, autocomplete: 'off' });
  const read = () => { const n = Number(String(input.value).replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
  const set = (n) => { input.value = String(r3(Math.max(min, n))); input.removeAttribute('aria-invalid'); onChange(r3(Math.max(min, n))); };
  input.addEventListener('input', () => { const n = read(); const bad = !(n >= min); input.toggleAttribute('aria-invalid', bad); if (!bad) onChange(r3(n)); });
  input.addEventListener('focus', () => input.select());
  const b = (icon, d, text) => h('button', { type: 'button', class: 'shf-step', 'aria-label': `${text}: ${label}`, onClick: () => { ui.haptic('selection'); set((read() || 0) + d); } }, ui.icon(icon, 20));
  const el = h('span', { class: 'shf-stepper' }, b('minus', -step, 'One less'), input, b('plus', step, 'One more'));
  el.set = set;
  return el;
}

/** Find an item: what is on the shelf first, the whole price book by typing. Resolves an id, `also.id`, or null. */
export function pickShelfItem(ctx, { title = 'Which item?', exclude = [], also = null } = {}) {
  const { store, ui } = ctx;
  const no = new Set(exclude), items = store.list('items', (i) => !i.mergedInto && !no.has(i.id));
  const rows = shelfRows({ items, all: true }).sort((a, b) => Number(isStocked(b.item)) - Number(isStocked(a.item)) || String(a.item.name || '').localeCompare(String(b.item.name || ''), undefined, { numeric: true }));
  return searchSheet(ui, { title, placeholder: 'Name, number, or aisle and row', emptyText: 'Nothing in the price book matches. Try another word.', search: (q) => [
    ...(also ? [{ ...also, title: q && also.withText ? also.withText(q) : also.title, id: q && also.withText ? `${also.id}:${q}` : also.id }] : []),
    ...rows.filter((r) => shelfMatches(r, q)).slice(0, 60).map((r, n) => ({ id: r.item.id, title: r.item.name || 'Item', subtitle: [isStocked(r.item) ? `${amount(r.total, r.item)} on the shelf` : 'Not kept on the shelf', spotLabel(r.spot)].filter(Boolean).join(' · '), icon: 'box', tone: isStocked(r.item) ? 'blue' : 'gray', header: also && !n ? 'Items' : null })),
  ] });
}

/** What a scanned code is: { item } | { location } | { tool } | null. */
export function readCode(store, code) {
  const items = store.list('items'), label = readLabel(code);
  if (label?.toolId) { const tool = store.get('tools', label.toolId); return tool ? { tool } : null; }
  if (label?.locationId) { const location = store.get('locations', label.locationId); return location ? { location } : null; }
  const item = itemByCode(code, items);
  if (item) return { item };
  const old = resolveScan(code, items, { locations: store.list('locations') });
  if (old?.kind === 'location') return { location: old.location };
  if (old) return { item: old };
  const tool = toolByCode(code, store.list('tools', null, { omit: ['photos'] }));
  return tool ? { tool } : null;
}

/** A code nobody knows yet: say which item it is, and the next scan finds it. Resolves the item or null. */
export async function teachCode(ctx, code) {
  const { store, ui } = ctx;
  const clean = String(code || '').trim();
  if (!canCount(ctx) || /^https?:/i.test(clean) || clean.length < 4 || clean.length > 60) { ui.toast('Nothing here has that code', 'warning', 3000); return null; }
  const id = await pickShelfItem(ctx, { title: `New code ${clean}`, also: { id: '__new', title: 'Add a new item with this code', icon: 'plus', tone: 'green' } });
  if (!id) return null;
  if (id === '__new') return new Promise((resolve) => { newItemSheet(ctx, { barcode: clean, onDone: resolve, onCancel: () => resolve(null) }); });
  const item = store.get('items', id);
  const known = [item.barcode, ...(item.barcodes || [])].some((b) => b && codeKey(b) === codeKey(clean));
  if (!known) store.update('items', id, item.barcode ? { barcodes: [...(item.barcodes || []), clean].slice(-20) } : { barcode: clean }, { summary: `${item.name}: barcode` });
  ui.toast(`Saved: that code is ${item.name}`, 'success', 3000);
  return store.get('items', id);
}

/** Scan, then go to what it is (an item, a place or a tool). */
export function scanAnything(ctx) {
  const { store, ui, nav } = ctx;
  openScanner(ui, { title: 'Scan a label or barcode', hint: 'A Fishtape label, or the barcode on the box.', onCode: async (code) => {
    const hit = readCode(store, code);
    if (hit?.item) { nav(itemPath(hit.item.id)); return; }
    if (hit?.location) { nav(`#/shelf?place=${encodeURIComponent(hit.location.id)}`); return; }
    if (hit?.tool && ctx.on('toolbox')) { nav(toolPath(hit.tool.id)); return; }
    const item = await teachCode(ctx, code);
    if (item) nav(itemPath(item.id));
  } });
}

/** The three boxes of a spot. */
export const spotFields = (spot) => [
  { label: 'Aisle', name: 'aisle', value: spot?.aisle || '', placeholder: '2' },
  { label: 'Row', name: 'row', value: spot?.row || '', placeholder: '2' },
  { label: 'Bin', name: 'bin', value: spot?.bin || '', placeholder: 'A' },
];

/** Something for the shelf that didn't come from an invoice in here. */
export function newItemSheet(ctx, { name = '', barcode = '', onDone, onCancel } = {}) {
  const { store, ui, auth } = ctx;
  let made = null;
  const main = mainPlace(store.list('locations'));
  const sheet = ui.openSheet({ title: 'New item', subtitle: 'For things that didn’t come in on an invoice here', detent: 'large', body: ui.h('form', { class: 'stack fd-sheet', onSubmit: (e) => { e.preventDefault(); save(); } },
    ui.formGrid([
      { label: 'Name', name: 'name', value: name, required: true, span: true, placeholder: '1/2 in. lock nut' },
      { label: 'On the shelf now', name: 'qty', type: 'number', min: '0', step: 'any', value: '' },
      { label: 'Counted by', name: 'unit', value: 'each', placeholder: 'each, ft, box' },
      ...spotFields(null),
      { label: 'Order when below', name: 'reorderPoint', type: 'number', min: '0', step: 'any', value: '', hint: 'It goes on the shopping list by itself' },
      ...(auth.seesMoney() ? [{ label: 'Cost of one', name: 'costCents', type: 'money', value: '' }] : []),
      { label: 'Barcode', name: 'barcode', value: barcode, hint: 'On the box, if it has one' },
    ]), ui.h('button', { type: 'submit', hidden: true })),
  actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }), ui.button('Add', { variant: 'primary', onClick: () => save() })],
  onClose: () => { if (made) onDone?.(made); else onCancel?.(); } });
  async function save() {
    const form = sheet.el.querySelector('form');
    if (!form.reportValidity()) return;
    const v = ui.readForm(form), cost = v.costCents || 0, spot = { aisle: v.aisle, row: v.row, bin: v.bin };
    const item = store.add('items', { name: v.name.trim().slice(0, 200), unit: (v.unit || 'each').trim().slice(0, 20), category: 'Material', sku: '', costCents: cost, priceCents: Math.round(cost * (1 + (Number(store.settings().markupPct) || 0) / 100)), labourHours: 0, reorderPoint: v.reorderPoint || 0, maxStock: 0, barcode: v.barcode.trim() || null, stock: {}, ...(main && Object.values(spot).some(Boolean) ? { spots: { [main.id]: spot } } : {}) });
    made = item;
    // The item has to reach the server before its count can.
    if (online(ctx)) await pull(ctx);
    await countItems(ctx, [{ itemId: item.id, qty: v.qty || 0, ...(Object.values(spot).some(Boolean) ? { spot } : {}) }]);
    ui.toast(`${item.name} is on the shelf`, 'success');
    sheet.close();
  }
  return sheet;
}

// ---- taking things -------------------------------------------------------------------------------------------------

/**
 * Take several things for one job: { items: [{ itemId, qty }], jobId, fromLocationId }. Scan or add more
 * as you go. After it, anything that ran low is offered for the shopping list.
 */
export function takeSheet(ctx, { items = [], jobId = undefined, fromLocationId = null, onDone } = {}) {
  const { store, ui } = ctx;
  const { h } = ui;
  const basket = new Map(items.map((x) => [x.itemId, x.qty || 1]));
  const all = places(store);
  let where = jobId ? { jobId } : null, note = '', busy = false;
  const list = h('div'), to = h('div');
  const go = ui.button('Take', { variant: 'primary', icon: 'check', onClick: () => take() });
  const label = () => { const n = basket.size; go.disabled = busy || !n || !where; go.lastChild.textContent = !n ? 'Pick an item' : !where ? 'Pick where it goes' : `Take ${n === 1 ? amount([...basket.values()][0], store.get('items', [...basket.keys()][0])) : `${n} items`}`; };
  const have = (it) => (fromLocationId ? Number(it.stock?.[fromLocationId]) || 0 : onHandTotal(it));
  const drawList = () => {
    ui.clear(list).append(ui.listGroup({ header: 'What are you taking?' },
      [...basket].map(([id, qty]) => {
        const it = store.get('items', id);
        if (!it) return null;
        const sub = h('span', null), say = (n) => { const left = r3(have(it) - n); sub.textContent = [spotLabel(spotOf(it, fromLocationId || mainPlace(all)?.id)), left < 0 ? `the shelf says ${amount(have(it), it)}` : `${amount(left, it)} left after`].filter(Boolean).join(' · '); sub.classList.toggle('shf-warn', left < 0); };
        say(qty);
        return ui.listRow({ icon: 'box', tone: 'blue', title: it.name || 'Item', subtitle: sub, multiline: true, chevron: false, dataset: { take: id },
          accessory: h('span', { class: 'shf-take' }, stepper(ui, qty, (n) => { basket.set(id, n); say(n); label(); }, { min: 0, label: it.name || 'How many' }),
            h('button', { type: 'button', class: 'shf-x', 'aria-label': `Leave out ${it.name || 'this'}`, onClick: () => { basket.delete(id); drawList(); } }, ui.icon('x', 18))) });
      }),
      ui.listRow({ icon: 'plus', tone: 'green', title: basket.size ? 'Add another item' : 'Pick an item', chevron: false, dataset: { takeAdd: '1' }, onClick: async () => { const id = await pickShelfItem(ctx, { exclude: [...basket.keys()] }); if (id) { basket.set(id, 1); drawList(); } } }),
      ui.listRow({ icon: 'qr', tone: 'purple', title: 'Scan items', subtitle: 'Each scan adds one', chevron: false, onClick: () => openScanner(ui, { title: 'Scan what you take', continuous: true, hint: 'Each scan adds one. Close this when you have them all.', onCode: (code) => {
        const hit = readCode(store, code);
        if (!hit?.item) { ui.toast('Nothing on the shelf has that code', 'warning', 2500); return; }
        basket.set(hit.item.id, r3((basket.get(hit.item.id) || 0) + 1)); drawList(); ui.haptic('success'); ui.toast(`${qtyText(basket.get(hit.item.id))} × ${hit.item.name}`, 'success', 1500);
      } }) })));
    label();
  };
  const drawTo = () => {
    const job = where?.jobId ? store.get('jobs', where.jobId) : null;
    const text = job ? jobLabel(job) : where?.shop ? 'Shop use' : where?.toLocationId ? `Move to ${placeName(store, where.toLocationId)}` : 'Pick a job';
    ui.clear(to).append(ui.listGroup({ header: 'Where is it going?' }, ui.listRow({ icon: job || !where ? 'briefcase' : where.shop ? 'home' : 'truck', tone: where ? 'orange' : 'gray', title: text, subtitle: where?.shop ? 'Used up in the shop, not for a job' : job?.address || (where ? null : 'A job, the shop itself or a van'), value: where ? 'Change' : '', dataset: { takeTo: '1' }, onClick: pickWhere })));
    label();
  };
  async function pickWhere() {
    const id = await pickPlace(ctx, { current: where?.jobId || (where?.shop ? '__shop' : ''), from: fromLocationId || mainPlace(all)?.id });
    if (!id) return;
    where = id;
    drawTo();
  }
  async function take() {
    const rows = [...basket].filter(([, n]) => n > 0).map(([itemId, qty]) => ({ itemId, qty }));
    if (!rows.length || !where || busy) return;
    busy = true; label();
    const moves = await takeItems(ctx, { items: rows, ...where, ...(fromLocationId ? { fromLocationId } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
    busy = false; label();
    if (!moves) return;
    if (where.jobId) noteJobUse(where.jobId);
    sheet.close();
    const job = where.jobId ? store.get('jobs', where.jobId) : null;
    ui.toast(`${moves.length === 1 ? `${qtyText(moves[0].qty)} × ${moves[0].name}` : `${moves.length} items`} ${job ? `to ${jobLabel(job)}` : where.shop ? 'for the shop' : `to ${placeName(store, where.toLocationId)}`}`, 'success', 3500);
    onDone?.(moves);
    if (!where.toLocationId) lowSheet(ctx, moves);
  }
  const noteBox = h('input', { class: 'input', placeholder: 'Note, if you want one', 'aria-label': 'Note', maxlength: 300 });
  noteBox.addEventListener('input', () => { note = noteBox.value; });
  const sheet = ui.openSheet({ title: 'Take off the shelf', detent: 'large', body: h('div', { class: 'stack' }, list, to, noteBox), actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }), go] });
  sheet.el?.classList?.add('pt-grouped');
  drawList(); drawTo();
  return sheet;
}

/** Where something goes: { jobId } | { shop: true } | { toLocationId }, or null. A manager can start a job from here. */
export async function pickPlace(ctx, { current = '', from = null, title = 'Where is it going?', shop = true, move = true } = {}) {
  const { store, ui, auth } = ctx;
  const id = await pickJob(ctx, { title, current, allowNone: false, also: [
    auth.isManager() ? { id: '__new', title: 'New job', subtitle: 'Such as “Repairs”, for small things', icon: 'plus', tone: 'green' } : null,
    shop ? { id: '__shop', title: 'Shop use', subtitle: 'Used up in the shop, not for a job', icon: 'home' } : null,
    ...(move ? places(store).filter((l) => l.id !== from).slice(0, 12).map((l) => ({ id: `to:${l.id}`, title: `Move to ${l.name || 'another place'}`, subtitle: 'Stays in stock', icon: l.kind === 'van' ? 'truck' : 'map-pin', tone: 'blue' })) : []),
  ] });
  if (!id) return null;
  if (id === '__shop') return { shop: true };
  if (id.startsWith('to:')) return { toLocationId: id.slice(3) };
  if (id !== '__new') return { jobId: id };
  const name = await ui.promptDialog('What is the job called?', { title: 'New job', okLabel: 'Add job' });
  if (!name?.trim()) return null;
  const job = store.add('jobs', { number: store.nextNumber('job'), title: name.trim().slice(0, 200), status: 'in-progress', clientId: null, address: '', crewIds: [], notes: '', estimateId: null, changeOrders: [] });
  if (online(ctx)) await pull(ctx);
  ui.toast(`${jobLabel(job)} added`, 'success');
  return { jobId: job.id };
}

/** After taking: what ran low, on the list already (it has a minimum) or one tap from it. */
function lowSheet(ctx, moves) {
  const { store, ui } = ctx;
  const { h } = ui;
  const low = moves.filter((m) => m.short).map((m) => ({ ...m, item: store.get('items', m.itemId) })).filter((m) => m.item);
  if (!low.length) return;
  const listed = (m) => m.item.reorderPoint > 0 || store.list('shopList', (s) => s.itemId === m.itemId && s.status !== 'done').length > 0;
  const host = h('div');
  const draw = () => ui.clear(host).append(ui.listGroup({ footer: 'Things with an “order when below” number go on the list by themselves.' }, low.map((m) => ui.listRow({ icon: 'box', tone: m.total <= 0 ? 'red' : 'orange', title: m.name, subtitle: m.total > 0 ? `${amount(m.total, m.item)} left` : 'None left', chevron: false, multiline: true, dataset: { low: m.itemId },
    accessory: listed(m) ? ui.badge('On the shopping list', 'success') : ui.button('Add to list', { size: 'sm', onClick: () => { addToList(ctx, { itemId: m.itemId, qty: Math.max(m.qty, 1) }); draw(); } }) }))));
  draw();
  const s = ui.openSheet({ title: low.length === 1 ? 'Running low' : `${low.length} things are running low`, body: host, actions: [ui.button('Done', { variant: 'primary', onClick: () => s.close() })] });
  s.el?.classList?.add('pt-grouped');
}
