// Supplier price-list import (#/pricelists): paste or upload a distributor price file (EECOL,
// Westburne, …), map its columns, and update the price book's costs by part number. The pragmatic
// path that works today without a distributor API. Pure logic: js/lib/pricelist.js.
import { parseCsv, guessMapping, planUpdate, summarize } from '../lib/pricelist.js';
import { moneyFormatter } from '../lib/money.js';
import { card, note } from '../lib/money-ui.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/pricelists.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/pricelists.css';
  document.head.append(link);
}

export default {
  id: 'pricelists',
  title: 'Price lists',
  icon: 'box',
  group: 'money',
  perm: 'inventory',
  render(root, ctx) { loadCss(); return importView(root, ctx); },
};

function importView(root, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const vendors = store.list('vendors').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const state = { parsed: null, mapping: null, supplier: '', createMissing: false, updateSell: false };

  const stage = h('div');
  let bar = h('span', { class: 'mx-bar-slot', hidden: true });
  const setBar = (b) => { const next = b ? ui.actionBar(b) : h('span', { class: 'mx-bar-slot', hidden: true }); bar.replaceWith(next); bar = next; };

  const supplierField = h('select', { class: 'mx-inline', 'aria-label': 'Supplier' },
    h('option', { value: '' }, 'Optional'),
    vendors.map((v) => h('option', { value: v.name }, v.name)));
  supplierField.addEventListener('change', () => { state.supplier = supplierField.value; });

  const textarea = h('textarea', { class: 'input pl-paste', rows: 6, placeholder: 'Paste the price file here (CSV), or choose a .csv file', 'aria-label': 'Price file' });
  const file = h('input', { type: 'file', accept: '.csv,text/csv,text/plain', class: 'pl-file', 'aria-label': 'Choose a .csv file' });
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { textarea.value = String(reader.result || ''); doParse(); };
    reader.onerror = () => ui.toast('Could not read that file', 'error');
    reader.readAsText(f);
  });

  function doParse() {
    const parsed = parseCsv(textarea.value);
    if (!parsed.headers.length) { ui.toast('No columns found — is this CSV?', 'error'); return; }
    state.parsed = parsed;
    state.mapping = guessMapping(parsed.headers);
    drawStage();
  }

  const colSelect = (label, key) => {
    const sel = h('select', { class: 'mx-inline', 'aria-label': label },
      h('option', { value: '-1' }, '—'),
      state.parsed.headers.map((hh, i) => h('option', { value: String(i), selected: state.mapping[key] === i }, hh || `Column ${i + 1}`)));
    sel.addEventListener('change', () => { state.mapping[key] = Number(sel.value); drawStage(); });
    return ui.listRow({ title: label, accessory: sel });
  };

  function drawStage() {
    ui.clear(stage);
    stage.append(
      ui.listGroup({ header: '1. The price file' }, ui.listRow({ icon: 'truck', tone: 'blue', title: 'Supplier', accessory: supplierField })),
      card(ui, { footer: 'EECOL, Westburne and most distributors can send a CSV. Part numbers are matched to your price book.' }, textarea, h('label', { class: 'pl-fileline' }, ui.icon('upload', 18), h('span', null, 'Choose a .csv file'), file)));

    if (!state.parsed) { setBar({ label: 'Read the file', icon: 'check', onClick: doParse, dataset: { primary: 'parse' } }); return; }
    const { mapping, parsed } = state;
    stage.append(ui.listGroup({ header: '2. Match the columns', footer: `${parsed.rows.length} rows. Tell Fishtape which column is the part number and which is your cost.` },
      colSelect('Part number (SKU)', 'sku'),
      colSelect('Description', 'description'),
      colSelect('Your cost', 'cost'),
      colSelect('List / sell (optional)', 'price')));

    if (mapping.sku < 0 || mapping.cost < 0) {
      stage.append(note(ui, 'Pick at least the part number and cost columns.', { tone: 'neutral' }));
      setBar({ label: 'Read the file again', icon: 'check', onClick: doParse, dataset: { primary: 'parse' } });
      return;
    }

    const plan = planUpdate({ rows: parsed.rows, mapping, items: store.list('items') });
    const changed = plan.matched.filter((m) => m.changed);
    const sellBox = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: state.updateSell, 'aria-label': 'Also set sell price from the list column' });
    sellBox.addEventListener('change', () => { state.updateSell = sellBox.checked; });
    const createBox = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: state.createMissing, 'aria-label': 'Create new items for unmatched part numbers' });
    createBox.addEventListener('change', () => { state.createMissing = createBox.checked; });

    stage.append(
      note(ui, summarize(plan), { tone: 'info', className: 'pl-summary' }),
      ui.listGroup({ header: '3. Preview', className: 'mx-list', footer: changed.length > 8 ? `The first 8 of ${changed.length} cost changes.` : null },
        changed.length ? changed.slice(0, 8).map((m) => ui.listRow({
          title: m.name || m.sku, subtitle: `Part # ${m.sku}`,
          value: `${m.oldCostCents == null ? '—' : money(m.oldCostCents)} → ${money(m.costCents)}`, chevron: false,
        })) : ui.listRow({ title: 'No cost changes to existing items', chevron: false })),
      ui.listGroup({ header: 'Options' },
        ui.listRow({ title: 'Also set sell price', subtitle: mapping.price < 0 ? 'No list column mapped' : 'From the file\'s list column', accessory: sellBox, multiline: true }),
        ui.listRow({ title: `Create ${plan.unmatched.length} new item${plan.unmatched.length === 1 ? '' : 's'}`, subtitle: 'For part numbers not in the price book', accessory: createBox, multiline: true })));
    setBar({ label: 'Apply to price book', icon: 'check', onClick: () => apply(plan), dataset: { primary: 'apply' } });
  }

  function apply(plan) {
    const today = ui.today();
    const supplier = state.supplier || null;
    let updated = 0; let created = 0;
    for (const m of plan.matched) {
      if (!m.changed && !supplier) continue;
      const patch = { costCents: m.costCents, lastCostUpdate: today };
      if (supplier) { patch.supplier = supplier; patch.supplierSku = m.sku; }
      if (state.updateSell && m.priceCents != null) patch.priceCents = m.priceCents;
      store.update('items', m.id, patch, { summary: `Price update${supplier ? ` from ${supplier}` : ''}` });
      updated++;
    }
    if (state.createMissing) {
      const markup = store.settings().markupPct || 0;
      for (const u of plan.unmatched) {
        store.add('items', {
          sku: u.sku, name: u.description || u.sku, category: 'Imported',
          costCents: u.costCents, priceCents: state.updateSell && u.priceCents != null ? u.priceCents : Math.round(u.costCents * (1 + markup / 100)),
          labourHours: 0, ...(supplier ? { supplier, supplierSku: u.sku } : {}), lastCostUpdate: today,
        });
        created++;
      }
    }
    ui.toast(`Updated ${updated} item${updated === 1 ? '' : 's'}${created ? `, created ${created}` : ''}.`, 'success', 5000);
    state.parsed = null; textarea.value = ''; drawStage();
  }

  root.append(ui.page({ title: 'Price lists', subtitle: 'Update price-book costs from a supplier file', className: 'is-reading mx-page pl-page' }, stage, bar));
  drawStage();
}
