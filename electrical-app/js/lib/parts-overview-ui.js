// Parts & prices: Overview (#/parts/overview). What was spent, on which project, with whom and on what,
// for a period. The numbers are lib/parts-overview.js; the charts are ApexCharts (lib/apex.js), one
// colour each because length says it all, and every chart has its rows as a list under it.
import { isDark, loadApex, seriesColors, token } from './apex.js';
import { jobLabel } from './job-focus.js';
import { card, details, plural, summary } from './money-ui.js';
import { chartBuckets, overview, PERIODS, periodRange, spendLines, topOf } from './parts-overview.js';
import { fmtUnitPrice, jobTotals, priceChanges } from './parts.js';
import { NO_JOB, canEdit, changeBadge, jobHref, partHref, partsOf, pctText, priceText, qtyUnit, shortDate, sources, vendorNames } from './parts-ui.js';
import { purchasingSummary } from './purchasing.js';

const PERIOD_KEY = 'ft.parts.period';
const savedPeriod = () => { try { const v = localStorage.getItem(PERIOD_KEY); return PERIODS.some((p) => p.id === v) ? v : null; } catch { return null; } };
const KEEP = { period: null, vendor: '', job: '' };

export function overviewView(ctx) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const src = sources(store), lines = spendLines(src);
  const el = h('div', { class: 'pt-over' });
  if (!lines.length) {
    h(el, null, ui.empty({ icon: 'activity', title: 'Nothing bought yet', text: 'Add a supplier invoice, or bring in the workbook you keep now. Spending by project and supplier shows here.', action: ui.button('Add an invoice', { variant: 'primary', href: '#/parts' }) }),
      canEdit(ctx) ? h('p', { class: 'pt-under' }, h('a', { href: '#/parts/import' }, 'Bring in past purchases from a spreadsheet')) : null);
    return { el, off: () => {} };
  }
  const today = ui.today(), names = vendorNames(store);
  // Start with this year; when nothing was bought this year, with everything.
  let period = KEEP.period || savedPeriod() || (lines.some((l) => l.date >= `${today.slice(0, 4)}-01-01`) ? 'year' : 'all');
  let vendor = KEEP.vendor, job = KEEP.job;
  const charts = [], body = h('div');
  let run = 0, gone = false;
  const drop = () => { for (const c of charts.splice(0)) { try { c.destroy(); } catch { /* already gone */ } } };
  const jobName = (id) => jobLabel(store.get('jobs', id)) || 'A deleted job';
  const jobTitle = (id) => store.get('jobs', id)?.title || jobName(id);
  const supplierName = (s) => names.get(s.vendorId) || s.supplier || 'Supplier not known';
  const supplierIds = [...new Set(lines.map((l) => l.vendorId || (l.supplier ? `name:${l.supplier}` : null)).filter(Boolean))].map((id) => [id, id.startsWith('name:') ? id.slice(5) : names.get(id) || 'Supplier']).sort((a, b) => a[1].localeCompare(b[1]));
  const jobIds = [...new Set(lines.map((l) => l.jobId).filter(Boolean))].map((id) => [id, jobName(id)]).sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
  if (vendor && !supplierIds.some(([id]) => id === vendor)) vendor = '';
  if (job && job !== 'none' && !jobIds.some(([id]) => id === job)) job = '';
  const scope = () => ({ ...(vendor.startsWith('name:') ? { supplier: vendor.slice(5) } : vendor ? { vendorId: vendor } : {}), ...(job ? { jobId: job === 'none' ? null : job } : {}), all: lines });
  const pick = (label, value, options, on) => { const s = h('select', { class: 'mx-inline', 'aria-label': label }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t))); s.addEventListener('change', () => { on(s.value); Object.assign(KEEP, { period, vendor, job }); draw(); }); return s; };

  function draw() {
    drop(); run++;
    const range = periodRange(period, today), now = overview(null, { ...range, ...scope() }), before = range.before ? overview(null, { ...range.before, ...scope() }) : null;
    const change = before?.cents > 0 ? ((now.cents - before.cents) / before.cents) * 100 : null;
    const pay = purchasingSummary(src.bills, today), loose = now.noJob;
    const label = { year: 'than this time last year', '12m': 'than the 12 months before', last: 'than the year before' }[period];
    const perMonth = now.months.length > 1 ? Math.round(now.cents / now.months.length) : null;
    ui.clear(body);
    body.append(summary(ui, [
      { label: 'Spent', value: ui.fmtMoney(now.cents), hint: change == null ? (perMonth ? `about ${ui.fmtMoney(perMonth, { whole: true })} a month` : 'before tax') : Math.abs(change) < 0.5 ? 'The same as last time' : `${pctText(change)} ${change > 0 ? 'more' : 'less'} ${label}`, dataset: { tile: 'spent' } },
      { label: 'Invoices', value: now.invoices.toLocaleString(), hint: `from ${plural(now.suppliers.length, 'supplier')}`, dataset: { tile: 'invoices' } },
      job ? null : { label: 'On no project', value: ui.fmtMoney(loose.cents), hint: loose.lines ? plural(loose.lines, 'item') : 'Everything has a project', href: loose.lines && jobTotals(null, src).lines ? jobHref(null) : null, dataset: { tile: 'loose' } },
      now.shelfCents > 0 ? { label: 'Taken from the shelf', value: ui.fmtMoney(now.shelfCents), hint: job ? 'for this project, bought before' : 'and put on projects', href: ctx.on('shelf') ? '#/shelf/taken' : null, dataset: { tile: 'shelf' } } : null,
      pay.toPay ? { label: 'To pay suppliers', value: ui.fmtMoney(pay.toPayCents), hint: pay.overdue ? `${ui.fmtMoney(pay.overdueCents)} overdue` : plural(pay.toPay, 'invoice'), tone: pay.overdue ? 'danger' : null, href: '#/parts/pay', dataset: { tile: 'pay' } } : null]));
    if (!now.lines && !now.shelfCents) { body.append(ui.empty({ compact: true, icon: 'search', title: 'Nothing bought in this period', text: 'Pick a longer period, or every supplier and project.' })); return; }

    const buckets = chartBuckets(now.months), todo = [];
    if (buckets.rows.length > 1) {
      const holder = h('div', { class: 'pt-chart is-months', dataset: { chart: 'months' } });
      body.append(card(ui, { header: `Spending by ${buckets.by}`, className: 'pt-chart-card' }, holder,
        details(ui, 'As a list', {}, h('table', { class: 'pt-sheet is-table' }, h('tbody', null, buckets.rows.map((b) => h('tr', null, h('th', { scope: 'row' }, b.label), h('td', { class: 'num' }, ui.fmtMoney(b.cents)))))))));
      todo.push([holder, (Apex) => months(Apex, holder, buckets)]);
    }
    const left = h('div'), right = h('div'), grid = h('div', { class: 'pt-over-grid' }, left, right);
    const ranked = (col, header, rows, chart) => {
      const { rows: top, rest } = topOf(rows, 8);
      const holder = h('div', { class: 'pt-chart is-bars', dataset: { chart } });
      holder.style.minHeight = `${top.length * 38 + (rest ? 38 : 0) + 8}px`;
      col.append(card(ui, { header: rows.length > 1 ? `${header} (${rows.length})` : header, className: 'pt-chart-card' }, holder,
        details(ui, 'As a list', {}, h('div', { role: 'list' }, rows.map((r) => ui.listRow({ title: r.name, subtitle: r.sub, value: ui.fmtMoney(r.cents), href: r.href, dataset: { rank: r.name } }))))));
      const all = rest ? [...top, { name: `${rest.count} more`, cents: rest.cents, other: true }] : top;
      todo.push([holder, (Apex) => bars(Apex, holder, all, header)]);
    };
    if (!job && (now.jobs.length || loose.cents)) {
      ranked(left, 'By project', [...now.jobs.map((j) => ({ name: jobTitle(j.jobId), cents: j.cents, href: jobHref(j.jobId), sub: `${plural(j.lines, 'item')}, ${shortDate(ui, j.first)} to ${shortDate(ui, j.last)}` })),
        ...(loose.cents ? [{ name: NO_JOB, cents: loose.cents, sub: `${plural(loose.lines, 'item')} on no project`, other: true }] : [])], 'jobs');
    }
    if (!vendor) ranked(right, 'By supplier', now.suppliers.map((s) => ({ name: supplierName(s), cents: s.cents, href: s.vendorId ? `#/parts/prices?supplier=${encodeURIComponent(s.vendorId)}` : null, sub: [s.invoices ? plural(s.invoices, 'invoice') : null, `last ${shortDate(ui, s.last)}`].filter(Boolean).join(', '), other: !s.vendorId && !s.supplier })), 'suppliers');
    left.append(topParts(range)); right.append(moves(range));
    body.append(grid, h('p', { class: 'ios-group-footer' }, 'Before tax. Voided invoices are left out.'));
    if (todo.length) paint(todo);
  }

  const inScope = (p, range) => p.date && (!range.from || p.date >= range.from) && (!range.to || p.date <= range.to)
    && (!vendor || (vendor.startsWith('name:') ? p.supplier === vendor.slice(5) : p.vendorId === vendor)) && (!job || (p.jobId || 'none') === job);
  function topParts(range) {
    const rows = partsOf(ctx).map((p) => { const mine = p.purchases.filter((x) => inScope(x, range)); return { p, cents: mine.reduce((s, x) => s + x.amountCents, 0), qty: mine.reduce((s, x) => s + (x.unit === p.unit ? x.qty : 0), 0) }; }).filter((x) => x.cents > 0).sort((a, b) => b.cents - a.cents).slice(0, 6);
    if (!rows.length) return h('div');
    return ui.listGroup({ header: 'Most spent on', action: h('a', { href: '#/parts/prices' }, 'All parts') }, rows.map(({ p, cents, qty }) => ui.listRow({ icon: 'box', tone: 'blue', title: p.name, subtitle: [qty > 0 ? qtyUnit(Math.round(qty * 100) / 100, p.unit) : null, p.last ? `last ${priceText(p.last.price, p.unit)} at ${supplierName(p.last)}` : null].filter(Boolean).join(', '), value: ui.fmtMoney(cents), href: partHref(p.key), dataset: { topPart: p.key } })));
  }
  function moves(range) {
    const rows = priceChanges(partsOf(ctx), { since: range.from }).filter((c) => (!range.to || c.date <= range.to) && inScope(c.part.last, range)).sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).slice(0, 6);
    return ui.listGroup({ header: 'Biggest price changes', action: rows.length ? h('a', { href: '#/parts/changes' }, 'All changes') : null }, rows.length ? rows.map((c) => ui.listRow({ icon: c.changePct > 0 ? 'chevron-up' : 'chevron-down', tone: c.changePct > 0 ? 'red' : 'green', title: c.part.name, subtitle: `${fmtUnitPrice(c.from)} to ${priceText(c.to, c.part.unit)}, ${shortDate(ui, c.date)}`, badge: changeBadge(ui, c.changePct), href: partHref(c.part.key) }))
      : ui.listRow({ title: 'No price changed in this period' }));
  }

  // ---- charts ----
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const common = () => ({ fontFamily: 'inherit', background: 'transparent', foreColor: token('--text-muted'), toolbar: { show: false }, zoom: { enabled: false }, animations: { enabled: !still, speed: 300 }, parentHeightOffset: 0 });
  const short = (dollars) => (Math.abs(dollars) >= 10_000 ? `$${(dollars / 1000).toFixed(dollars % 1000 ? 1 : 0)}K` : `$${Math.round(dollars).toLocaleString()}`);
  const tip = (title, cents) => `<div class="pt-tip"><b>${ui.escapeHtml(ui.fmtMoney(cents))}</b><span>${ui.escapeHtml(title)}</span></div>`;
  const add = (Apex, holder, options, label) => { const c = new Apex(holder, options); charts.push(c); holder.setAttribute('role', 'img'); holder.setAttribute('aria-label', label); return c.render(); };
  function months(Apex, holder, { rows, by }) {
    const top = rows.reduce((a, b) => (b.cents > a.cents ? b : a)), wide = Math.max(1, holder.clientWidth), every = Math.ceil(rows.length / Math.max(3, Math.floor(wide / 52)));
    return add(Apex, holder, {
      chart: { type: 'bar', height: 240, ...common() }, series: [{ name: 'Spent', data: rows.map((b) => Math.round(b.cents) / 100) }], colors: [seriesColors()[0]],
      plotOptions: { bar: { borderRadius: 4, borderRadiusApplication: 'end', columnWidth: `${Math.min(70, Math.round((24 / (wide / rows.length)) * 100))}%` } },
      dataLabels: { enabled: false }, legend: { show: false }, stroke: { show: false }, states: { hover: { filter: { type: isDark() ? 'lighten' : 'darken' } } },
      grid: { borderColor: token('--separator'), strokeDashArray: 0, xaxis: { lines: { show: false } }, padding: { left: 6, right: 6, top: -16, bottom: 0 } },
      xaxis: { categories: rows.map((b, i) => (i % every ? '' : b.short)), axisBorder: { show: false }, axisTicks: { show: false }, tooltip: { enabled: false }, labels: { rotate: 0, hideOverlappingLabels: false, style: { fontSize: '12px' } } },
      yaxis: { tickAmount: 4, forceNiceScale: true, labels: { formatter: short, style: { fontSize: '12px' } } },
      tooltip: { shared: false, intersect: false, followCursor: false, custom: ({ dataPointIndex: i }) => tip(rows[i]?.label || '', rows[i]?.cents || 0) },
    }, `Spending by ${by}, ${rows[0].label} to ${rows.at(-1).label}. The most was ${ui.fmtMoney(top.cents)} in ${top.label}. The list below has every one.`);
  }
  const amount = (r) => ui.fmtMoney(r.cents, { whole: true });
  function bars(Apex, holder, rows, what) {
    const [blue, , , grey] = seriesColors(), wide = holder.clientWidth, room = Math.min(190, Math.round(wide * 0.38)), most = Math.max(...rows.map((r) => r.cents), 1) / 100;
    const fit = (s) => { const n = Math.floor(room / 7); return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s; };
    return add(Apex, holder, {
      chart: { type: 'bar', height: rows.length * 38 + 8, ...common(), events: { dataPointSelection: (_e, _c, o) => { const to = rows[o.dataPointIndex]?.href; if (to) nav(to); } } },
      series: [{ name: 'Spent', data: rows.map((r) => Math.max(0, r.cents) / 100) }], colors: rows.map((r) => (r.other ? grey : blue)),
      plotOptions: { bar: { horizontal: true, distributed: true, borderRadius: 4, borderRadiusApplication: 'end', barHeight: '52%', dataLabels: { position: 'top' } } },
      // Centred, not 'start': ApexCharts puts a 'start' label on top of a bar shorter than the label.
      dataLabels: { enabled: true, textAnchor: 'middle', offsetX: 8 + Math.max(...rows.map((r) => amount(r).length)) * 3.5, formatter: (v, o) => amount(rows[o.dataPointIndex]), style: { fontSize: '12px', fontWeight: 600, colors: [token('--text')] }, dropShadow: { enabled: false }, background: { enabled: false } },
      legend: { show: false }, stroke: { show: false }, states: { hover: { filter: { type: isDark() ? 'lighten' : 'darken' } }, active: { filter: { type: 'none' } } },
      grid: { show: false, padding: { left: 4, right: 12, top: -22, bottom: -14 } },
      // Room past the longest bar for its amount.
      xaxis: { categories: rows.map((r) => fit(r.name)), max: most * (wide < 420 ? 1.55 : 1.32), labels: { show: false }, axisBorder: { show: false }, axisTicks: { show: false } },
      yaxis: { labels: { minWidth: room, maxWidth: room, offsetX: 12, style: { fontSize: '13px', colors: rows.map(() => token('--text')) } } },
      tooltip: { shared: false, intersect: true, custom: ({ dataPointIndex: i }) => tip([rows[i]?.name, rows[i]?.sub].filter(Boolean).join(', '), rows[i]?.cents || 0) },
    }, `${what}: ${rows.map((r) => `${r.name} ${ui.fmtMoney(r.cents)}`).join(', ')}.`);
  }
  async function paint(todo) {
    const me = run;
    let Apex;
    try { Apex = await loadApex(); } catch { for (const [holder] of todo) { holder.closest('.pt-chart-card')?.querySelector('details')?.setAttribute('open', ''); holder.remove(); } return; }
    if (gone || me !== run) return;
    for (const [holder, fn] of todo) if (holder.isConnected) { try { await fn(Apex); } catch (e) { console.warn('chart', e); holder.remove(); } if (gone || me !== run) return; }
  }

  el.append(h('div', { class: 'pt-filters' }, pick('Period', period, PERIODS.map((p) => [p.id, p.label]), (v) => { period = v; try { localStorage.setItem(PERIOD_KEY, v); } catch { /* private mode */ } }),
    supplierIds.length > 1 ? pick('Supplier', vendor, [['', 'Every supplier'], ...supplierIds], (v) => { vendor = v; }) : null,
    jobIds.length ? pick('Project', job, [['', 'Every project'], ...jobIds, ['none', NO_JOB]], (v) => { job = v; }) : null), body);
  // Drawn once it is on the page: the charts measure their space.
  requestAnimationFrame(() => { if (!gone) draw(); });
  let width = innerWidth, timer = null;
  const again = () => { if (innerWidth !== width) { width = innerWidth; clearTimeout(timer); timer = setTimeout(draw, 200); } };
  const dark = matchMedia('(prefers-color-scheme: dark)');
  addEventListener('resize', again); dark.addEventListener('change', draw);
  return { el, off: () => { gone = true; clearTimeout(timer); drop(); removeEventListener('resize', again); dark.removeEventListener('change', draw); } };
}
