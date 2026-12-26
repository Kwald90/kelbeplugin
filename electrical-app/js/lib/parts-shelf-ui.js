// Parts & prices meets shelf stock (docs/modules/shelf.md): the switch on an invoice being checked, and on
// a filed one what each line put on the shelf, how many are in a box, and "this is a tool". The server
// keeps the shelf in line with the invoice (services/shelf.js); this only says what the person wants.
import { api } from '../session.js';
import { lineName, partIndex, unitCost, unitLabel } from './parts.js';
import { online, planHas, pull, qtyUnit, searchSheet, sources } from './parts-ui.js';
import { itemPath, lineStock, onShelf, packKey, packOf, shelfable, spotLabel } from './shelf.js';
import { amount, ensureShelfStyles, placeName, places, stepper } from './shelf-ui.js';
import { toolFromLine } from './toolbox.js';

export const shelfOn = (ctx) => ctx.on('shelf') && planHas(ctx, 'shelf') && online(ctx);
const toolsOn = (ctx) => ctx.on('toolbox') && planHas(ctx, 'toolbox') && ctx.auth.isManager();

/** The row on an invoice being checked: everything without a job goes on the shelf. Null when nothing could. */
export function shelfSwitch(ctx, { lines, jobId, on, onChange }) {
  const { ui } = ctx;
  const n = lines.filter((l) => shelfable(l, { jobId })).length;
  if (!shelfOn(ctx) || !n) return null;
  const box = ui.h('input', { type: 'checkbox', checked: on, 'aria-label': 'Put these on the shelf' });
  box.addEventListener('change', () => { ui.haptic('selection'); onChange(box.checked); });
  return ui.listGroup({ className: 'pt-shelf' }, ui.listRow({ icon: 'layers', tone: on ? 'green' : 'gray', title: n === lines.length ? 'Put these on the shelf' : `Put the ${n} without a job on the shelf`, subtitle: 'They count as shelf stock, ready to take for any job', multiline: true, accessory: box, chevron: false, dataset: { shelfSwitch: on ? '1' : '0' } }));
}

/** On a filed invoice: its items on the shelf. Null when shelf stock is off or nothing on it could go there. */
export function billShelfGroup(ctx, bill, { readOnly = false } = {}) {
  const { ui, store } = ctx;
  if (!shelfOn(ctx) || !['open', 'paid'].includes(bill.status)) return null;
  const rows = (bill.lines || []).map((line, index) => ({ line, index })).filter(({ line }) => shelfable(line, bill));
  if (!rows.length) return null;
  ensureShelfStyles();
  const on = rows.filter(({ line }) => onShelf(line)), index = partIndex(sources(store));
  const itemOf = (line) => index.byId.get(index.resolve(line, bill.vendorId).itemId) || null;
  if (!on.length && readOnly) return null;
  return ui.listGroup({ header: 'Shelf stock', className: 'pt-shelf', footer: on.length ? 'Tap one to change how many, say how many are in a box, or take it off.' : 'For things you keep in the shop. Take some for a job later and the cost moves to that job.' },
    on.length < rows.length && !readOnly ? ui.listRow({ icon: 'layers', tone: 'green', title: on.length ? `Put the other ${rows.length - on.length} on the shelf` : rows.length === 1 ? 'Put it on the shelf' : `Put these ${rows.length} on the shelf`, chevron: false, dataset: { shelveAll: '1' }, onClick: () => shelve(ctx, bill.id, { all: true }) }) : null,
    on.map(({ line, index: i }) => {
      const it = itemOf(line), sure = lineStock(line, it)?.sure !== false;
      return ui.listRow({ icon: 'check', tone: 'green', title: it?.name || lineName(line), multiline: true, subtitle: [`${amount(line.shelf.qty, it)} on the shelf`, spotLabel(it?.spots?.[line.shelf.locationId]) || (places(store).length > 1 ? placeName(store, line.shelf.locationId) : null)].filter(Boolean).join(' · '), badge: sure ? null : ui.badge('How many in one?', 'warning'), dataset: { shelved: String(i) }, onClick: readOnly ? null : () => shelfLineSheet(ctx, bill, i, it) });
    }));
}

async function shelve(ctx, billId, body, said = 'On the shelf') {
  const { ui } = ctx;
  try {
    // A line changed a moment ago has to be there first.
    await pull(ctx);
    const r = await api.post(`/api/v1/shelf/bills/${encodeURIComponent(billId)}`, body);
    await pull(ctx);
    ui.toast(r.added ? `${said}. ${r.added} new item${r.added === 1 ? '' : 's'} added to the price book.` : said, 'success', 3500);
    return true;
  } catch (e) { ui.toast(e.message, 'error', 6000); return false; }
}

/** One line: on or off the shelf, how many, how many in a box, where. */
export function shelfLineSheet(ctx, bill, index, item) {
  const { ui, store } = ctx;
  const { h } = ui;
  const line = bill.lines[index], cost = unitCost(line), bought = Math.abs(cost?.qty || Number(line.qty) || 1), word = cost?.unit && unitLabel(cost.unit) !== 'each' ? unitLabel(cost.unit) : 'one';
  const was = onShelf(line) ? line.shelf : null;
  let pack = packOf(item, cost?.unit) || 1, qty = was?.qty ?? lineStock(line, item)?.qty ?? bought, place = was?.locationId || null, packed = false;
  const total = stepper(ui, qty, (n) => { qty = n; label(); }, { label: 'On the shelf' });
  const inOne = stepper(ui, pack, (n) => { pack = n || 1; packed = true; total.set(Math.round(bought * pack * 1000) / 1000); }, { min: 1, label: `How many in ${word === 'one' ? 'one' : `one ${word}`}` });
  const spots = places(store);
  const where = h('select', { class: 'mx-inline', 'aria-label': 'Place' }, spots.map((l) => h('option', { value: l.id, selected: l.id === place }, l.name || 'Place')));
  where.addEventListener('change', () => { place = where.value; });
  const go = ui.button('Save', { variant: 'primary', icon: 'check', onClick: async () => {
    go.disabled = true;
    const ok = await shelve(ctx, bill.id, { lines: [{ index, qty, ...(place ? { locationId: place } : {}), ...(packed && pack !== packOf(item, cost?.unit) ? { pack: { qty: pack, ...(pack > 1 && item?.unit && cost?.unit && packKey(cost.unit) !== '*' && unitLabel(cost.unit) !== 'each' && packOf(item, cost.unit) === 0 ? { unit: 'each' } : {}) } } : {}) }] }, 'Saved');
    if (ok) s.close(); else go.disabled = false;
  } });
  const label = () => { go.disabled = !(qty > 0); };
  const s = ui.openSheet({ title: item?.name || lineName(line), subtitle: `${qtyUnit(bought, cost?.unit)} on this invoice, ${ui.fmtMoney(line.amountCents)} before tax`, body: h('div', null,
    ui.listGroup({ footer: `Fishtape remembers how many are in ${word === 'one' ? 'one' : `a ${word}`} for the next invoice.` },
      ui.listRow({ title: word === 'one' ? 'How many are in each' : `How many are in one ${word}`, subtitle: 'A box of 100: say 100', chevron: false, accessory: inOne, dataset: { packOf: '1' } }),
      ui.listRow({ title: 'On the shelf from this invoice', chevron: false, accessory: total }),
      spots.length > 1 ? ui.listRow({ title: 'Place', chevron: false, accessory: where }) : null),
    ui.listGroup({}, item ? ui.listRow({ icon: 'layers', tone: 'blue', title: 'Open it in shelf stock', subtitle: 'Its aisle and row, and what was taken', onClick: () => { s.close(); ctx.nav(itemPath(item.id)); } }) : null,
      toolsOn(ctx) ? ui.listRow({ icon: 'wrench', tone: 'orange', title: 'This is a tool', subtitle: 'Move it to the toolbox, with this invoice as its proof of purchase', multiline: true, onClick: () => { s.close(); asTool(ctx, bill, index); } }) : null,
      was ? ui.listRow({ title: 'Take it off the shelf', danger: true, onClick: async () => { if (await shelve(ctx, bill.id, { lines: [{ index, on: false }] }, 'Off the shelf')) s.close(); } }) : null)),
  actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), go] });
  s.el?.classList?.add('pt-grouped');
  label();
  return s;
}

/** Put a line in the toolbox with this invoice as its proof of purchase; a tool isn't shelf stock, so it comes off. */
export async function asTool(ctx, bill, index) {
  const { toolSheet } = await import('../modules/toolbox.js');
  ensureShelfStyles();
  const line = bill.lines[index];
  toolSheet(ctx, null, toolFromLine(line, { bill, vendorId: bill.vendorId || null }), { onSaved: () => { if (onShelf(line)) shelve(ctx, bill.id, { lines: [{ index, on: false }] }, 'In the toolbox, and off the shelf'); } });
}

/** Lines of a filed invoice that look like tools, to add with their proof of purchase. */
export function billToolsRow(ctx, bill) {
  const { ui, store } = ctx;
  if (!toolsOn(ctx) || !['open', 'paid'].includes(bill.status) || !(bill.lines || []).length) return null;
  const n = store.list('tools', (t) => t.billId === bill.id, { omit: ['photos'] }).length;
  return ui.listRow({ icon: 'wrench', tone: 'orange', title: 'Add a tool from this invoice', subtitle: n ? `${n} in the toolbox already` : 'Serial number and warranty, with this invoice as the proof', multiline: true, dataset: { billTool: '1' }, onClick: async () => {
    const rows = bill.lines.map((l, i) => ({ id: String(i), title: lineName(l), subtitle: ui.fmtMoney(l.amountCents), icon: 'wrench', tone: 'orange' }));
    const i = rows.length === 1 ? '0' : await searchSheet(ui, { title: 'Which one is the tool?', search: (q) => rows.filter((r) => r.title.toLowerCase().includes(q.toLowerCase())) });
    if (i != null) asTool(ctx, bill, Number(i));
  } });
}
