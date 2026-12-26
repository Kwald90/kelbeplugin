// Shelf stock (#/shelf, docs/modules/shelf.md): what is in the shop, on which aisle and row, what it is
// worth, what to buy next, and what was taken for which job. It fills itself from supplier invoices.
//   #/shelf[?place=:id]     on the shelf          #/shelf/list    the shopping list
//   #/shelf/taken           what was taken        #/shelf/item/:id   one item
//   #/shelf/labels[?id=]    print QR labels
// Everybody with jobs may look and take; counting and details need inventory. Crew never see a cost.
import { jobLabel } from '../lib/job-focus.js';
import { labelsPage, tagSheet } from '../lib/labels-ui.js';
import { printNode } from '../lib/doc-view.js';
import { newPurchaseOrder, purchasingAllowed } from '../lib/purchasing.js';
import { billHref, online, pagedList, partsOf, qtyText, shortDate, vendorNames } from '../lib/parts-ui.js';
import { convertPrice, fmtUnitPrice } from '../lib/parts.js';
import { bySupplier, cleanSpot, compareSpots, isBrought, isShort, isStocked, isTaken, itemPath, mainPlace, perItemUnit, shelfMatches, shelfRows, shelfWorth, shoppingRows, shoppingText, spotLabel, spotOf, spotShort, stillOut, unitKey } from '../lib/shelf.js';
import { addToList, amount, bringBack, canCount, canTake, countItems, ensureShelfStyles, newItemSheet, pickShelfItem, placeName, places, scanAnything, spotFields, stepper, takeSheet } from '../lib/shelf-ui.js';
import { itemUnitCents, onHandTotal } from '../lib/stock-counts.js';

const TABS = [{ id: 'shelf', label: 'On the shelf', href: '#/shelf' }, { id: 'list', label: 'Shopping list', href: '#/shelf/list' }, { id: 'taken', label: 'Taken', href: '#/shelf/taken' }];
const overlay = () => document.querySelector('.sheet, .dialog');
const moneyOf = (ui, cents) => (Math.abs(cents - Math.round(cents)) > 0.005 ? fmtUnitPrice(cents / 100) : ui.fmtMoney(cents));

export default {
  id: 'shelf',
  title: 'Shelf stock',
  icon: 'layers',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    ensureShelfStyles();
    const [section, id] = ctx.params;
    if (section === 'item' && id) return renderItem(root, ctx, decodeURIComponent(id));
    if (section === 'place' && id) { ctx.nav(`#/shelf?place=${encodeURIComponent(decodeURIComponent(id))}`); return undefined; }
    if (section === 'labels') return renderLabels(root, ctx);
    return renderHome(root, ctx, section === 'list' || section === 'taken' ? section : 'shelf');
  },
};

/** Redraw when stock changes, but never under an open sheet. */
function keepCurrent(store, colls, draw) {
  let dirty = false, t = null;
  const later = () => { clearTimeout(t); t = setTimeout(() => { if (overlay()) dirty = true; else draw(); }, 120); };
  const offs = colls.map((c) => store.on(c, later));
  const obs = new MutationObserver(() => { if (dirty && !overlay()) { dirty = false; draw(); } });
  obs.observe(document.body, { childList: true });
  return () => { clearTimeout(t); offs.forEach((f) => f()); obs.disconnect(); };
}

function renderHome(root, ctx, tab) {
  const { ui, nav, store } = ctx;
  const { h } = ui;
  const view = { shelf: shelfView, list: listView, taken: takenView }[tab](ctx);
  const tabs = ui.segmented(TABS, tab, (t) => nav(TABS.find((x) => x.id === t).href), { label: 'Shelf stock', className: 'mx-seg shf-tabs' });
  const count = h('span', { class: 'segment-count' });
  tabs.querySelector('[data-id="list"]').append(count);
  const recount = () => { const n = shoppingRows({ shopList: store.list('shopList'), items: store.list('items') }).filter((r) => r.status === 'need').length; count.textContent = n ? String(n) : ''; count.hidden = !n; };
  recount();
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(recount, 120); };
  const offs = ['shopList', 'items'].map((c) => store.on(c, later));
  root.append(ui.page({ title: 'Shelf stock', subtitle: 'What is in the shop, where it is, and what to buy', className: 'shf-page', search: view.search,
    trailing: [tab === 'shelf' ? ui.navButton({ icon: 'more', label: 'More', onClick: () => moreSheet(ctx) }) : null].filter(Boolean) },
  tabs, h('div', { class: 'shf-view' }, view.el), view.bar));
  return () => { clearTimeout(t); offs.forEach((f) => f()); view.off?.(); };
}

/** Everything that isn't done every day. */
function moreSheet(ctx) {
  const { ui, store, auth, nav } = ctx;
  const { h } = ui;
  const go = (f) => () => { s.close(); f(); };
  const auto = ctx.on('parts') && auth.can('invoices');
  const box = h('input', { type: 'checkbox', checked: Boolean(store.settings().parts?.shelf), 'aria-label': 'Put new invoices on the shelf' });
  box.addEventListener('change', () => { const st = store.settings(); store.update('settings', 'settings', { parts: { ...(st.parts || {}), shelf: box.checked } }); ui.toast(box.checked ? 'New invoices go on the shelf by themselves' : 'You choose on each invoice', 'success'); });
  const s = ui.openSheet({ title: 'Shelf stock', body: h('div', { class: 'stack' },
    auto ? ui.listGroup({ footer: 'Items you don’t put on a job go on the shelf when you file the invoice. You can still switch it off on any one of them.' }, ui.listRow({ icon: 'box', tone: 'green', title: 'Put new invoices on the shelf', accessory: box, chevron: false })) : null,
    ui.listGroup({},
      canCount(ctx) ? ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add an item by hand', subtitle: 'Stock you had before, with no invoice here', onClick: go(() => newItemSheet(ctx, { onDone: (i) => nav(itemPath(i.id)) })) }) : null,
      canCount(ctx) ? ui.listRow({ icon: 'check', tone: 'teal', title: 'Count the shelf', subtitle: 'Walk the aisles and set what is really there', onClick: go(() => countWalk(ctx)) }) : null,
      ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print labels', subtitle: 'QR stickers for items and shelves', onClick: go(() => nav('#/shelf/labels')) }),
      canCount(ctx) ? ui.listRow({ icon: 'map-pin', tone: 'orange', title: 'Places', subtitle: places(store).map((l) => l.name).slice(0, 4).join(', ') || 'The shop, vans, a sea can', onClick: go(() => placesSheet(ctx)) }) : null)) });
  s.el?.classList?.add('pt-grouped');
}

function placesSheet(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const host = h('div');
  const edit = async (l) => { const name = await ui.promptDialog('Name', { title: l ? 'Rename place' : 'New place', value: l?.name || '', okLabel: l ? 'Save' : 'Add' }); if (!name?.trim()) return; if (l) store.update('locations', l.id, { name: name.trim().slice(0, 80) }); else store.add('locations', { name: name.trim().slice(0, 80), kind: /van|truck|trailer/i.test(name) ? 'van' : store.list('locations').length ? 'bin' : 'shop' }); draw(); };
  const draw = () => ui.clear(host).append(ui.listGroup({ footer: 'Aisle, row and bin are set on each item. Add a place only for somewhere else, like a van or a second building.' }, places(store).map((l) => ui.listRow({ icon: l.kind === 'van' ? 'truck' : 'map-pin', tone: 'orange', title: l.name || 'Place', onClick: () => edit(l) })), ui.listRow({ icon: 'plus', tone: 'green', title: 'Add a place', chevron: false, onClick: () => edit(null) })));
  draw();
  const s = ui.openSheet({ title: 'Places', body: host, actions: [ui.button('Done', { variant: 'primary', onClick: () => s.close() })] });
  s.el?.classList?.add('pt-grouped');
}

// ---- on the shelf -----------------------------------------------------------------------------------------

let sortBy = 'spot';
function shelfView(ctx) {
  const { ui, store, auth, query } = ctx;
  const { h } = ui;
  const el = h('div'), money = auth.seesMoney();
  let q = query.q || '', show = 'all', place = query.place && store.get('locations', query.place) ? query.place : '';
  const draw = () => {
    const all = shelfRows({ items: store.list('items'), locationId: place || null });
    ui.clear(el);
    if (!all.length && !place) { el.append(firstRun(ctx)); return; }
    const low = all.filter((r) => r.short), out = all.filter((r) => r.out && !r.short);
    const rows = all.filter((r) => shelfMatches(r, q) && (show === 'all' || (show === 'low' ? r.short || r.out : !cleanSpot(r.spot))));
    const lost = all.filter((r) => !cleanSpot(r.spot)).length;
    el.append(ui.statusCard({ tone: low.length || out.length ? 'warning' : 'success', icon: 'layers', eyebrow: place ? placeName(store, place) : 'In stock', title: money ? ui.fmtMoney(shelfWorth(all)) : `${all.length} item${all.length === 1 ? '' : 's'}`,
      meta: [money ? `${all.length} item${all.length === 1 ? '' : 's'}, at what you paid before tax` : null, low.length ? `${low.length} low` : null, out.length ? `${out.length} ran out` : null].filter(Boolean).join(' · ') || 'Nothing is low', dataset: { shelfWorth: money ? String(shelfWorth(all)) : '' } }));
    const spots = places(store);
    if (spots.length > 1) {
      const pick = h('select', { class: 'mx-inline', 'aria-label': 'Which place' }, [['', 'Everywhere'], ...spots.map((l) => [l.id, l.name || 'Place'])].map(([v, l]) => h('option', { value: v, selected: v === place }, l)));
      pick.addEventListener('change', () => { place = pick.value; history.replaceState(null, '', place ? `#/shelf?place=${encodeURIComponent(place)}` : '#/shelf'); draw(); });
      el.append(ui.listGroup({}, ui.listRow({ icon: 'map-pin', tone: 'orange', title: 'Place', accessory: pick, chevron: false })));
    }
    const sort = h('select', { class: 'mx-inline', 'aria-label': 'Sort by' }, [['spot', 'Aisle and row'], ['name', 'Name'], ...(money ? [['worth', 'Worth the most']] : [])].map(([v, l]) => h('option', { value: v, selected: v === sortBy }, l)));
    sort.addEventListener('change', () => { sortBy = sort.value; draw(); });
    el.append(h('div', { class: 'pt-head-row' }, ui.segmented([{ id: 'all', label: 'All' }, { id: 'low', label: 'Low', count: low.length + out.length }, ...(lost && lost < all.length ? [{ id: 'nospot', label: 'No spot', count: lost }] : [])], show, (v) => { show = v; draw(); }, { label: 'Which items', className: 'fd-seg shf-seg' }), sort));
    if (!rows.length) { el.append(ui.empty({ compact: true, icon: q ? 'search' : 'check', title: q ? 'Nothing matches' : 'Nothing here', text: q ? 'Try a name, a part number, or a spot like 2-2-A.' : 'Nothing is low right now.' })); return; }
    const name = (a, b) => String(a.item.name || '').localeCompare(String(b.item.name || ''), undefined, { numeric: true });
    rows.sort(sortBy === 'worth' ? (a, b) => b.worthCents - a.worthCents || name(a, b) : sortBy === 'spot' ? (a, b) => compareSpots(a.spot, b.spot) || name(a, b) : name);
    const row = (r, withSpot) => ui.listRow({ icon: 'box', tone: r.out ? 'red' : r.short ? 'orange' : 'blue', title: r.item.name || 'Item', multiline: true, href: itemPath(r.item.id), dataset: { shelf: r.item.id },
      subtitle: [withSpot ? spotLabel(r.spot) : r.spot?.bin ? `Bin ${r.spot.bin}` : null, money && r.unitCents ? `${moneyOf(ui, r.unitCents)} each` : null, r.short ? `order below ${amount(r.item.reorderPoint, r.item)}` : null].filter(Boolean).join(' · ') || null,
      value: h('span', { class: 'shf-count num' }, amount(r.qty, r.item)), badge: r.out ? ui.badge('Out', 'danger') : r.short ? ui.badge('Low', 'warning') : null,
      swipe: [canTake(ctx) ? { label: 'Take', icon: 'minus', tone: 'accent', onClick: () => takeSheet(ctx, { items: [{ itemId: r.item.id, qty: 1 }], fromLocationId: place || null }) } : null, ctx.readOnly ? null : { label: 'To buy', icon: 'plus', tone: 'neutral', onClick: () => { addToList(ctx, { itemId: r.item.id }); ui.toast(`${r.item.name} is on the shopping list`, 'success'); } }].filter(Boolean) });
    if (sortBy !== 'spot') { el.append(pagedList(ui, rows, (r) => row(r, true))); return; }
    const groups = new Map();
    for (const r of rows) { const s = cleanSpot(r.spot), k = s ? spotLabel({ aisle: s.aisle, row: s.row }) || 'Bins' : 'No spot yet'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    for (const [k, list] of groups) el.append(pagedList(ui, list, (r) => row(r, false), { header: k, footer: k === 'No spot yet' && canCount(ctx) ? 'Open one to say which aisle, row and bin it is in.' : null }));
  };
  draw();
  return { el, search: ui.searchField({ placeholder: 'Name, part number, or 2-2-A', label: 'Search the shelf', value: q, onInput: (v) => { q = v; draw(); } }), off: keepCurrent(store, ['items', 'locations', 'settings'], draw),
    bar: canTake(ctx) ? ui.actionBar({ label: 'Take items', icon: 'minus', onClick: () => takeSheet(ctx, { fromLocationId: place || null }), dataset: { primary: 'take' } }, { label: 'Scan', icon: 'qr', onClick: () => scanAnything(ctx) }) : null };
}

function firstRun(ctx) {
  const { ui, auth, nav } = ctx;
  const inv = ctx.on('parts') && auth.can('invoices');
  return ui.h('div', null, ui.empty({ icon: 'layers', title: 'Nothing on the shelf yet', text: inv ? 'File a supplier invoice and say it goes on the shelf: every item lands here with its cost. Take some for a job and the cost moves to that job.' : 'Items show here when an invoice is filed on the shelf, or when somebody counts what is there.',
    action: inv ? ui.button('Add an invoice', { variant: 'primary', icon: 'receipt', href: '#/parts' }) : canCount(ctx) ? ui.button('Add an item', { variant: 'primary', icon: 'plus', onClick: () => newItemSheet(ctx, { onDone: (i) => nav(itemPath(i.id)) }) }) : null }),
  canCount(ctx) && inv ? ui.listGroup({ footer: 'For what you had in the shop before.' }, ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add an item by hand', onClick: () => newItemSheet(ctx, { onDone: (i) => nav(itemPath(i.id)) }) })) : null);
}

/** Count by walking: one item a row in aisle order, each saved as it is typed in. */
function countWalk(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  let place = mainPlace(store.list('locations'))?.id || null;
  const said = new Map(), host = h('div');
  const go = ui.button('Save the count', { variant: 'primary', icon: 'check', onClick: save });
  const label = () => { go.disabled = !said.size; go.lastChild.textContent = said.size ? `Save ${said.size} counted` : 'Nothing counted yet'; };
  const draw = (q = '') => {
    const rows = shelfRows({ items: store.list('items'), locationId: place }).filter((r) => shelfMatches(r, q)).sort((a, b) => compareSpots(a.spot, b.spot) || String(a.item.name).localeCompare(String(b.item.name)));
    ui.clear(host).append(rows.length ? pagedList(ui, rows, (r) => ui.listRow({ title: r.item.name || 'Item', subtitle: [spotLabel(r.spot), `the shelf says ${amount(r.qty, r.item)}`].filter(Boolean).join(' · '), multiline: true, chevron: false, dataset: { count: r.item.id },
      accessory: stepper(ui, said.get(r.item.id) ?? r.qty, (n) => { said.set(r.item.id, n); label(); }, { label: `${r.item.name}: how many` }) }), { step: 40 }) : ui.empty({ compact: true, icon: 'search', title: 'Nothing matches' }));
  };
  async function save() {
    go.disabled = true;
    const ok = await countItems(ctx, [...said].slice(0, 200).map(([itemId, qty]) => ({ itemId, qty })), place);
    if (!ok) { label(); return; }
    ui.toast(`${said.size} counted`, 'success'); s.close();
  }
  const spots = places(store);
  const pick = h('select', { class: 'mx-inline', 'aria-label': 'Which place' }, spots.map((l) => h('option', { value: l.id, selected: l.id === place }, l.name)));
  pick.addEventListener('change', () => { place = pick.value; said.clear(); draw(); label(); });
  const s = ui.openSheet({ title: 'Count the shelf', subtitle: 'Change only what is wrong', detent: 'large', body: h('div', { class: 'stack' }, spots.length > 1 ? ui.listGroup({}, ui.listRow({ title: 'Place', accessory: pick, chevron: false })) : null, ui.searchField({ placeholder: 'Name, or 2-2-A', onInput: draw }), host), actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), go] });
  s.el?.classList?.add('pt-grouped');
  draw(); label();
}

// ---- one item -------------------------------------------------------------------------------------------------

function renderItem(root, ctx, id) {
  const { ui, store, auth } = ctx;
  const { h } = ui;
  const wrap = h('div'), money = auth.seesMoney();
  root.append(wrap);
  const back = { href: '#/shelf', label: 'Shelf' };
  const draw = () => {
    let it = store.get('items', id);
    if (it?.mergedInto && store.get('items', it.mergedInto)) it = store.get('items', it.mergedInto);
    ui.clear(wrap);
    if (!it) { wrap.append(ui.page({ title: 'Not found', back }, ui.empty({ icon: 'box', title: 'This item is gone', text: 'It may have been deleted from the price book.', action: ui.button('Shelf stock', { href: '#/shelf' }) }))); return; }
    const total = onHandTotal(it), unit = itemUnitCents(it), main = mainPlace(store.list('locations')), spots = [...new Set([...(main ? [main.id] : []), ...Object.keys(it.stock || {}), ...Object.keys(it.spots || {})])].filter((x) => store.get('locations', x));
    const best = spots.map((x) => spotOf(it, x)).find(Boolean), low = isShort(it);
    const listed = shoppingRows({ shopList: store.list('shopList'), items: [it] }).find((r) => r.itemId === it.id);
    const moves = store.list('stockMoves', (m) => m.itemId === it.id).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    wrap.append(ui.page({ title: it.name || 'Item', subtitle: [it.sku, it.category].filter(Boolean).join(' · ') || null, back, className: 'shf-item is-reading', actions: [canCount(ctx) ? ui.button('Edit', { icon: 'pencil', onClick: () => editItem(ctx, it) }) : null].filter(Boolean), trailing: [canCount(ctx) ? ui.navButton({ text: 'Edit', label: 'Edit', onClick: () => editItem(ctx, it) }) : null].filter(Boolean) },
      ui.statusCard({ tone: total <= 0 ? 'danger' : low ? 'warning' : 'success', icon: 'box', eyebrow: best ? spotLabel(best) : 'On the shelf', title: `${amount(total, it)}${total <= 0 ? ', none left' : low ? ', running low' : ' on the shelf'}`, dataset: { onHand: String(total) },
        meta: [money && unit ? `${moneyOf(ui, unit)} each before tax, ${ui.fmtMoney(Math.max(0, Math.round(total * unit)))} in all` : null, it.reorderPoint > 0 ? `order below ${amount(it.reorderPoint, it)}` : null].filter(Boolean).join(' · ') || null }),
      ui.listGroup({}, listed ? ui.listRow({ icon: 'check', tone: 'green', title: listed.status === 'ordered' ? 'Bought or on order' : 'On the shopping list', subtitle: `${amount(listed.qty, it)}${listed.auto ? ', because it is low' : ''}`, href: '#/shelf/list' })
        : ctx.readOnly ? null : ui.listRow({ icon: 'plus', tone: 'green', title: 'Add to the shopping list', chevron: false, dataset: { addList: '1' }, onClick: () => { addToList(ctx, { itemId: it.id }); ui.toast('On the shopping list', 'success'); draw(); } })),
      spots.length ? ui.listGroup({ header: spots.length > 1 ? 'Where' : 'Where it is', footer: canCount(ctx) ? 'Tap to set the aisle, row and bin, or to fix the count.' : null }, spots.map((x) => ui.listRow({ icon: 'map-pin', tone: 'orange', title: spotLabel(spotOf(it, x)) || (canCount(ctx) ? 'Say which aisle and row' : 'No spot yet'), subtitle: placeName(store, x), value: amount(Number(it.stock?.[x]) || 0, it), dataset: { spot: x }, onClick: canCount(ctx) ? () => spotSheet(ctx, it, x) : null }))) : null,
      moves.length ? pagedList(ui, moves, (m) => moveRow(ctx, m, it, { withItem: false }), { header: 'What happened', step: 15 }) : null,
      ui.listGroup({ header: 'Label' }, ui.listRow({ icon: 'qr', tone: 'purple', title: 'Print its label', href: `#/shelf/labels?id=${encodeURIComponent(it.id)}` }), ui.listRow({ icon: 'phone', tone: 'purple', title: 'Put it on an NFC tag', onClick: () => tagSheet(ctx, { path: itemPath(it.id), name: it.name || 'Item' }) })),
      ctx.on('parts') && auth.can('invoices') ? ui.listGroup({}, ui.listRow({ icon: 'dollar', tone: 'blue', title: 'Prices paid for it', href: `#/parts/item/${encodeURIComponent(`item:${it.id}`)}` })) : null,
      canTake(ctx) ? ui.actionBar({ label: 'Take some', icon: 'minus', onClick: () => takeSheet(ctx, { items: [{ itemId: it.id, qty: 1 }] }), dataset: { primary: 'take' } }) : null));
  };
  draw();
  return keepCurrent(store, ['items', 'stockMoves', 'shopList', 'locations'], draw);
}

/** One line of history: came in, taken, brought back, moved or counted. */
function moveRow(ctx, m, item, { withItem = true } = {}) {
  const { ui, store, auth } = ctx;
  const job = m.jobId ? store.get('jobs', m.jobId) : null, where = m.jobId ? (job ? jobLabel(job) : 'a job that was removed') : 'shop use';
  const taken = isTaken(m), brought = isBrought(m), in_ = !m.fromLocationId;
  const what = m.use === 'adjust' ? 'Counted' : m.fromLocationId && m.toLocationId ? `Moved to ${placeName(store, m.toLocationId)}` : taken ? `Taken for ${where}` : brought ? `Brought back from ${where}` : m.billId ? m.note || 'From an invoice' : in_ ? 'Came in' : 'Taken off';
  const out = taken ? stillOut(m, store.list('stockMoves', (x) => x.reversesId === m.id)) : 0;
  const link = m.billId && auth.can('invoices') && ctx.on('parts') ? billHref(m.billId) : null;
  return ui.listRow({ icon: taken ? 'minus' : m.use === 'adjust' ? 'check' : m.fromLocationId && m.toLocationId ? 'truck' : in_ ? 'plus' : 'minus', tone: taken ? 'orange' : in_ ? 'green' : 'gray', title: withItem ? item?.name || 'An item that was removed' : what, multiline: true, dataset: { move: m.id },
    subtitle: [withItem ? what : null, shortDate(ui, m.date), m.by, taken && out < m.qty ? (out > 0 ? `${qtyText(m.qty - out)} brought back` : 'all brought back') : null, !m.billId && !brought ? m.note : null].filter(Boolean).join(' · '), value: `${m.fromLocationId && m.toLocationId ? '' : in_ ? '+' : '−'}${amount(m.qty, item)}`,
    href: link, onClick: !link && taken && out > 0 && canTake(ctx) ? () => backSheet(ctx, m, item, out, where) : null });
}

function backSheet(ctx, m, item, out, where) {
  const { ui } = ctx;
  let n = out;
  const s = ui.openSheet({ title: 'Bring some back?', subtitle: `${item?.name || 'Item'}, taken for ${where}`, body: ui.listGroup({ footer: `Up to ${amount(out, item)}. It goes back on the shelf and comes off ${m.jobId ? 'the job' : 'shop use'}, at what it cost.` }, ui.listRow({ title: 'How many', chevron: false, accessory: stepper(ui, out, (v) => { n = v; go.disabled = !(v > 0 && v <= out); }, { min: 0 }) })), actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() })] });
  const go = ui.button('Put it back', { variant: 'primary', icon: 'undo', onClick: async () => { go.disabled = true; if (await bringBack(ctx, m, n)) s.close(); else go.disabled = false; } });
  s.el.querySelector('.sheet-foot').append(go);
  s.el.classList.add('pt-grouped');
}

/** The aisle, row and bin, and how many are really there. */
function spotSheet(ctx, it, placeId) {
  const { ui, store } = ctx;
  const have = Number(it.stock?.[placeId]) || 0;
  ui.formSheet({ title: it.name || 'Item', submitLabel: 'Save', fields: [...spotFields(spotOf(it, placeId)), { label: `How many are there${it.unit ? ` (${it.unit})` : ''}`, name: 'qty', type: 'number', min: '0', step: 'any', value: have, hint: `The shelf says ${amount(have, it)}` }],
    onSubmit: (v) => {
      const spot = cleanSpot(v), next = v.qty ?? have;
      if (next === have) { store.update('items', it.id, { spots: { ...(it.spots || {}), [placeId]: spot } }, { summary: `${it.name}: ${spotLabel(spot) || 'no spot'}` }); ui.toast('Saved', 'success'); return; }
      countItems(ctx, [{ itemId: it.id, qty: next, spot }], placeId).then((ok) => ok && ui.toast('Counted', 'success'));
    } });
}

function editItem(ctx, it) {
  const { ui, store } = ctx;
  const names = [...vendorNames(store)].sort((a, b) => a[1].localeCompare(b[1]));
  ui.formSheet({ title: it.name || 'Item', submitLabel: 'Save', fields: [
    { label: 'Name', name: 'name', value: it.name, required: true, span: true },
    { label: 'Order when below', name: 'reorderPoint', type: 'number', min: '0', step: 'any', value: it.reorderPoint || '', hint: 'It goes on the shopping list by itself' },
    { label: 'Buy back up to', name: 'maxStock', type: 'number', min: '0', step: 'any', value: it.maxStock || '', hint: 'Blank: back to the number on the left' },
    { label: 'Barcode', name: 'barcode', value: it.barcode || '', hint: 'On the box. Scanning an unknown one asks which item it is.' },
    { label: 'Usual supplier', name: 'preferredVendorId', type: 'select', value: it.preferredVendorId || '', options: [{ value: '', label: 'Whoever sold it last' }, ...names.map(([value, label]) => ({ value, label }))] },
  ], onSubmit: (v) => {
    if (!v.name.trim()) { ui.toast('Give it a name', 'error'); return false; }
    store.update('items', it.id, { name: v.name.trim(), reorderPoint: v.reorderPoint || 0, maxStock: v.maxStock || 0, barcode: v.barcode.trim() || null, preferredVendorId: v.preferredVendorId || null });
    ui.toast('Saved', 'success');
    return true;
  } });
}

// ---- the shopping list --------------------------------------------------------------------------------------------

/** What each thing cost last time, and who sold it: { vendorId, dollars } in the item's own unit. Office only. */
function lastPrices(ctx) {
  if (!ctx.auth.can('invoices') || !ctx.auth.seesMoney()) return () => null;
  const by = new Map(partsOf(ctx).filter((p) => p.itemId && p.last?.price > 0).map((p) => [p.itemId, p]));
  return (row) => {
    const p = row.itemId ? by.get(row.itemId) : null;
    if (!p) return null;
    const pack = perItemUnit(p.last.price, p.unit, row.item);
    return { vendorId: p.last.vendorId || null, dollars: pack !== p.last.price ? pack : convertPrice(p.last.price, p.unit, unitKey(row.item?.unit)) ?? p.last.price };
  };
}

function listView(ctx) {
  const { ui, store, auth, nav } = ctx;
  const { h } = ui;
  const el = h('div'), manager = auth.isManager(), canPo = manager && purchasingAllowed({ canInvoices: auth.can('invoices'), settings: store.settings(), entitlements: online(ctx) ? ctx.app?.session?.me?.entitlements : null });
  const rowsNow = () => shoppingRows({ shopList: store.list('shopList'), items: store.list('items') });
  const groupsNow = () => bySupplier(rowsNow().filter((r) => r.status === 'need'), { names: vendorNames(store), priceOf: lastPrices(ctx) });
  const stamp = () => new Date().toISOString();
  /** Ticked off: words are done; an item is on its way until it reaches the shelf. */
  const tick = (r) => {
    if (!r.itemId || !manager) store.update('shopList', r.id, { status: 'done', doneAt: stamp(), doneBy: store.actorId || null });
    else markOrdered(r);
    ui.haptic('success'); draw();
  };
  const markOrdered = (r, poId = null) => {
    const patch = { status: 'ordered', orderedAt: stamp(), ...(poId ? { poId } : {}) };
    if (r.id) store.update('shopList', r.id, { ...patch, qty: r.qty });
    else store.add('shopList', { itemId: r.itemId, name: r.name.slice(0, 200), qty: r.qty, unit: r.unit, vendorId: r.vendorId || null, note: '', by: auth.who().id, byName: String(auth.who().name || '').slice(0, 80), ...patch });
  };
  const draw = () => {
    const rows = rowsNow(), groups = groupsNow(), coming = rows.filter((r) => r.status === 'ordered');
    ui.clear(el);
    if (!rows.length) {
      el.append(ui.empty({ icon: 'check', title: 'Nothing to buy', text: 'Things land here by themselves when they drop below their “order when below” number, or when somebody writes them down.', action: ctx.readOnly ? null : ui.button('Add something', { variant: 'primary', icon: 'plus', onClick: add }) }));
      return;
    }
    const cents = groups.reduce((s, g) => s + g.cents, 0), n = groups.reduce((s, g) => s + g.rows.length, 0), blind = groups.reduce((s, g) => s + g.unpriced, 0);
    el.append(ui.statusCard({ tone: n ? 'info' : 'success', icon: 'list', eyebrow: 'Shopping list', title: n ? `${n} thing${n === 1 ? '' : 's'} to buy` : 'Everything is on its way', dataset: { toBuy: String(n) }, meta: cents ? `About ${ui.fmtMoney(cents)} at the last prices${blind ? `, without ${blind} never bought here` : ''}` : coming.length ? `${coming.length} on the way` : null }));
    for (const g of groups) {
      el.append(ui.listGroup({ header: g.name || (groups.length > 1 ? 'Any supplier' : 'To buy'), footer: g.cents && groups.length > 1 ? `About ${ui.fmtMoney(g.cents)}` : null }, g.rows.map((r) => {
        const box = h('input', { type: 'checkbox', class: 'shf-tick', 'aria-label': `Got ${r.name}` });
        box.addEventListener('change', () => tick(r));
        const can = !ctx.readOnly && (manager || r.id);
        return h('div', { class: 'shf-buy', role: 'listitem', dataset: { buy: r.itemId || r.id } }, can ? h('label', { class: 'pt-tick' }, box) : null,
          ui.listRow({ title: r.name, multiline: true, value: h('span', { class: 'shf-count num' }, amount(r.qty, { unit: r.unit })), onClick: ctx.readOnly ? null : () => edit(r),
            subtitle: [r.note, r.item ? `${amount(Math.max(0, r.have), r.item)} left` : null, spotLabel(r.spot), r.price?.dollars ? `${fmtUnitPrice(r.price.dollars)} last time` : null, r.by].filter(Boolean).join(' · ') || null }));
      })));
    }
    if (coming.length) el.append(ui.listGroup({ header: 'Bought or on order', footer: 'Each one leaves the list when its invoice is filed on the shelf or the order is received.' }, coming.map((r) => ui.listRow({ icon: 'truck', tone: 'teal', title: r.name, multiline: true, subtitle: [vendorNames(store).get(r.vendorId), r.orderedAt ? shortDate(ui, ui.localDay(r.orderedAt)) : null, r.poId ? store.get('purchaseOrders', r.poId)?.number : null].filter(Boolean).join(' · ') || null, value: amount(r.qty, { unit: r.unit }), dataset: { coming: r.itemId || r.id }, onClick: ctx.readOnly || !manager ? null : () => comingSheet(r) }))));
    if (n && canPo) el.append(ui.listGroup({ footer: 'One draft for each supplier, to check and send in Purchasing.' }, ui.listRow({ icon: 'send', tone: 'blue', title: 'Make purchase orders', dataset: { makePo: '1' }, onClick: makePos })));
  };
  async function add() {
    const id = await pickShelfItem(ctx, { title: 'What do you need?', also: { id: '__text', title: 'Type anything and add it', icon: 'pencil', tone: 'green', withText: (q) => `Add “${q}”` } });
    if (!id || id === '__text') return;
    const words = id.startsWith('__text:') ? id.slice(7) : '';
    const rec = addToList(ctx, words ? { name: words } : { itemId: id });
    draw();
    const r = rowsNow().find((x) => (words ? x.id === rec.id : x.itemId === id));
    if (r) edit(r, true);
  }
  function edit(r, fresh = false) {
    const names = [...vendorNames(store)].sort((a, b) => a[1].localeCompare(b[1]));
    ui.formSheet({ title: r.name, submitLabel: 'Save', fields: [
      { label: `How many${r.unit && unitKey(r.unit) !== 'EA' ? ` (${r.unit})` : ''}`, name: 'qty', type: 'number', min: '0', step: 'any', value: r.qty, required: true },
      ...(manager ? [{ label: 'Buy it from', name: 'vendorId', type: 'select', value: r.vendorId || '', options: [{ value: '', label: 'Whoever sold it last' }, ...names.map(([value, label]) => ({ value, label }))] }] : []),
      { label: 'Note', name: 'note', value: r.note, span: true, placeholder: 'For the barn, needs to be black…' },
    ], danger: r.id ? { label: 'Take it off the list', onClick: () => { store.remove('shopList', r.id); ui.toast(r.item && isShort(r.item) ? 'It is still low, so it stays on the list' : 'Off the list'); } } : null,
    onSubmit: (v) => {
      if (!(v.qty > 0)) { ui.toast('Say how many', 'error'); return false; }
      const patch = { qty: v.qty, note: v.note.trim().slice(0, 300), ...(manager ? { vendorId: v.vendorId || null } : {}) };
      if (r.id) store.update('shopList', r.id, patch); else store.update('shopList', addToList(ctx, { itemId: r.itemId, qty: v.qty }).id, patch);
      if (!fresh) ui.toast('Saved', 'success');
      return true;
    } });
  }
  function comingSheet(r) {
    const put = canCount(ctx) && r.item;
    let n = r.qty;
    const s = ui.openSheet({ title: r.name, subtitle: 'Bought or on order', body: h('div', null,
      put ? ui.listGroup({ header: 'It came without an invoice', footer: 'If its invoice gets filed here, leave this: the invoice puts it on the shelf.' }, ui.listRow({ title: 'How many came', chevron: false, accessory: stepper(ui, r.qty, (v) => { n = v; }) }), ui.listRow({ icon: 'plus', tone: 'green', title: 'Put them on the shelf', onClick: async () => { const p = mainPlace(store.list('locations'))?.id || null; if (await countItems(ctx, [{ itemId: r.itemId, qty: (Number(r.item.stock?.[p]) || 0) + n }], p)) { store.update('shopList', r.id, { status: 'done', doneAt: stamp() }); s.close(); draw(); ui.toast('On the shelf', 'success'); } } })) : null,
      ui.listGroup({}, ui.listRow({ icon: 'undo', tone: 'gray', title: 'Not bought after all', subtitle: 'Back to what to buy', onClick: () => { store.update('shopList', r.id, { status: 'need', orderedAt: null, poId: null }); s.close(); draw(); } }), ui.listRow({ icon: 'check', tone: 'gray', title: 'Got it, take it off the list', onClick: () => { store.update('shopList', r.id, { status: 'done', doneAt: stamp() }); s.close(); draw(); } }))) });
    s.el?.classList?.add('pt-grouped');
  }
  async function makePos() {
    const groups = groupsNow();
    const s = groups.length === 1 ? 'one draft order' : `${groups.length} draft orders, one for each supplier`;
    if (!(await ui.confirmDialog(`This makes ${s}. Nothing is sent until you send it.`, { title: 'Make purchase orders?', okLabel: 'Make them', danger: false }))) return;
    const { takePoNumber } = await import('./purchasing.js');
    for (const g of groups) {
      const po = store.add('purchaseOrders', { ...newPurchaseOrder({ number: takePoNumber(store), vendorId: g.vendorId, today: ui.today() }), lines: g.rows.map((r) => ({ itemId: r.itemId || null, description: r.name, qty: r.qty, unit: r.unit || 'ea', unitCents: r.price?.dollars ? Math.round(r.price.dollars * 100) : Math.round(r.item?.costCents || 0), materialRequestIds: [] })) });
      for (const r of g.rows) markOrdered(r, po.id);
    }
    ui.toast(`${groups.length} draft order${groups.length === 1 ? '' : 's'} in Purchasing`, 'success', 3500);
    nav('#/purchasing/orders');
  }
  async function send() {
    const text = shoppingText(groupsNow(), { title: `Shopping list${store.settings().company?.name ? `, ${store.settings().company.name}` : ''}` });
    if (navigator.share) { try { await navigator.share({ title: 'Shopping list', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text); ui.toast('Copied. Paste it in a text or an email.', 'success', 3500); } catch { ui.openSheet({ title: 'Shopping list', body: h('pre', { class: 'shf-text' }, text) }); }
  }
  const print = () => printNode(h('article', { class: 'pt-print' }, h('header', null, h('h1', null, 'Shopping list'), h('p', null, [store.settings().company?.name, ui.fmtDate(ui.today())].filter(Boolean).join(' · '))),
    groupsNow().map((g) => h('section', null, h('h2', null, g.name || 'Any supplier'), h('table', { class: 'pt-print-table' }, h('tbody', null, g.rows.map((r) => h('tr', null, h('td', { class: 'shf-print-box' }, '☐'), h('td', { class: 'num' }, amount(r.qty, { unit: r.unit })), h('td', null, r.name, r.note ? `, ${r.note}` : ''), h('td', null, (r.item?.supplierParts || []).find((x) => x.vendorId === g.vendorId)?.partNo || r.item?.sku || '')))))))));
  draw();
  return { el, off: keepCurrent(store, ['items', 'shopList', 'vendors'], draw), bar: ctx.readOnly ? null : ui.actionBar({ label: 'Add', icon: 'plus', onClick: add, dataset: { primary: 'add-list' } }, { label: 'Send', icon: 'send', onClick: send }, { label: 'Print', icon: 'printer', onClick: print }) };
}

// ---- what was taken --------------------------------------------------------------------------------------------------

function takenView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const el = h('div');
  let q = '';
  const draw = () => {
    const items = new Map(store.list('items').map((i) => [i.id, i]));
    const moves = store.list('stockMoves', (m) => isTaken(m) || isBrought(m)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = moves.filter((m) => { const hay = `${items.get(m.itemId)?.name || ''} ${m.by || ''} ${m.jobId ? jobLabel(store.get('jobs', m.jobId)) : 'shop use'} ${m.note || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
    ui.clear(el);
    if (!moves.length) { el.append(ui.empty({ icon: 'minus', title: 'Nothing taken yet', text: 'Take items off the shelf for a job and each one shows here, with who took it.', action: canTake(ctx) ? ui.button('Take items', { variant: 'primary', onClick: () => takeSheet(ctx) }) : null })); return; }
    el.append(rows.length ? pagedList(ui, rows, (m) => moveRow(ctx, m, items.get(m.itemId)), { footer: 'Tap one to bring some back.' }) : ui.empty({ compact: true, icon: 'search', title: 'Nothing matches' }));
  };
  draw();
  return { el, search: ui.searchField({ placeholder: 'Item, job or person', label: 'Search what was taken', onInput: (v) => { q = v; draw(); } }), off: keepCurrent(store, ['stockMoves', 'items', 'jobs'], draw), bar: canTake(ctx) ? ui.actionBar({ label: 'Take items', icon: 'minus', onClick: () => takeSheet(ctx), dataset: { primary: 'take' } }) : null };
}

// ---- labels -----------------------------------------------------------------------------------------------------------

function renderLabels(root, ctx) {
  const { store, query } = ctx;
  const rows = shelfRows({ items: store.list('items') }).filter((r) => isStocked(r.item)).sort((a, b) => compareSpots(a.spot, b.spot) || String(a.item.name || '').localeCompare(String(b.item.name || '')));
  if (query.id && !rows.some((r) => r.item.id === query.id) && store.get('items', query.id)) rows.unshift(...shelfRows({ items: [store.get('items', query.id)], all: true }));
  const list = rows.map((r) => ({ id: r.item.id, path: itemPath(r.item.id), big: spotShort(r.spot), name: r.item.name || 'Item', sub: r.item.sku || r.item.barcode || '', group: r.spot?.aisle ? `Aisle ${r.spot.aisle}` : r.spot ? 'No aisle' : 'No spot yet' }));
  labelsPage(root, ctx, { title: 'Shelf labels', back: query.id ? { href: itemPath(query.id), label: 'Item' } : { href: '#/shelf', label: 'Shelf' }, rows: list, only: query.id || null, groups: [...new Set(list.map((r) => r.group))], empty: { icon: 'box', title: 'Nothing on the shelf yet', text: 'File an invoice on the shelf or add an item first.' } });
}
