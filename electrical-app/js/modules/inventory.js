// Inventory (S19): price book, stock by location, stock moves, locations.
// Release 1 (docs/releases/r1-get-paid.md 3.5, 8.4; docs/office/month-end.md): moves onto a job can be
// tagged own use (warranty, no charge, shop, truck, tools), the default for warranty, callback and
// unbilled jobs; "Receive" records deliveries against purchase orders (server receiving route, which
// keeps the moving average); count sheets (#/inventory/counts) are counted on a phone and posted as
// adjustments against the quantity when counted; valuation (#/inventory/valuation) values each
// location as of a day. Moves in a closed period are reversed, never undone.
import { SYMBOL_IDS } from '../seed.js';
import { store as appStore } from '../store.js';
import { switchOn } from '../lib/modules.js';
import { reopenAfterUndo } from '../lib/materials.js';
import { ownUseJob, OWN_USE_REASONS, OWN_USE_REASON_LABEL } from '../lib/rst.js';
import { countSheet, countAdjustments, countProblems, countProgress, valuationByLocation, COUNT_STATUS_LABEL } from '../lib/stock-counts.js';
import { isLocked, locksFrom, zoneFor, REVERSAL_ACTION } from '../lib/closing.js';
import { receiveSheet, takePoNumber } from './purchasing.js';
import { newPurchaseOrder } from '../lib/purchasing.js';
import { reorderSuggestions, ordersFromReorder } from '../lib/reorder.js';
import { qrSvgNode } from '../lib/qr.js';
import { openScanner, resolveScan } from '../lib/scanner.js';
import { BRAND } from '../brand.js';
import { jobFocus } from '../lib/job-focus.js';

/** Stock (shop, vans, moves) can be turned off while the price book stays (Settings → Modules). */
const stockOn = (store) => switchOn(store.settings(), 'inventory');

const TABS = [
  { id: 'book', label: 'Price book' }, { id: 'stock', label: 'Stock' },
  { id: 'moves', label: 'Moves' }, { id: 'locations', label: 'Locations' },
  { id: 'counts', label: 'Counts' }, { id: 'valuation', label: 'Valuation' },
];

/** The module's count-sheet styles live with job costing (css/reports.css). */
function ensureCountStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/reports.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/reports.css';
  document.head.append(link);
}
const MOVE_TYPES = [
  { value: 'transfer', label: 'Transfer between locations' },
  { value: 'receive', label: 'Receive into a location' },
  { value: 'use', label: 'Use on a job' },
];

export const itemTotal = (it) => Object.values(it.stock || {}).reduce((s, n) => s + (Number(n) || 0), 0);
export const isLow = (it) => Number(it.reorderPoint) > 0 && itemTotal(it) < Number(it.reorderPoint);

export default {
  id: 'inventory',
  get title() { return stockOn(appStore) ? 'Inventory' : 'Price book'; },
  icon: 'box',
  group: 'money',
  perm: 'inventory',
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    ensureCountStyles();
    const seesMoney = auth.seesMoney?.() ?? true;
    const withStock = stockOn(store);
    const tabs = withStock ? TABS.filter((t) => t.id !== 'valuation' || seesMoney) : TABS.filter((t) => t.id === 'book');
    // Printable QR stickers are their own screen (#/inventory/labels?kind=items|bins), with Back.
    if (ctx.params[0] === 'labels') return labelsPage(root, ctx, ctx.query.kind === 'bins' && withStock ? 'bins' : 'items');
    let tab = tabs.some((t) => t.id === ctx.params[0]) ? ctx.params[0] : ctx.query.tab && tabs.some((t) => t.id === ctx.query.tab) ? ctx.query.tab : 'book';
    let q = ctx.query.q || '', lowOnly = ctx.query.low === '1';
    let locFilter = ctx.query.loc && store.get('locations', ctx.query.loc) ? ctx.query.loc : '';
    const tabHost = h('div', { class: 'inv-tabs-row' });
    const body = h('div', { class: 'inv-body' });
    const barHost = h('div');
    const SEARCH = { book: 'Name, SKU or category', stock: 'Search stock', moves: 'Item, job or note' };
    const search = ui.searchField({ placeholder: SEARCH[tab] || 'Search', value: q, label: 'Search', onInput: (v) => { q = v; drawBody(); } });

    const draw = () => {
      ui.clear(tabHost); ui.clear(barHost);
      if (tabs.length > 1) tabHost.append(ui.tabs(tabs, tab, (t) => { tab = t; q = ''; search.input.value = ''; search.querySelector('.search-field-clear').hidden = true; history.replaceState(null, '', '#/inventory/' + t); draw(); }));
      const searchWrap = search.closest('.page-search');
      if (searchWrap) searchWrap.hidden = !SEARCH[tab];
      search.input.placeholder = SEARCH[tab] || 'Search';
      search.input.setAttribute('aria-label', SEARCH[tab] || 'Search');
      drawBody();
    };
    const drawBody = () => {
      ui.clear(body); ui.clear(barHost);
      if (tab === 'book') drawBook();
      else if (tab === 'stock') drawStock();
      else if (tab === 'moves') drawMoves();
      else if (tab === 'counts') drawCounts();
      else if (tab === 'valuation') drawValuation();
      else drawLocations();
    };
    const locks = () => locksFrom(store.settings(), store.list('payrollRuns'));
    const zone = () => zoneFor(store.settings().company?.province);
    const needle = () => q.trim().toLowerCase();
    const bar = (...a) => barHost.append(ui.actionBar(...a));
    /** The screen's secondary actions, as a quiet group of rows at the bottom. */
    const tools = (...rows) => ui.listGroup({ header: 'Tools', className: 'inv-tools' }, rows);
    const labelsHref = (kind) => `#/inventory/labels?kind=${kind}`;

    // ----- price book -----
    function drawBook() {
      const items = store.list('items');
      const n = needle();
      const rows = items.filter((i) => !n || [i.name, i.sku, i.category, i.barcode].some((s) => (s || '').toLowerCase().includes(n)))
        .sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
      if (!rows.length) {
        body.append(ui.empty({ icon: 'box', title: items.length ? 'No items match' : 'Your price book is empty',
          text: items.length ? 'Try a name, a SKU or a category.' : 'Add the devices, wire and gear you install, with your sell price.',
          action: items.length ? null : ui.button('New item', { variant: 'primary', icon: 'plus', onClick: () => editItem() }) }));
      } else {
        const groups = new Map();
        for (const i of rows) { const k = i.category || 'No category'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
        for (const [cat, list] of groups) {
          body.append(ui.listGroup({ header: `${cat} · ${list.length}`, className: 'inv-book' }, list.map((i) => {
            const m = margin(i);
            return ui.listRow({
              icon: i.symbol ? 'zap' : 'box', tone: i.symbol ? 'amber' : 'gray',
              title: i.name,
              subtitle: [i.sku, `cost ${ui.fmtMoney(i.costCents)}`, m == null ? null : `${ui.fmtNum(m, 0)}%`, Number(i.labourHours) ? `${ui.fmtNum(i.labourHours, 2)} h` : null].filter(Boolean).join(' · '),
              value: `${ui.fmtMoney(i.priceCents)}${i.unit && i.unit !== 'ea' ? `/${i.unit}` : ''}`,
              badge: m != null && m < 20 ? ui.badge('Low margin', 'danger') : null,
              onClick: () => editItem(i), dataset: { item: i.id },
            });
          })));
        }
        body.append(h('p', { class: 'ios-group-footer inv-count' }, `${rows.length} of ${items.length} item${items.length === 1 ? '' : 's'}. Prices are the installed sell price shown on estimates.`));
      }
      body.append(tools(
        ui.listRow({ icon: 'qr', tone: 'gray', title: 'Print labels', subtitle: 'QR stickers for bins, shelves and reels', href: labelsHref('items') }),
        ui.listRow({ icon: 'download', tone: 'gray', title: 'Export CSV', onClick: exportCsv })));
      bar({ label: 'New item', icon: 'plus', onClick: () => editItem() });
    }

    function editItem(item) {
      const s = store.settings();
      const isNew = !item;
      const it = item || { sku: '', name: '', category: '', unit: 'ea', costCents: 0, priceCents: 0, labourHours: 0, reorderPoint: 0, maxStock: 0, barcode: '', preferredVendorId: '', stock: {}, symbol: null };
      const vendors = store.list('vendors', (v) => v.active !== false).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      const suggest = ui.button(`Suggest price (cost + ${s.markupPct ?? 0}%)`, { size: 'sm', icon: 'zap', onClick: () => {
        const form = suggest.closest('form');
        const cost = ui.parseMoney(form.querySelector('[name=costCents]').value);
        form.querySelector('[name=priceCents]').value = ui.centsToInput(Math.round(cost * (1 + (Number(s.markupPct) || 0) / 100)));
      } });
      ui.formSheet({
        title: isNew ? 'New price book item' : it.name,
        submitLabel: isNew ? 'Add item' : 'Save',
        fields: [
          { label: 'Name', name: 'name', value: it.name, required: true, span: true },
          { label: 'SKU', name: 'sku', value: it.sku },
          { label: 'Category', name: 'category', value: it.category, placeholder: 'Devices, Wire, Gear…' },
          { label: 'Unit', name: 'unit', value: it.unit, placeholder: 'ea, ft, stick' },
          { label: 'Cost', name: 'costCents', type: 'money', value: it.costCents },
          { label: 'Sell price', name: 'priceCents', type: 'money', value: it.priceCents, hint: 'Installed price shown on estimates' },
          { label: 'Labour hours per unit', name: 'labourHours', type: 'number', step: '0.05', min: '0', value: it.labourHours },
          { label: 'Reorder point (min)', name: 'reorderPoint', type: 'number', step: '1', min: '0', value: it.reorderPoint, hint: 'Low-stock alert and auto-reorder below this total' },
          { label: 'Restock to (max)', name: 'maxStock', type: 'number', step: '1', min: '0', value: it.maxStock, hint: 'Auto-reorder tops up to here; blank = back to the min' },
          { label: 'Barcode', name: 'barcode', value: it.barcode, hint: 'UPC / Code128 / your own; scan or type' },
          { label: 'Preferred supplier', name: 'preferredVendorId', type: 'select', value: it.preferredVendorId || '', options: [{ value: '', label: '— none —' }, ...vendors.map((vd) => ({ value: vd.id, label: vd.name || vd.companyName || 'Supplier' }))], hint: 'Default supplier for auto-reorder POs' },
          { label: 'Canvas symbol (for takeoff)', name: 'symbol', type: 'select', value: it.symbol || '', options: [{ value: '', label: '— none —' }, ...SYMBOL_IDS.map((x) => ({ value: x, label: x }))] },
        ],
        extra: h('div', { class: 'row' }, suggest),
        danger: isNew ? null : { label: 'Delete item', onClick: () => deleteItem(it) },
        onSubmit: (v) => {
          const rec = { ...v, symbol: v.symbol || null, labourHours: v.labourHours || 0, reorderPoint: v.reorderPoint || 0, maxStock: v.maxStock || 0, barcode: (v.barcode || '').trim() || null, preferredVendorId: v.preferredVendorId || null };
          if (isNew) { store.add('items', { ...rec, stock: {} }); ui.toast(`${rec.name} added`, 'success'); }
          else { store.update('items', it.id, rec); ui.toast('Item saved', 'success'); }
        },
      });
    }
    async function deleteItem(it) {
      if (!(await ui.confirmDialog(`Delete ${it.name} from the price book? Existing estimates keep their lines.`, { okLabel: 'Delete' }))) return;
      store.remove('items', it.id);
      ui.toast('Item deleted');
    }
    function exportCsv() {
      const cols = ['sku', 'name', 'category', 'unit', 'cost', 'price', 'labourHours', 'reorderPoint', 'symbol', 'stockTotal'];
      const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const rows = store.list('items').sort((a, b) => a.name.localeCompare(b.name)).map((i) => [
        i.sku, i.name, i.category, i.unit, ui.centsToInput(i.costCents), ui.centsToInput(i.priceCents), i.labourHours ?? 0, i.reorderPoint ?? 0, i.symbol || '', itemTotal(i),
      ].map(esc).join(','));
      ui.download(`price-book-${ui.today()}.csv`, [cols.join(','), ...rows].join('\n'), 'text/csv');
      store.log('export', 'Price book exported to CSV', 'items');
    }

    // ----- stock -----
    function drawStock() {
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      const items = store.list('items');
      const low = items.filter(isLow);
      const value = items.reduce((s, i) => s + itemTotal(i) * (i.costCents || 0), 0);
      const stocked = items.filter((i) => itemTotal(i) > 0).length;
      body.append(ui.statusCard(low.length
        ? { tone: 'warning', icon: 'alert', eyebrow: 'Low stock', title: `${low.length} item${low.length === 1 ? ' is' : 's are'} below the reorder point`,
          meta: `${ui.fmtNum(stocked)} items stocked · ${ui.fmtMoney(value, { whole: true })} at cost`,
          action: ui.button('Reorder low stock', { variant: 'primary', icon: 'receipt', onClick: () => draftRestock() }), dataset: { invLow: String(low.length) } }
        : { tone: 'success', icon: 'check', eyebrow: 'Stock', title: 'Everything is at or above its reorder point',
          meta: `${ui.fmtNum(stocked)} items stocked · ${ui.fmtMoney(value, { whole: true })} at cost`, dataset: { invLow: '0' } }));
      body.append(ui.segmented([{ id: 'all', label: 'All items', count: items.length }, { id: 'low', label: 'Low stock', count: low.length }], lowOnly ? 'low' : 'all',
        (id) => { lowOnly = id === 'low'; drawBody(); }, { label: 'Which items', className: 'inv-seg' }));
      const loc = locFilter ? store.get('locations', locFilter) : null;
      if (loc) {
        body.append(h('div', { class: 'focus-note', role: 'status' }, ui.icon('map-pin', 16), h('span', { class: 'grow' }, 'Showing ', h('strong', null, loc.name)),
          h('button', { type: 'button', class: 'btn sm ghost focus-note-all', onClick: () => { locFilter = ''; history.replaceState(null, '', '#/inventory/stock'); drawBody(); } }, 'Show all')));
      }
      const n = needle();
      const rows = items.filter((i) => (!lowOnly || isLow(i)) && (!loc || Number(i.stock?.[loc.id]) || 0) && (!n || [i.name, i.sku, i.category, i.barcode].some((s) => (s || '').toLowerCase().includes(n))))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (!rows.length) {
        body.append(ui.empty({ icon: 'box', compact: true, title: n ? 'No items match' : lowOnly ? 'Nothing is low' : loc ? `Nothing in ${loc.name}` : 'No items',
          text: n ? 'Try a name or a SKU.' : lowOnly ? 'Every item is at or above its reorder point.' : 'Add items in the price book first.' }));
      } else {
        body.append(ui.listGroup({ header: `${rows.length} item${rows.length === 1 ? '' : 's'}`, footer: 'Tap an item to record a move: restock a van, receive, or use it on a job.', className: 'inv-stock' }, rows.map((i) => {
          const where = locs.map((l) => ({ l, n: Number(i.stock?.[l.id]) || 0 })).filter((x) => x.n);
          return ui.listRow({
            icon: 'box', tone: isLow(i) ? 'red' : 'teal',
            title: i.name,
            subtitle: [i.sku, where.length ? where.map((x) => `${x.l.name} ${ui.fmtNum(x.n)}`).join(' · ') : 'None on hand', i.reorderPoint ? `reorder at ${ui.fmtNum(i.reorderPoint)}` : null].filter(Boolean).join(' · '),
            value: loc ? `${ui.fmtNum(i.stock?.[loc.id] || 0)} ${i.unit || ''}`.trim() : `${ui.fmtNum(itemTotal(i))} ${i.unit || ''}`.trim(),
            badge: isLow(i) ? ui.badge('Low', 'danger') : null,
            onClick: () => recordMove({ itemId: i.id }), dataset: { item: i.id },
          });
        })));
      }
      body.append(tools(
        ui.listRow({ icon: 'truck', tone: 'blue', title: 'Receive a delivery', subtitle: 'What arrived against a purchase order', onClick: () => receiveSheet(ctx, { locationId: loc?.id || null }) }),
        ui.listRow({ icon: 'receipt', tone: 'green', title: 'Reorder low stock', subtitle: 'Draft purchase orders by preferred supplier', onClick: () => draftRestock() }),
        ui.listRow({ icon: 'qr', tone: 'gray', title: 'Print labels', href: labelsHref('items') })));
      bar({ label: 'Record move', icon: 'truck', onClick: () => recordMove() }, { label: '', icon: 'qr', title: 'Scan item or bin', onClick: () => scanToFind() });
    }

    function recordMove(pre = {}) {
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      if (!locs.length) { ui.toast('Add a location first', 'error'); tab = 'locations'; draw(); return; }
      const items = store.list('items').sort((a, b) => a.name.localeCompare(b.name));
      const jobs = store.list('jobs', (j) => !['complete', 'invoiced'].includes(j.status));
      const locOpts = ui.recordOptions(locs, 'name', '— none —');
      const sheet = ui.formSheet({
        title: 'Record stock move',
        submitLabel: 'Record move',
        fields: [
          { label: 'Type', name: 'type', type: 'select', value: pre.type || 'transfer', options: MOVE_TYPES, span: true },
          { label: 'Item', name: 'itemId', type: 'select', rank: 'materials.items', value: pre.itemId || '', options: ui.recordOptions(items, (i) => `${i.name}${i.sku ? ` (${i.sku})` : ''}`, '— pick an item —'), required: true, span: true },
          { label: 'From location', name: 'fromLocationId', type: 'select', value: locFilter || locs.find((l) => l.kind === 'shop')?.id || '', options: locOpts },
          { label: 'To location', name: 'toLocationId', type: 'select', value: locs.find((l) => l.kind === 'van')?.id || '', options: locOpts },
          { label: 'Quantity', name: 'qty', type: 'number', step: 'any', min: '0', value: 1, required: true },
          { label: 'Date', name: 'date', type: 'date', value: ui.today(), required: true },
          { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: pre.jobId || jobFocus(store, auth), options: ui.recordOptions(jobs, (j) => `${j.number} · ${j.title}`) },
          { label: 'Use', name: 'use', type: 'select', value: '', options: [{ value: '', label: 'Billed to the job (resale)' }, ...OWN_USE_REASONS.map((x) => ({ value: x, label: `Own use: ${OWN_USE_REASON_LABEL[x]}` }))],
            hint: 'Own use (warranty, no charge, shop, truck, tools) is not resold: its RST is self-assessed.' },
          { label: 'Note', name: 'note', span: true },
        ],
        onSubmit: (v) => {
          if (v.type === 'use') { v.ownUseReason = v.use || null; v.use = v.use ? 'own-use' : 'job'; } else { delete v.use; }
          const res = applyMove(store, v);
          if (res.error) { ui.toast(res.error, 'error'); return false; }
          ui.toast(res.warning || 'Stock updated', res.warning ? 'info' : 'success', res.warning ? 4000 : 2600);
        },
      });
      // show/hide from/to by type
      const form = sheet.el.querySelector('form');
      const typeSel = form.querySelector('[name=type]');
      const useSel = form.querySelector('[name=use]');
      const jobSel = form.querySelector('[name=jobId]');
      const sync = () => {
        const t = typeSel.value;
        form.querySelector('[name=fromLocationId]').closest('.field').hidden = t === 'receive';
        form.querySelector('[name=toLocationId]').closest('.field').hidden = t === 'use';
        useSel.closest('.field').hidden = t !== 'use';
      };
      // A warranty, callback or unbilled job's material is own use by default.
      jobSel.addEventListener('change', () => {
        const job = jobSel.value ? store.get('jobs', jobSel.value) : null;
        useSel.value = ownUseJob(job) ? (['warranty', 'callback'].includes(job.kind) ? 'warranty' : 'no-charge') : '';
      });
      typeSel.addEventListener('change', sync);
      sync();
    }

    // ----- moves -----
    const locName = (id) => (id ? store.get('locations', id)?.name || '?' : null);
    const useBadge = (m) => (m.use === 'own-use' ? ui.badge(`Own use${m.ownUseReason ? `: ${OWN_USE_REASON_LABEL[m.ownUseReason] || m.ownUseReason}` : ''}`, 'warning')
      : m.use === 'adjust' ? ui.badge('Count', 'neutral') : m.use === 'receive' ? ui.badge('Received', 'info') : m.reversesId ? ui.badge('Reversal', 'neutral') : null);
    /** What an invoice put on the shelf changes on the invoice. A move in a closed period changes by an opposite move dated today (2.6); any other can be undone. */
    const moveFix = (m) => {
      if (m.billId) return { kind: 'bill', label: 'Open the invoice' };
      if (!isLocked(locks(), 'stockMoves', m, { zone: zone() })) return { kind: 'undo', label: 'Undo move' };
      if (store.list('stockMoves', (x) => x.reversesId === m.id).length) return { kind: 'reversed', label: 'Reversed' };
      return { kind: 'reverse', label: REVERSAL_ACTION.stockMoves };
    };
    const fixMove = async (m) => {
      const fix = moveFix(m);
      if (fix.kind === 'reverse') {
        if (!(await ui.confirmDialog('Record the opposite move dated today? The original stays in its closed month.', { okLabel: REVERSAL_ACTION.stockMoves, danger: false }))) return false;
        reverseLockedMove(store, m, ui.today());
        ui.toast('Reversed today', 'success');
        return true;
      }
      if (fix.kind !== 'undo') return false;
      if (!(await ui.confirmDialog('Undo this move? Stock goes back to where it was.', { okLabel: 'Undo move' }))) return false;
      const reopened = undoMove(store, m);
      ui.toast(reopened ? 'Move undone. The material request is open again.' : 'Move undone');
      return true;
    };
    const moveSheet = (m) => {
      const it = store.get('items', m.itemId);
      const job = m.jobId ? store.get('jobs', m.jobId) : null;
      const fix = moveFix(m);
      const s = ui.openSheet({
        title: it?.name || '(deleted item)', subtitle: `${moveLabel(m, locName)} · ${ui.fmtDate(m.date)}`,
        body: h('div', { class: 'stack' },
          ui.listGroup({},
            ui.listRow({ icon: 'truck', tone: 'blue', title: 'Move', value: moveLabel(m, locName) }),
            ui.listRow({ icon: 'box', tone: 'teal', title: 'Quantity', value: `${ui.fmtNum(m.qty, Number.isInteger(m.qty) ? 0 : 2)} ${it?.unit || ''}`.trim() }),
            ui.listRow({ icon: 'calendar', tone: 'red', title: 'Date', value: ui.fmtDate(m.date) }),
            job ? ui.listRow({ icon: 'briefcase', tone: 'orange', title: [job.number, job.title].filter(Boolean).join(' · '), href: '#/jobs/' + job.id }) : null,
            useBadge(m) ? ui.listRow({ icon: 'receipt', tone: 'gray', title: 'Use', badge: useBadge(m) }) : null,
            m.note ? ui.listRow({ icon: 'pen', tone: 'gray', title: m.note, subtitle: 'Note', multiline: true }) : null),
          fix.kind === 'bill' ? ui.listGroup({ footer: 'It came from a supplier invoice. Change how many went on the shelf there.' }, ctx.on('parts') && auth.can('invoices') && store.get('bills', m.billId) ? ui.listRow({ icon: 'file-text', tone: 'blue', title: fix.label, onClick: () => { s.close(); ctx.nav(`#/parts/bills/${encodeURIComponent(m.billId)}`); } }) : null)
            : fix.kind === 'reversed' ? h('p', { class: 'ios-group-footer' }, 'In a closed period and already reversed.')
            : ui.listGroup({ className: 'inv-danger', footer: fix.kind === 'reverse' ? 'This move is in a closed period: it changes by an opposite move dated today.' : 'Stock goes back to where it was.' },
              ui.listRow({ title: fix.label, danger: fix.kind === 'undo', onClick: async () => { if (await fixMove(m)) s.close(); } }))),
      });
    };
    function drawMoves() {
      const n = needle();
      const all = store.list('stockMoves');
      const moves = all.filter((m) => !n || [store.get('items', m.itemId)?.name, m.note, m.jobId ? store.get('jobs', m.jobId)?.number : ''].join(' ').toLowerCase().includes(n))
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
      if (!moves.length) {
        body.append(ui.empty({ icon: 'truck', title: all.length ? 'No moves match' : 'No stock moves yet', text: all.length ? 'Try an item, a job number or a note.' : 'Record restocking vans, receiving orders and material used on jobs.',
          action: all.length ? null : ui.button('Record move', { variant: 'primary', icon: 'plus', onClick: () => recordMove() }) }));
      } else {
        const byDay = new Map();
        for (const m of moves.slice(0, 300)) { const k = m.date || ''; if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(m); }
        for (const [day, list] of byDay) {
          body.append(ui.listGroup({ header: day ? ui.fmtDate(day) : 'No date', className: 'inv-moves' }, list.map((m) => {
            const it = store.get('items', m.itemId);
            const fix = moveFix(m);
            const qtyN = Number(m.qty) || 0;
            return ui.listRow({
              icon: m.toLocationId && !m.fromLocationId ? 'download' : m.fromLocationId && !m.toLocationId ? 'briefcase' : 'truck',
              tone: m.toLocationId && !m.fromLocationId ? 'green' : m.fromLocationId && !m.toLocationId ? 'orange' : 'blue',
              title: it?.name || '(deleted item)',
              subtitle: [moveLabel(m, locName), m.jobId ? store.get('jobs', m.jobId)?.number || 'job' : null, m.note].filter(Boolean).join(' · '),
              value: `${ui.fmtNum(qtyN, Number.isInteger(qtyN) ? 0 : 2)} ${it?.unit || ''}`.trim(),
              badge: useBadge(m) || (['reverse', 'reversed'].includes(fix.kind) ? h('span', { class: 'inv-lock', title: 'In a closed period' }, ui.icon('lock', 14)) : null),
              onClick: () => moveSheet(m), dataset: { move: m.id },
              swipe: ['reversed', 'bill'].includes(fix.kind) ? [] : [{ label: fix.kind === 'undo' ? 'Undo' : 'Reverse', icon: fix.kind === 'undo' ? 'undo' : 'lock', tone: fix.kind === 'undo' ? 'danger' : 'neutral', onClick: () => fixMove(m) }],
            });
          })));
        }
        if (moves.length > 300) body.append(h('p', { class: 'ios-group-footer' }, `Showing the latest 300 of ${moves.length}. Search to find older moves.`));
      }
      bar({ label: 'Record move', icon: 'truck', onClick: () => recordMove() });
    }

    // ----- count sheets (8.4) -----
    function drawCounts() {
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      const counts = store.list('stockCounts').sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      if (!counts.length) {
        body.append(ui.empty({ icon: 'list', title: 'No counts yet', text: 'Count the shop or a van on a phone (it works offline), then post it to adjust stock.', action: ui.button('New count', { variant: 'primary', icon: 'plus', onClick: () => newCount(ctx, locs) }) }));
      } else {
        body.append(ui.listGroup({ header: 'Counts', className: 'inv-counts',
          footer: 'Count a location on a phone (it works offline), then post it: one adjustment per difference, against what was there when it was counted. Adjustments are never own use.' },
        counts.map((c) => {
          const p = countProgress(c);
          return ui.listRow({
            icon: 'list', tone: c.status === 'posted' ? 'green' : c.status === 'counted' ? 'blue' : 'gray',
            title: store.get('locations', c.locationId)?.name || '—',
            subtitle: `${ui.fmtDate(c.date)} · ${p.counted} of ${p.lines} counted${p.differ ? ` · ${p.differ} differ` : ''}`,
            badge: ui.badge(COUNT_STATUS_LABEL[c.status] || c.status, c.status === 'posted' ? 'success' : c.status === 'counted' ? 'info' : 'neutral'),
            onClick: () => openCount(ctx, c.id), dataset: { count: c.id },
          });
        })));
      }
      bar({ label: 'New count', icon: 'plus', onClick: () => newCount(ctx, locs) });
    }

    // ----- valuation as of a day (8.4) -----
    let valuationAsOf = ui.today();
    function drawValuation() {
      const asOf = h('input', { type: 'date', name: 'asOf', class: 'inv-date', value: valuationAsOf, 'aria-label': 'As of' });
      asOf.addEventListener('change', () => { valuationAsOf = asOf.value || ui.today(); drawBody(); });
      const v = valuationByLocation({ items: store.list('items'), stockMoves: store.list('stockMoves'), locations: store.list('locations'), asOf: valuationAsOf });
      const total = v.reduce((s, x) => s + x.valueCents, 0);
      const exportValuation = () => {
        const esc = (x) => { const s = String(x ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
        const rows = [['Location', 'Item', 'Qty', 'Average cost', 'Value'].join(',')];
        for (const loc of v) for (const l of loc.lines) rows.push([loc.name, l.name, l.qty, ui.centsToInput(l.avgCents), ui.centsToInput(l.valueCents)].map(esc).join(','));
        rows.push(['Total', '', '', '', ui.centsToInput(total)].join(','));
        ui.download(`inventory-${valuationAsOf}.csv`, rows.join('\n'), 'text/csv');
        store.log('export', `Inventory valuation ${valuationAsOf}`, 'items');
      };
      body.append(
        ui.statusCard({ tone: 'neutral', icon: 'dollar', eyebrow: 'Stock value', title: ui.fmtMoney(total, { whole: true }), meta: `At the moving average cost on ${ui.fmtDate(valuationAsOf)}`,
          action: ui.button('Export CSV', { icon: 'download', onClick: exportValuation }) }),
        ui.listGroup({ footer: 'The quantity at each location on that day (today’s stock with later moves rolled back) at the moving average cost then. Items never received through a purchase order use their price-book cost.' },
          h('div', { class: 'ios-row-wrap', role: 'listitem' }, h('label', { class: 'ios-row inv-asof' },
            h('span', { class: ['ios-tile', 'tone-red'], 'aria-hidden': 'true' }, ui.icon('calendar', 18)),
            h('span', { class: 'ios-row-body' }, h('span', { class: 'ios-row-text' }, h('span', { class: 'ios-row-title' }, 'As of')), asOf)))));
      if (!v.length) { body.append(ui.empty({ icon: 'map-pin', compact: true, title: 'No locations', text: 'Add your shop and vans first.' })); return; }
      for (const loc of v) {
        body.append(ui.listGroup({ header: loc.name, action: h('span', { class: 'inv-group-total num' }, ui.fmtMoney(loc.valueCents)), className: 'inv-valuation', footer: loc.lines.length ? null : 'Nothing here on that day.' },
          loc.lines.map((l) => ui.listRow({ title: l.name, subtitle: `${ui.fmtNum(l.qty, Number.isInteger(l.qty) ? 0 : 2)} × ${ui.fmtMoney(l.avgCents)}`, value: ui.fmtMoney(l.valueCents) }))));
      }
    }

    // ----- locations -----
    function drawLocations() {
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      const items = store.list('items');
      if (!locs.length) {
        body.append(ui.empty({ icon: 'map-pin', title: 'No locations', text: 'Add your shop, each van, and any site containers.', action: ui.button('New location', { variant: 'primary', icon: 'plus', onClick: () => editLocation() }) }));
      } else {
        body.append(ui.listGroup({ header: `${locs.length} location${locs.length === 1 ? '' : 's'}`, className: 'inv-locations' }, locs.map((l) => {
          const units = items.reduce((s, i) => s + (Number(i.stock?.[l.id]) || 0), 0);
          const value = items.reduce((s, i) => s + (Number(i.stock?.[l.id]) || 0) * (i.costCents || 0), 0);
          return ui.listRow({
            icon: l.kind === 'van' ? 'truck' : l.kind === 'site' ? 'map-pin' : 'home', tone: l.kind === 'van' ? 'blue' : l.kind === 'site' ? 'red' : 'gray',
            title: l.name, subtitle: `${l.kind ? l.kind[0].toUpperCase() + l.kind.slice(1) : 'Location'} · ${ui.fmtNum(units)} units`,
            value: ui.fmtMoney(value, { whole: true }),
            onClick: () => editLocation(l), dataset: { location: l.id },
            swipe: [{ label: 'Stock', icon: 'box', tone: 'info', onClick: () => { locFilter = l.id; tab = 'stock'; history.replaceState(null, '', '#/inventory/stock?loc=' + encodeURIComponent(l.id)); draw(); } }],
          });
        })));
      }
      body.append(tools(ui.listRow({ icon: 'qr', tone: 'gray', title: 'Print bin labels', subtitle: 'A QR sticker per shop, van and bin', href: labelsHref('bins') })));
      bar({ label: 'New location', icon: 'plus', onClick: () => editLocation() });
    }
    function editLocation(l) {
      const isNew = !l;
      ui.formSheet({
        title: isNew ? 'New location' : l.name,
        submitLabel: isNew ? 'Add location' : 'Save',
        fields: [
          { label: 'Name', name: 'name', value: l?.name || '', required: true },
          { label: 'Kind', name: 'kind', type: 'select', value: l?.kind || 'van', options: ['shop', 'van', 'site'] },
        ],
        extra: isNew ? null : h('a', { class: 'btn sm ghost', href: '#/inventory/stock?loc=' + encodeURIComponent(l.id) }, ui.icon('box', 16), h('span', null, `What is in ${l.name}`)),
        danger: isNew ? null : { label: 'Delete location', onClick: () => deleteLocation(l) },
        onSubmit: (v) => { if (isNew) store.add('locations', v); else store.update('locations', l.id, v); ui.toast('Location saved', 'success'); },
      });
    }
    async function deleteLocation(l) {
      const items = store.list('items', (i) => Number(i.stock?.[l.id]) > 0);
      const msg = items.length ? `${l.name} still holds stock of ${items.length} item${items.length > 1 ? 's' : ''}. Deleting it removes that stock from the counts.` : `Delete ${l.name}?`;
      if (!(await ui.confirmDialog(msg, { okLabel: 'Delete' }))) return;
      for (const i of store.list('items', (x) => x.stock && l.id in x.stock)) {
        const stock = { ...i.stock }; delete stock[l.id];
        store.update('items', i.id, { stock }, { silent: true });
      }
      store.remove('locations', l.id);
      ui.toast('Location deleted');
    }

    // ----- auto-reorder: low stock -> draft purchase orders -----
    async function draftRestock() {
      const suggestions = reorderSuggestions(store.list('items'), { onHandTotal: itemTotal });
      if (!suggestions.length) { ui.toast('Nothing is below its reorder point', 'info'); return; }
      const groups = ordersFromReorder(suggestions);
      const noSupplier = groups.some((g) => !g.vendorId);
      if (!(await ui.confirmDialog(
        `Draft ${groups.length} purchase order${groups.length === 1 ? '' : 's'} to restock ${suggestions.length} low item${suggestions.length === 1 ? '' : 's'}, grouped by preferred supplier?`
        + (noSupplier ? ' Items with no supplier set go on one PO you can assign.' : ''),
        { title: 'Draft restock POs', okLabel: 'Draft POs', danger: false }))) return;
      const made = [];
      for (const g of groups) made.push(store.add('purchaseOrders', { ...newPurchaseOrder({ number: takePoNumber(store), vendorId: g.vendorId, today: ui.today() }), status: 'draft', lines: g.lines }));
      store.log('create', `Drafted ${made.length} restock PO(s) for ${suggestions.length} low item(s)`, 'purchaseOrders');
      ui.toast(`Drafted ${made.length} PO${made.length === 1 ? '' : 's'}: review them in Purchasing`, 'success', 3500);
      ctx.nav('#/purchasing/orders');
    }

    // ----- scan a sticker / barcode to jump to an item or bin -----
    function scanToFind() {
      openScanner(ui, {
        title: 'Scan item or bin',
        hint: 'Scan a Fishtape QR sticker, or a product barcode saved on an item.',
        onCode: (code) => {
          const hit = resolveScan(code, store.list('items'), { locations: store.list('locations') });
          if (!hit) { ui.toast('No item or bin matches that code', 'error', 2500); return; }
          if (hit.kind === 'location') { ui.toast(`Bin: ${hit.location.name}`, 'info', 2200); locFilter = hit.location.id; tab = 'stock'; draw(); return; }
          recordMove({ itemId: hit.id });
        },
      });
    }

    root.append(ui.page(withStock
      ? { title: 'Inventory', subtitle: 'Price book, stock in the shop and vans, and what moved where', className: 'inv-page', search }
      : { title: 'Price book', subtitle: 'Your items with cost and sell prices', className: 'inv-page', search }, tabHost, body, barHost));
    draw();
    if (tab === 'counts' && ctx.params[1]) openCount(ctx, ctx.params[1]);
    // Redraw on data changes, but not under an open sheet (it would steal the form);
    // changes made from a sheet are drawn once the sheet closes.
    let dirty = false;
    const overlay = () => document.querySelector('.sheet, .dialog');
    const unsub = store.on('*', (e) => {
      if (!['items', 'locations', 'stockMoves', 'stockCounts', 'settings'].includes(e.coll)) return;
      if (overlay()) dirty = true; else drawBody();
    });
    const obs = new MutationObserver(() => { if (dirty && !overlay()) { dirty = false; drawBody(); } });
    obs.observe(document.body, { childList: true });
    return () => { unsub(); obs.disconnect(); };
  },
};

// ----- printable QR stickers for bins (locations) and items: #/inventory/labels?kind=items|bins -----
function ensureLabelStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/inventory-labels.css"]')) return;
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/inventory-labels.css'; document.head.append(link);
}
function invUrl(hashPath) {
  let base = BRAND.appOrigin || '';
  if (!base && typeof location !== 'undefined' && location.origin && location.origin !== 'null') base = location.origin;
  return `${String(base || '').replace(/\/+$/, '')}/${String(hashPath).replace(/^\/+/, '')}`;
}
function labelsPage(root, ctx, kind) {
  const { store, ui } = ctx;
  const { h } = ui;
  ensureLabelStyles();
  let itemFilter = 'stocked'; // all | stocked | low
  const labelCard = (payload, name, sub) => h('div', { class: 'inv-label' },
    qrSvgNode(payload, { label: name }),
    h('div', { class: 'inv-label-txt' }, h('div', { class: 'inv-label-name' }, name), sub ? h('div', { class: 'inv-label-sub' }, sub) : null));
  const grid = h('div', { class: 'inv-labels' });
  const countLine = h('p', { class: 'ios-group-footer no-print inv-label-count' });
  const drawGrid = () => {
    ui.clear(grid);
    if (kind === 'bins') {
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      countLine.textContent = `${locs.length} sticker${locs.length === 1 ? '' : 's'}`;
      if (!locs.length) { grid.append(ui.empty({ icon: 'map-pin', title: 'No locations', text: 'Add a shop, van or bin first.' })); return; }
      grid.append(...locs.map((l) => labelCard(invUrl('#/inventory/stock?loc=' + encodeURIComponent(l.id)), l.name, (l.kind || 'location'))));
    } else {
      let items = store.list('items');
      if (itemFilter === 'stocked') items = items.filter((i) => itemTotal(i) > 0);
      else if (itemFilter === 'low') items = items.filter(isLow);
      items = items.sort((a, b) => a.name.localeCompare(b.name));
      countLine.textContent = `${items.length} sticker${items.length === 1 ? '' : 's'}`;
      if (!items.length) { grid.append(ui.empty({ icon: 'box', title: 'No items', text: 'Nothing matches this filter.' })); return; }
      grid.append(...items.map((i) => labelCard(invUrl('#/inventory/book?q=' + encodeURIComponent(i.barcode || i.sku || i.name)), i.name, i.barcode || i.sku || '')));
    }
  };
  const seg = kind === 'items' && stockOn(store)
    ? ui.segmented([{ id: 'stocked', label: 'In stock' }, { id: 'low', label: 'Low stock' }, { id: 'all', label: 'All items' }], itemFilter,
      (id) => { itemFilter = id; drawGrid(); }, { label: 'Which items', className: 'inv-seg no-print' })
    : null;
  if (!seg) itemFilter = 'all';
  root.append(ui.page({
    title: kind === 'bins' ? 'Bin labels' : 'Item labels', subtitle: 'Each sticker’s QR opens it in Fishtape. Stick them on bins, shelves and reels.',
    back: { href: kind === 'bins' ? '#/inventory/locations' : '#/inventory/book', label: stockOn(store) ? 'Inventory' : 'Price book' }, className: 'inv-labels-page',
  }, seg, countLine, grid, ui.actionBar({ label: 'Print', icon: 'printer', onClick: () => window.print() })));
  drawGrid();
}

function margin(i) {
  if (!i.priceCents) return null;
  return ((i.priceCents - (i.costCents || 0)) / i.priceCents) * 100;
}
function marginCell(ui, i) {
  const m = margin(i);
  if (m == null) return '—';
  return ui.h('span', { class: m < 20 ? 'inv-margin-low' : null }, `${ui.fmtNum(m, 0)}%`);
}

function moveLabel(m, locName) {
  const from = locName(m.fromLocationId), to = locName(m.toLocationId);
  if (from && to) return `${from} → ${to}`;
  if (to) return `Received → ${to}`;
  if (from) return `${from} → used${m.jobId ? ' on job' : ''}`;
  return '—';
}

/** Apply a move form to item stock and record it. Returns { error } or { move, warning }. */
export function applyMove(store, v) {
  const qty = Number(v.qty);
  if (!(qty > 0)) return { error: 'Quantity must be above zero' };
  const it = store.get('items', v.itemId);
  if (!it) return { error: 'Pick an item' };
  const type = v.type || 'transfer';
  const from = type === 'receive' ? null : v.fromLocationId || null;
  const to = type === 'use' ? null : v.toLocationId || null;
  if (type === 'transfer' && (!from || !to)) return { error: 'A transfer needs both a from and a to location' };
  if (type === 'transfer' && from === to) return { error: 'From and to are the same location' };
  if (type === 'receive' && !to) return { error: 'Pick the location receiving the stock' };
  if (type === 'use' && !from) return { error: 'Pick the location the stock came from' };
  const stock = { ...(it.stock || {}) };
  let warning = null;
  if (from) {
    const have = Number(stock[from]) || 0;
    if (have < qty) warning = `Only ${have} recorded at that location, so it is now negative. Count it when you can.`;
    stock[from] = have - qty;
  }
  if (to) stock[to] = (Number(stock[to]) || 0) + qty;
  store.update('items', it.id, { stock }, { summary: `stock ${it.name}` });
  const move = store.add('stockMoves', {
    itemId: it.id, fromLocationId: from, toLocationId: to, qty, jobId: v.jobId || null, date: v.date || new Date().toISOString().slice(0, 10), note: v.note || '',
    // Release 1 tags (3.5): job use or own use with its reason, and the cost code.
    ...(v.use ? { use: v.use } : {}), ...(v.use === 'own-use' ? { ownUseReason: v.ownUseReason || 'other' } : {}), ...(v.costCodeId ? { costCodeId: v.costCodeId } : {}),
  });
  return { move, warning };
}

/**
 * A move in a closed period changes by the opposite move dated today (r1-get-paid.md 2.6): from where
 * it went, back to where it came from, with reversesId. A use on a job comes back as a return.
 */
export function reverseLockedMove(store, m, today) {
  const it = store.get('items', m.itemId);
  if (it) {
    const stock = { ...(it.stock || {}) };
    if (m.fromLocationId) stock[m.fromLocationId] = (Number(stock[m.fromLocationId]) || 0) + Number(m.qty);
    if (m.toLocationId) stock[m.toLocationId] = (Number(stock[m.toLocationId]) || 0) - Number(m.qty);
    store.update('items', it.id, { stock }, { summary: `reverse stock move ${it.name}` });
  }
  return store.add('stockMoves', {
    itemId: m.itemId || null, fromLocationId: m.toLocationId || null, toLocationId: m.fromLocationId || null, qty: Number(m.qty), jobId: m.jobId || null,
    date: today, reversesId: m.id, ...(m.use === 'own-use' ? { use: 'own-use', ownUseReason: m.ownUseReason || 'other' } : {}), ...(m.costCodeId ? { costCodeId: m.costCodeId } : {}),
    note: `Reverses the move of ${m.date || ''}`.trim(),
  });
}

// ---- count sheets (r1-get-paid.md 8.4) ---------------------------------------------------------

function newCount(ctx, locs) {
  const { store, ui } = ctx;
  if (!locs.length) { ui.toast('Add a location first', 'error'); return; }
  ui.formSheet({
    title: 'New count',
    submitLabel: 'Start counting',
    fields: [
      { label: 'Location', name: 'locationId', type: 'select', value: locs.find((l) => l.kind === 'van')?.id || locs[0].id, options: locs.map((l) => ({ value: l.id, label: l.name })), span: true },
      { label: 'Date', name: 'date', type: 'date', value: ui.today(), required: true },
      { label: 'List every item, not only what should be there', name: 'all', type: 'checkbox', value: false, span: true },
    ],
    onSubmit: (v) => {
      const sheet = countSheet({ items: store.list('items'), locationId: v.locationId, date: v.date || ui.today(), all: v.all });
      if (!sheet.lines.length) { ui.toast('Nothing is recorded at that location: tick "List every item"', 'error', 4000); return false; }
      const rec = store.add('stockCounts', sheet);
      setTimeout(() => openCount(ctx, rec.id), 0);
    },
  });
}

/**
 * The count sheet on a phone: type what is there (saved as you go, offline), "Done counting" stamps
 * the moment, and a manager posts it: one adjustment move per difference, against the quantity at
 * that moment. Exported for screens that let a van owner count their own van.
 */
export function openCount(ctx, id) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const count = store.get('stockCounts', id);
  if (!count) { ui.toast('This count no longer exists', 'error'); return; }
  const items = new Map(store.list('items').map((i) => [i.id, i]));
  const loc = store.get('locations', count.locationId);
  const editable = ['draft', 'counted'].includes(count.status);
  const canPost = auth.can('inventory') && auth.isManager();
  const lines = (count.lines || []).map((l) => ({ ...l }));
  const byItem = new Map(); // itemId -> { line, input, show } so a scan can bump the right row
  let timer = null;
  const save = () => { clearTimeout(timer); timer = null; store.update('stockCounts', id, { lines }, { summary: `count ${loc?.name || ''}` }); };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 600); };
  const rows = lines.map((l) => {
    const it = items.get(l.itemId);
    const diff = h('span', { class: 'diff' });
    const show = () => {
      const c = l.countedQty;
      const d = c == null || c === '' ? null : Math.round((Number(c) - Number(l.expectedQty || 0)) * 1000) / 1000;
      diff.textContent = d == null ? '' : d === 0 ? 'matches' : `${d > 0 ? '+' : ''}${d}`;
      diff.className = ['diff', d ? 'off' : null].filter(Boolean).join(' ');
    };
    const input = h('input', { class: 'input num', type: 'number', step: 'any', min: '0', inputmode: 'decimal', value: l.countedQty ?? '', readonly: !editable, 'aria-label': `${it?.name || 'Item'} counted` });
    input.addEventListener('input', () => { l.countedQty = input.value === '' ? null : Number(input.value); show(); later(); });
    show();
    byItem.set(l.itemId, { line: l, input, show });
    return h('div', { class: 'cnt-line', dataset: { item: l.itemId } },
      h('div', null, h('strong', null, it?.name || 'Deleted item'), h('div', { class: 'muted' }, `expected ${l.expectedQty} ${it?.unit || ''}`)), input, diff);
  });
  const sheet = ui.openSheet({
    title: `Count: ${loc?.name || 'location'} · ${ui.fmtDate(count.date)}`,
    wide: true,
    body: h('div', { class: 'stack' },
      h('p', { class: 'muted' }, editable ? 'Type what is there. It saves as you go and works offline.' : `${COUNT_STATUS_LABEL[count.status] || count.status}.`),
      h('div', { class: 'cnt-lines' }, rows)),
    onClose: () => { if (timer) save(); },
    actions: [
      editable ? ui.button('Scan to count', { icon: 'qr', onClick: () => openScanner(ui, {
        title: 'Scan to count', continuous: true,
        hint: 'Scan each item once per unit on hand — it adds to the count. Close when you are done.',
        onCode: (code) => {
          const found = resolveScan(code, store.list('items'));
          if (!found || found.kind === 'location') { ui.toast('No matching item', 'error', 1500); return; }
          const entry = byItem.get(found.id);
          if (!entry) { ui.toast(`${found.name} isn’t on this count sheet`, 'error', 2200); return; }
          entry.line.countedQty = (Number(entry.line.countedQty) || 0) + 1;
          entry.input.value = String(entry.line.countedQty);
          entry.show(); later();
        },
      }) }) : null,
      editable && count.status !== 'posted' ? ui.button('Void', { variant: 'ghost danger', onClick: async () => {
        if (!(await ui.confirmDialog('Void this count? Nothing is adjusted.', { okLabel: 'Void' }))) return;
        clearTimeout(timer); timer = null;
        store.update('stockCounts', id, { status: 'void' });
        sheet.close();
      } }) : null,
      h('span', { class: 'grow' }),
      editable && count.status === 'draft' ? ui.button('Done counting', { onClick: () => {
        clearTimeout(timer); timer = null;
        store.update('stockCounts', id, { lines, status: 'counted', countedAt: new Date().toISOString(), countedBy: String(auth.who().name || '').slice(0, 120) || null });
        ui.toast(canPost ? 'Counted. Post it to adjust stock.' : 'Counted. The office posts it.', 'success');
        sheet.close();
      } }) : null,
      editable && canPost ? ui.button('Post', { variant: 'primary', icon: 'check', onClick: async () => {
        clearTimeout(timer); timer = null;
        const cur = { ...store.get('stockCounts', id), lines, countedAt: store.get('stockCounts', id)?.countedAt || new Date().toISOString() };
        const problems = countProblems(cur);
        if (problems.length) { ui.toast(problems[0], 'error', 4000); return; }
        const adj = countAdjustments(cur, { items: store.list('items'), stockMoves: store.list('stockMoves') });
        if (!(await ui.confirmDialog(adj.length ? `Post ${adj.length} adjustment${adj.length === 1 ? '' : 's'} to ${loc?.name || 'this location'}?` : 'Everything matches. Post the count?', { okLabel: 'Post', danger: false }))) return;
        const moveIds = postCount(store, cur, adj);
        store.update('stockCounts', id, { lines, status: 'posted', countedAt: cur.countedAt, postedAt: new Date().toISOString(), postedBy: String(auth.who().name || '').slice(0, 120) || null, moveIds });
        ui.toast(`Posted${adj.length ? `: ${adj.length} adjustment${adj.length === 1 ? '' : 's'}` : ''}`, 'success');
        sheet.close();
      } }) : null,
    ].filter(Boolean),
  });
}

/** Apply a count's adjustments: each item's stock at the location moves by the difference, one move each. */
export function postCount(store, count, adjustments) {
  const ids = [];
  for (const a of adjustments) {
    const it = store.get('items', a.itemId);
    if (!it) continue;
    const stock = { ...(it.stock || {}) };
    stock[count.locationId] = Math.round(((Number(stock[count.locationId]) || 0) + a.diff) * 1000) / 1000;
    store.update('items', it.id, { stock }, { summary: `count ${it.name}` });
    ids.push(store.add('stockMoves', a.move).id);
  }
  return ids;
}

/**
 * Undo a move: stock goes back, the move goes, and a material request it fulfilled ("From stock")
 * opens again, so it is neither left pointing at a missing move nor billed or costed as used.
 * Returns how many requests were reopened.
 */
export function undoMove(store, m) {
  reverseMove(store, m);
  store.remove('stockMoves', m.id);
  const reqs = store.list('materialRequests', (r) => r.stockMoveId === m.id);
  for (const r of reqs) store.update('materialRequests', r.id, reopenAfterUndo(r), { summary: 'stock move undone' });
  return reqs.length;
}

export function reverseMove(store, m) {
  const it = store.get('items', m.itemId);
  if (!it) return;
  const stock = { ...(it.stock || {}) };
  if (m.fromLocationId) stock[m.fromLocationId] = (Number(stock[m.fromLocationId]) || 0) + Number(m.qty);
  if (m.toLocationId) stock[m.toLocationId] = (Number(stock[m.toLocationId]) || 0) - Number(m.qty);
  store.update('items', it.id, { stock }, { summary: `undo stock move ${it.name}` });
}
