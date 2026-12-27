// Parts & prices: the parts list (#/parts/prices), price changes (#/parts/changes) and one part
// (#/parts/item/:key): what it costs now, what it cost before, who sells it for less, every purchase.
import { loadApex, seriesColors, token } from './apex.js';
import { toCSV } from './csv.js';
import { card, plural, summary } from './money-ui.js';
import { fmtUnitPrice, mergeItems, partCsvRow, PART_CSV, partMatches, priceChanges, PURCHASE_CSV, purchaseCsvRow, savings, supplierFamily, unitLabel } from './parts.js';
import { addItemSheet, billHref, canEdit, changeBadge, jobNames, linkNumber, pagedList, partHref, partsOf, pctText, pickItem, priceText, qtyText, qtyUnit, searchSheet, shortDate, updateCost, usTotal, vendorNames } from './parts-ui.js';

/** The same day `months` ago, YYYY-MM-DD. */
export function monthsAgo(today, months) {
  const [y, m, d] = today.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
const PERIODS = [{ id: '3', label: '3 months' }, { id: '12', label: '12 months' }, { id: 'all', label: 'All' }];
const since = (ctx, id) => (id === 'all' ? '' : monthsAgo(ctx.ui.today(), Number(id)));
const supplierName = (names, p) => names.get(p?.vendorId) || p?.supplier || 'Unknown supplier';

// ---- the list ---------------------------------------------------------------------------------------------

const SORTS = [{ id: 'recent', label: 'Last bought' }, { id: 'spent', label: 'Most spent' }, { id: 'often', label: 'Bought most often' }, { id: 'name', label: 'Name' }];
export function pricesView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  let q = ctx.query.q || '', supplier = ctx.query.supplier || '', sort = 'recent', only = ctx.query.show || 'all';
  const parts = partsOf(ctx), names = vendorNames(store);
  const el = h('div'), list = h('div'), count = h('span', { class: 'pt-count', role: 'status' });
  if (!parts.length) {
    h(el, null, ui.empty({ icon: 'box', title: 'No parts yet', text: 'File a supplier invoice and every item on it shows here with its price.', action: ui.button('Add an invoice', { variant: 'primary', href: '#/parts' }) }),
      canEdit(ctx) ? h('p', { class: 'pt-under' }, h('a', { href: '#/parts/import' }, 'Or bring in past purchases from a spreadsheet')) : null);
    return { el, off: () => {} };
  }
  const cmp = { recent: null, spent: (a, b) => b.spentCents - a.spentCents, often: (a, b) => b.count - a.count, name: (a, b) => a.name.localeCompare(b.name) };
  const shown = () => {
    const rows = parts.filter((p) => (!supplier || p.suppliers.some((s) => s.vendorId === supplier)) && (only !== 'new' || !p.item) && partMatches(p, q, { vendorNames: names }));
    return cmp[sort] ? [...rows].sort(cmp[sort]) : rows;
  };
  const draw = () => {
    const rows = shown();
    count.textContent = plural(rows.length, 'part');
    ui.clear(list).append(rows.length ? pagedList(ui, rows, (p) => ui.listRow({
      icon: 'box', tone: p.item ? 'blue' : 'gray', title: p.name,
      subtitle: [p.item?.sku || p.partNos[0], p.last ? `${supplierName(names, p.last)}, ${shortDate(ui, p.last.date)}` : 'Credits only'].filter(Boolean).join(' · '),
      value: priceText(p.last?.price, p.unit), badge: changeBadge(ui, p.changePct), href: partHref(p.key), dataset: { part: p.key },
    }), { className: 'pt-prices' }) : ui.empty({ compact: true, icon: 'search', title: 'No part matches', text: 'Try part of the name, a part number or a supplier.' }));
  };
  const sup = [...new Set(parts.flatMap((p) => p.suppliers.map((s) => s.vendorId)).filter(Boolean))].map((id) => [id, names.get(id) || 'Supplier']).sort((a, b) => a[1].localeCompare(b[1]));
  if (supplier && !sup.some(([id]) => id === supplier)) supplier = '';
  const select = (label, value, options, on) => { const s = h('select', { class: 'mx-inline', 'aria-label': label }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t))); s.addEventListener('change', () => { on(s.value); draw(); }); return s; };
  const loose = parts.filter((p) => !p.item).length;
  el.append(ui.searchField({ placeholder: 'Part, number or supplier', value: q, onInput: (v) => { q = v; draw(); } }),
    h('div', { class: 'pt-filters' }, sup.length > 1 ? select('Supplier', supplier, [['', 'Every supplier'], ...sup], (v) => { supplier = v; }) : null, select('Sort by', sort, SORTS.map((s) => [s.id, s.label]), (v) => { sort = v; }),
      loose && loose < parts.length ? select('Show', only, [['all', 'All parts'], ['new', `Not in price book (${loose})`]], (v) => { only = v; }) : null, count,
      ui.button('CSV', { icon: 'download', size: 'sm', title: 'Download these parts as a spreadsheet', onClick: () => ui.download(`Parts and prices ${ui.today()}.csv`, `﻿${toCSV([PART_CSV, ...shown().map((p) => partCsvRow(p, names))])}`, 'text/csv') })), list);
  draw();
  return { el, off: () => {} };
}

// ---- what changed --------------------------------------------------------------------------------------------

export function changesView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  let period = '3';
  const parts = partsOf(ctx), names = vendorNames(store), body = h('div');
  const row = (c) => ui.listRow({ icon: c.changePct > 0 ? 'chevron-up' : 'chevron-down', tone: c.changePct > 0 ? 'red' : 'green', title: c.part.name, subtitle: `${fmtUnitPrice(c.from)} to ${priceText(c.to, c.part.unit)}, ${supplierName(names, c.part.last)}, ${shortDate(ui, c.date)}`, badge: changeBadge(ui, c.changePct), href: partHref(c.part.key), multiline: true });
  const draw = () => {
    const from = since(ctx, period), all = priceChanges(parts, { since: from }), up = all.filter((c) => c.changePct > 0), down = all.filter((c) => c.changePct < 0), save = savings(parts, { since: from });
    const extra = up.reduce((s, c) => s + Math.max(0, c.impactCents), 0), could = save.reduce((s, x) => s + x.saveCents, 0);
    ui.clear(body).append(...[
      summary(ui, [{ label: 'Went up', value: String(up.length), hint: extra ? `${ui.fmtMoney(extra)} more on the last orders` : null, tone: up.length ? 'danger' : null }, { label: 'Went down', value: String(down.length), tone: down.length ? 'success' : null }, { label: 'Cheaper elsewhere', value: ui.fmtMoney(could), hint: could ? 'on your last orders' : null }]),
      save.length ? ui.listGroup({ header: 'Another supplier charged less', footer: 'Compares the last price each supplier charged you. Prices move, so ask before you switch.' }, save.slice(0, 15).map((x) => ui.listRow({ icon: 'dollar', tone: 'green', title: x.part.name, subtitle: `${supplierName(names, x.best)} ${priceText(x.best.price, x.part.unit)} on ${shortDate(ui, x.best.date)}, you last paid ${fmtUnitPrice(x.part.last.price)} at ${supplierName(names, x.part.last)}`, value: `${ui.fmtMoney(x.saveCents)} less`, multiline: true, href: partHref(x.part.key) }))) : null,
      up.length ? pagedList(ui, up, row, { step: 25, header: `Went up (${up.length})` }) : null,
      down.length ? pagedList(ui, down, row, { step: 25, header: `Went down (${down.length})` }) : null,
      !all.length && !save.length ? ui.empty({ icon: 'activity', title: 'No price changes', text: parts.length ? 'Nothing you bought more than once changed price in this time.' : 'Changes show here once you have bought the same part twice.' }) : null].filter(Boolean));
  };
  draw();
  return { el: h('div', null, ui.segmented(PERIODS, period, (p) => { period = p; draw(); }, { label: 'Period', className: 'mx-seg' }), body), off: () => {} };
}

// ---- one part -------------------------------------------------------------------------------------------------

export function renderItem(root, ctx, key) {
  const { ui, store } = ctx;
  const { h } = ui;
  const host = h('div');
  const wrap = h('div');
  root.append(wrap);
  let chart = null, gone = false, run = 0;
  const dropChart = () => { try { chart?.destroy(); } catch { /* already gone */ } chart = null; };
  const draw = () => {
    dropChart();
    let k = key;
    const parts = partsOf(ctx, { all: key.startsWith('item:') });
    let p = parts.find((x) => x.key === k);
    // It was merged or added to the price book since this link was made.
    if (!p && k.startsWith('item:')) { const it = store.get('items', k.slice(5)); if (it?.mergedInto) p = parts.find((x) => x.key === `item:${it.mergedInto}`); }
    ui.clear(wrap);
    if (!p) {
      const [, fam, n] = /^sup:([^:]*):(.*)$/.exec(k) || [];
      const it = n && store.list('items').find((i) => !i.mergedInto && (i.supplierParts || []).some((s) => s.supplier === fam && String(s.partNo).toUpperCase().replace(/[^A-Z0-9]/g, '') === n));
      if (it) { location.replace(partHref(`item:${it.id}`)); return; }
      wrap.append(ui.page({ title: 'Part not found', back: { href: '#/parts/prices', label: 'Prices' } }, ui.empty({ icon: 'box', title: 'No purchases of this part', text: 'Its invoice may have been voided or changed.', action: ui.button('All parts', { href: '#/parts/prices' }) })));
      return;
    }
    k = p.key;
    const names = vendorNames(store), jobs = jobNames(store), edit = canEdit(ctx), last = p.last;
    const csv = () => ui.download(`${p.name.replace(/[^\w .-]+/g, ' ').trim().slice(0, 60)} purchases.csv`, `﻿${toCSV([PURCHASE_CSV, ...p.purchases.map((x) => purchaseCsvRow(x, { vendorNames: names, jobNames: jobs }))])}`, 'text/csv');
    const lineOf = { partNo: p.partNos[0] || null, description: p.name, ...(last ? { qty: last.qty, uom: last.uom, per: last.per, amountCents: last.amountCents } : {}), family: last && !last.vendorId && last.supplier ? supplierFamily({ id: `name:${String(last.supplier).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 40)}`, name: last.supplier }) : undefined };
    const linkAll = (id) => { for (const s of p.suppliers) for (const no of new Set(p.purchases.filter((x) => (x.vendorId || null) === (s.vendorId || null) && (x.supplier || null) === s.supplier).map((x) => x.partNo).filter(Boolean))) linkNumber(ctx, id, { vendorId: s.vendorId, supplier: s.supplier, partNo: no }); };
    const usRate = (x) => { const b = x.billId ? store.get('bills', x.billId) : null; return usTotal(b) ? `paid in US dollars, at ${b.source.rate}` : null; };
    const bookDiff = p.item && last && p.item.costCents != null ? Math.round(last.price * 100) - p.item.costCents : 0;
    host.replaceChildren(...[
      summary(ui, [
        { label: 'Last price', value: last ? fmtUnitPrice(last.price) : '—', hint: last ? `per ${unitLabel(p.unit)}` : null },
        { label: 'Before that', value: p.previous ? fmtUnitPrice(p.previous.price) : '—', hint: p.changePct == null ? (last ? 'Bought once' : null) : Math.abs(p.changePct) < 0.5 ? 'No change' : `${p.changePct > 0 ? 'Up' : 'Down'} ${pctText(p.changePct)}`, tone: null },
        { label: 'Lowest', value: p.low == null ? '—' : fmtUnitPrice(p.low), hint: p.suppliers.length && p.low != null ? supplierName(names, p.priced.find((x) => x.price === p.low)) : null },
        { label: 'Spent, 12 months', value: ui.fmtMoney(p.yearSpentCents), hint: plural(p.yearCount, 'purchase') }]),
      bookDiff && edit && Math.abs(bookDiff) >= 1 ? h('div', { class: 'pt-book' }, h('span', null, `Your price book says ${ui.fmtMoney(p.item.costCents)}. You last paid ${fmtUnitPrice(last.price)}.`), ui.button('Update cost', { size: 'sm', onClick: async () => { if (await updateCost(ctx, p)) draw(); } })) : null,
      !p.item && edit && last ? ui.listGroup({ footer: 'In the price book, its cost feeds your estimates and the same part from other suppliers lines up here.' },
        ui.listRow({ icon: 'plus', tone: 'green', title: 'Add to price book', onClick: () => addItemSheet(ctx, lineOf, last.vendorId, (it) => { linkAll(it.id); location.replace(partHref(`item:${it.id}`)); }), dataset: { addItem: '1' } }),
        ui.listRow({ icon: 'link', tone: 'blue', title: 'It’s the same as another part', onClick: async () => { const id = await pickItem(ctx, lineOf, { allowNew: false, title: 'Which one is it?' }); if (id) { linkAll(id); ui.toast('Joined. Prices from every supplier are together now.', 'success', 3500); location.replace(partHref(`item:${id}`)); } } })) : null,
      p.priced.length > 1 ? card(ui, { header: 'Price over time', className: 'pt-chart-card' }, h('div', { class: 'pt-chart', dataset: { chart: 'price' } })) : null,
      p.suppliers.length ? ui.listGroup({ header: p.suppliers.length > 1 ? 'Suppliers, cheapest first' : 'Supplier' }, p.suppliers.map((s, i) => ui.listRow({ icon: 'truck', tone: i === 0 && p.suppliers.length > 1 ? 'green' : 'gray', title: supplierName(names, s), subtitle: [s.partNo, `${plural(s.count, 'purchase')}, last ${shortDate(ui, s.date)}`].filter(Boolean).join(' · '), value: priceText(s.price, p.unit), badge: i === 0 && p.suppliers.length > 1 && s.price < p.suppliers[1].price ? ui.badge('Lowest', 'success') : null }))) : null,
      p.purchases.length ? pagedList(ui, [...p.purchases].reverse(), (x) => ui.listRow({
        title: h('span', { class: 'pt-buy' }, shortDate(ui, x.date), h('span', null, supplierName(names, x))), subtitle: [`${qtyUnit(x.qty, x.unit)} at ${fmtUnitPrice(x.dollars)}`, x.number ? `invoice ${x.number}` : null, x.jobId ? jobs.get(x.jobId) : null, x.source === 'history' ? 'from a spreadsheet' : null, usRate(x)].filter(Boolean).join(' · '),
        value: ui.fmtMoney(x.amountCents), multiline: true, ...(x.billId ? { href: billHref(x.billId) } : {}) }), { step: 30, header: 'Every purchase' }) : ui.empty({ compact: true, icon: 'receipt', title: 'Not bought yet', text: 'It is in your price book, and no filed invoice has it.' }),
      p.item && edit ? ui.listGroup({ header: 'Price book' },
        ui.listRow({ icon: 'box', tone: 'blue', title: p.item.sku || p.item.name, subtitle: [p.item.category, `cost ${ui.fmtMoney(p.item.costCents || 0)}`, `sells for ${ui.fmtMoney(p.item.priceCents || 0)}`].filter(Boolean).join(' · ') }),
        (p.item.supplierParts || []).map((s) => ui.listRow({ icon: 'link', tone: 'gray', title: s.partNo, subtitle: `Known as this at ${names.get(s.vendorId) || 'a supplier'}`, accessory: ui.button('Unlink', { size: 'sm', onClick: () => { store.update('items', p.item.id, { supplierParts: store.get('items', p.item.id).supplierParts.filter((o) => !(o.supplier === s.supplier && o.partNo === s.partNo)) }, { summary: `${p.item.name}: ${s.partNo} unlinked` }); ui.toast('Unlinked'); } }), chevron: false })),
        ui.listRow({ icon: 'layers', tone: 'purple', title: 'Merge with another item', subtitle: 'When the same part is in your price book twice', onClick: () => merge(p) })) : null].filter(Boolean));
    wrap.append(ui.page({ title: p.name, subtitle: [p.item?.sku, ...p.partNos.filter((n) => n !== p.item?.sku)].filter(Boolean).slice(0, 4).join(' · ') || null, back: { href: '#/parts/prices', label: 'Prices' }, actions: p.purchases.length ? [ui.button('CSV', { icon: 'download', title: 'Download every purchase', onClick: csv })] : [], className: 'pt-item' }, host));
    if (p.priced.length > 1) drawChart(p, names);
  };
  async function merge(p) {
    const id = await pickItem(ctx, { description: p.name, partNo: p.item.sku }, { exclude: p.item.id, allowNew: false, title: 'Merge into which item?' });
    if (!id) return;
    const into = store.get('items', id);
    const how = await searchSheet(ui, { title: 'Which one stays?', subtitle: 'Both histories join. Old quotes and invoices don’t change.', search: () => [{ id: 'into', title: into.name, subtitle: `${into.sku || ''} cost ${ui.fmtMoney(into.costCents || 0)}`, icon: 'box', tone: 'blue' }, { id: 'this', title: p.item.name, subtitle: `${p.item.sku || ''} cost ${ui.fmtMoney(p.item.costCents || 0)}`, icon: 'box', tone: 'blue' }] });
    if (!how) return;
    const keep = how === 'into' ? into : p.item, drop = how === 'into' ? p.item : into;
    const famOf = new Map(store.list('vendors').map((v) => [String(v.name || '').toLowerCase(), supplierFamily(v)]));
    const m = mergeItems(keep, drop, { family: (n) => famOf.get(String(n || '').toLowerCase()) || 'any' });
    store.update('items', keep.id, m.into, { summary: `${keep.name}: ${drop.name} merged in` });
    store.update('items', drop.id, m.from, { summary: `${drop.name}: merged into ${keep.name}` });
    ui.toast('Merged', 'success'); location.replace(partHref(`item:${keep.id}`));
  }

  /** One stepped line per supplier (the three bought from most, the rest together), a dot per purchase. */
  async function drawChart(p, names) {
    const me = ++run;
    const el = wrap.querySelector('[data-chart]');
    const by = new Map();
    for (const x of p.priced) { const n = supplierName(names, x); const a = by.get(n) || []; a.push(x); by.set(n, a); }
    // Colour goes with the supplier, in the order they were first bought from, never with their rank.
    const top = new Set([...by.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, by.size > 4 ? 3 : by.size === 4 ? 3 : by.size).map(([n]) => n));
    const groups = [...by.entries()].filter(([n]) => top.has(n));
    const rest = [...by.entries()].filter(([n]) => !top.has(n));
    if (rest.length) groups.push([rest.length === 1 ? rest[0][0] : 'Other suppliers', rest.flatMap(([, a]) => a).sort((a, b) => a.date.localeCompare(b.date))]);
    const at = (d) => Date.parse(`${d}T12:00:00Z`);
    const colors = seriesColors(), color = (i) => (rest.length && i === groups.length - 1 ? colors[3] : colors[i]);
    const series = groups.map(([name, rows]) => ({ name, data: rows.filter((x) => x.date).map((x) => ({ x: at(x.date), y: Math.round(x.price * 10000) / 10000, buy: x })) }));
    let Apex;
    try { Apex = await loadApex(); } catch { el?.closest('.pt-chart-card')?.remove(); return; }
    if (gone || me !== run || !el?.isConnected) return;
    if (groups.length > 1) el.before(h('ul', { class: 'pt-legend' }, groups.map(([name], i) => { const dot = h('span', { class: 'pt-key', 'aria-hidden': 'true' }); dot.style.background = color(i); return h('li', null, dot, name); })));
    const prices = p.priced.map((x) => x.price), lo = Math.min(...prices), hi = Math.max(...prices), pad = Math.max((hi - lo) * 0.15, hi * 0.03);
    const axis = priceAxis(Math.max(0, lo - pad), hi + pad);
    const days = p.priced.filter((x) => x.date).map((x) => at(x.date)), from = Math.min(...days), to = Math.max(...days), side = Math.max((to - from) * 0.02, 5 * 86_400_000);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches, muted = token('--text-muted');
    chart = new Apex(el, {
      chart: { type: 'line', height: 260, fontFamily: 'inherit', background: 'transparent', foreColor: muted, toolbar: { show: false }, zoom: { enabled: false }, animations: { enabled: !still, speed: 300 }, parentHeightOffset: 0 },
      series: series.map(({ name, data }) => ({ name, data })), colors: groups.map((_, i) => color(i)),
      stroke: { curve: 'stepline', width: 2, lineCap: 'round' }, markers: { size: p.priced.length > 80 ? 0 : 4, strokeWidth: 2, strokeColors: token('--surface'), hover: { size: 6 } }, dataLabels: { enabled: false }, legend: { show: false },
      grid: { borderColor: token('--separator'), strokeDashArray: 0, xaxis: { lines: { show: false } }, padding: { left: 8, right: 12, top: -12, bottom: 0 } },
      xaxis: { type: 'numeric', min: from - side, max: to + side, tickAmount: el.clientWidth < 520 ? 3 : 6, axisBorder: { show: false }, axisTicks: { show: false }, tooltip: { enabled: false }, labels: { rotate: 0, formatter: (v) => fmtDay(v, to - from), style: { fontSize: '12px' } }, crosshairs: { stroke: { color: muted, width: 1, dashArray: 0 } } },
      yaxis: { min: axis.min, max: axis.max, tickAmount: axis.ticks, labels: { formatter: (v) => `$${Number(v).toFixed(axis.decimals)}`, style: { fontSize: '12px' } } },
      tooltip: { shared: false, intersect: false, custom: ({ seriesIndex, dataPointIndex, w }) => tip(w.config.series[seriesIndex]?.data[dataPointIndex]?.buy, w.config.series[seriesIndex]?.name) },
    });
    // Text only: what a supplier wrote never becomes markup.
    const tip = (x, name) => (x ? `<div class="pt-tip"><b>${ui.escapeHtml(priceText(x.price, p.unit))}</b><span>${ui.escapeHtml(name)}</span><span>${ui.escapeHtml(`${shortDate(ui, x.date)}, ${qtyText(x.qty)} bought`)}</span></div>` : '');
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', `Price over time: ${plural(p.count, 'purchase')}, lowest ${fmtUnitPrice(lo)}, highest ${fmtUnitPrice(hi)}, now ${fmtUnitPrice(p.last.price)}. The list below has every one.`);
    chart.render();
  }
  draw();
  const offs = ['bills', 'items', 'vendors', 'priceHistory'].map((c) => store.on(c, draw));
  const dark = matchMedia('(prefers-color-scheme: dark)');
  dark.addEventListener('change', draw);
  return () => { gone = true; dropChart(); offs.forEach((f) => f()); dark.removeEventListener('change', draw); };
}
/** Round numbers up the side: steps of 1, 2, 2.5 or 5 times a power of ten. */
export function priceAxis(lo, hi) {
  const raw = Math.max(hi - lo, 1e-4) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999);
  const min = Math.max(0, Math.floor(lo / step + 1e-9) * step), max = Math.ceil(hi / step - 1e-9) * step;
  const need = (String(Number(step.toPrecision(3))).split('.')[1] || '').length;
  return { min: Number(min.toFixed(6)), max: Number(max.toFixed(6)), ticks: Math.round((max - min) / step), decimals: need ? Math.max(2, need) : 0 };
}
const fmtDay = (ms, span) => new Date(ms).toLocaleDateString('en-CA', span > 200 * 86_400_000 ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
