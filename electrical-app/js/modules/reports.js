// Job costing (#/reports): the numbers that say whether a job made money (docs/releases/r1-get-paid.md
// 6, 11; docs/office/job-costing.md). Office money roles only (the `invoices` permission); computed on
// this device from the synced records with the same libraries the server's /api/v1/reports uses, so
// it works offline and agrees with the exports.
//   #/reports              job profit for a period
//   #/reports/jobs/<id>    one job by cost type and cost code: budget against actual, accrued, committed
//   #/reports/wip          work in progress as of a day (Pro), and contracts completed this fiscal year
//   #/reports/rst          the RST self-assessment worksheet and supplier credits to claim
//   #/reports/variances    supplier bills priced above the PO or the price book
//   #/reports/rates        burden per employee, break-even, trucks and equipment with rate history,
//                          recovery against actual, and the costing settings
import { COST_COLLECTIONS, jobProfit, jobProfitList, jobProfitCsv, wipReport, wipCsv, priceVariances, breakEven, equipmentRecovery, equipmentRateOn, NO_CODE } from '../lib/costing.js';
import { rstSelfAssessment, rstCsv, ADD_TO_RETURN, RESALE_RST_MESSAGE, OWN_USE_REASON_LABEL } from '../lib/rst.js';
import { pctText } from '../lib/burden.js';
import { endOfLastMonth, dayIn, zoneFor } from '../lib/closing.js';
import { costCodeLabel } from '../lib/cost-codes.js';
import { vendorName } from '../lib/purchasing.js';
import { hasFeature, FEATURE_PLAN } from '../plans.js';
import { card, summary, note, factSheet, matches } from '../lib/money-ui.js';
import { sellsPlans } from '../lib/native.js';

const RULES_META = 'rules';
const SECTIONS = [
  { id: 'profit', label: 'Job profit', href: '#/reports' },
  { id: 'wip', label: 'WIP', href: '#/reports/wip' },
  { id: 'rst', label: 'RST', href: '#/reports/rst' },
  { id: 'variances', label: 'Price variances', href: '#/reports/variances' },
  { id: 'rates', label: 'Rates', href: '#/reports/rates' },
];
const TYPE_LABEL = { labour: 'Labour (burdened)', material: 'Material', subcontract: 'Subcontract', equipment: 'Trucks and equipment', other: 'Other', accrued: 'Received, not billed (accrued)' };

/** The module's stylesheet (loaded by the module, so index.html does not change). */
export function ensureStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/reports.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/reports.css';
  document.head.append(link);
}

/** The rules as lib/burden.js reads them: Fishtape's rows from the last /rules/effective answer, the company's from the store. */
export function costingRules(store) {
  const m = store.meta(RULES_META);
  const rows = Array.isArray(m?.rules) ? m.rules : Array.isArray(m) ? m : [];
  return { platform: rows.filter((r) => r.origin !== 'company'), company: store.list('rules') };
}

/** Every record the costing libraries read, from the store. */
export function costSources(store, ui) {
  const out = {};
  for (const c of COST_COLLECTIONS) { try { out[c] = store.list(c); } catch { out[c] = []; } }
  return { ...out, settings: store.settings(), rules: costingRules(store), dayOf: ui.localDay };
}

/** Is WIP in the company's plan (Pro)? Demo mode is always open. */
export function wipAllowed(ctx) {
  const ent = ctx.auth.synced ? ctx.app?.session?.me?.entitlements : null;
  if (!ent || !Object.hasOwn(FEATURE_PLAN, 'reports.wip')) return true;
  const overrides = Object.fromEntries(Object.keys(FEATURE_PLAN).map((f) => [f, (ent.features || []).includes(f)]));
  return hasFeature(ent.plan, 'reports.wip', overrides);
}

const todayOf = (store) => dayIn(new Date().toISOString(), zoneFor(store.settings()?.company?.province));
const firstOfMonth = (d) => `${d.slice(0, 7)}-01`;

export default {
  id: 'reports',
  title: 'Job costing',
  icon: 'activity',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    ensureStyles();
    const { ui, store, auth, nav } = ctx;
    const [section, id] = ctx.params;
    const host = ui.h('div', { class: 'reports' });
    root.append(host);
    if (!auth.seesMoney?.()) {
      host.append(ui.page({ title: 'Job costing' }, ui.empty({ icon: 'lock', title: 'Job costing is for the office', text: 'Costs and margins are shown to people who see money.' })));
      return;
    }
    // The rules table drives burden; load it once when signed in (Books keeps it too).
    if (auth.synced && !store.meta(RULES_META)) {
      const province = store.settings().company?.province || 'ON';
      ctx.app.api.get(`/api/v1/rules/effective?province=${encodeURIComponent(province)}`)
        .then((r) => { store.setMeta(RULES_META, { ...r, fetchedAt: new Date().toISOString() }); draw(); }).catch(() => {});
    }
    const active = section === 'jobs' ? 'profit' : SECTIONS.some((s) => s.id === section) ? section : 'profit';
    const state = { from: ctx.query.from || `${todayOf(store).slice(0, 4)}-01-01`, to: ctx.query.to || todayOf(store), asOf: ctx.query.asOf || endOfLastMonth(todayOf(store)), q: '', sort: 'job' };
    const draw = () => {
      const body = ui.h('div', { class: 'rep-body' });
      const src = costSources(store, ui);
      if (section === 'jobs' && id) {
        const job = store.get('jobs', id);
        ui.clear(host).append(ui.page({ title: job ? (job.title || job.number) : 'Job costing', subtitle: job ? `Job costing · ${job.number || ''}` : null, back: { href: '#/reports', label: 'Job profit' }, className: 'is-reading mx-page rep-page' }, body));
        jobDetail(body, ctx, src, id, state);
        return;
      }
      ui.clear(host).append(ui.page({ title: 'Job costing', subtitle: 'Did each job make money?', className: 'is-reading mx-page rep-page' },
        ui.h('div', { class: 'mx-tabs-row' }, ui.tabs(SECTIONS.map(({ id: i, label }) => ({ id: i, label })), active, (i) => nav(SECTIONS.find((s) => s.id === i).href))),
        body));
      if (active === 'wip') wipSection(body, ctx, src, state, draw);
      else if (active === 'rst') rstSection(body, ctx, src, state, draw);
      else if (active === 'variances') variancesSection(body, ctx, src);
      else if (active === 'rates') ratesSection(body, ctx, src, draw);
      else profitSection(body, ctx, src, state, draw);
    };
    draw();
    // Redraw on data changes, but not under an open sheet (it would steal the form).
    let dirty = false, pending = null;
    const overlay = () => document.querySelector('.sheet, .dialog');
    const later = () => { if (overlay()) { dirty = true; return; } clearTimeout(pending); pending = setTimeout(draw, 120); };
    const offs = [...COST_COLLECTIONS, 'settings', 'rules'].map((c) => store.on(c, later));
    const obs = new MutationObserver(() => { if (dirty && !overlay()) { dirty = false; draw(); } });
    obs.observe(document.body, { childList: true });
    return () => { offs.forEach((f) => f()); obs.disconnect(); clearTimeout(pending); };
  },
};

// ---- helpers --------------------------------------------------------------------------------

/** The period (or as-of day) as rows with date pickers: rangeBar(ui, state, [[key, label]], onChange). */
function rangeBar(ui, state, keys, onChange) {
  const { h } = ui;
  return ui.listGroup({ className: 'rep-range' }, keys.map(([k, label]) => {
    const el = h('input', { type: 'date', name: k, value: state[k] || '', class: 'mx-inline', 'aria-label': label });
    el.addEventListener('change', () => { state[k] = el.value; onChange(); });
    return ui.listRow({ icon: 'calendar', tone: 'blue', title: label, accessory: el });
  }));
}

const repNote = (ui, text, tone = 'info') => note(ui, text, { tone: tone === 'warn' ? 'warning' : tone, className: 'rep-note' });
const csvBar = (ui, onClick, ...extra) => ui.actionBar({ label: 'Export CSV', icon: 'download', onClick, dataset: { primary: 'export' } }, ...extra);

const pct = (v) => (v == null ? '—' : `${v}%`);
const jobName = (j) => [j?.number, j?.title].filter(Boolean).join(' · ') || 'Job';

// ---- job profit ------------------------------------------------------------------------------

const PROFIT_SORT = [
  { id: 'job', label: 'Job', by: (a, b) => String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }) },
  { id: 'profit', label: 'Profit', by: (a, b) => (a.grossProfitCents || 0) - (b.grossProfitCents || 0) },
  { id: 'margin', label: 'Margin', by: (a, b) => (a.marginPct ?? -999) - (b.marginPct ?? -999) },
];

function profitSection(body, ctx, src, state, redraw) {
  const { ui } = ctx;
  const { h } = ui;
  const list = jobProfitList({ ...src, from: state.from, to: state.to });
  const sum = (k) => list.reduce((s, x) => s + (x[k] || 0), 0);
  const revenue = sum('revenueCents'), cost = sum('costCents');
  const listHost = h('div', { class: 'mx-list' });
  const drawList = () => {
    const needle = state.q.trim().toLowerCase();
    const rows = list.filter((x) => matches(needle, x.number, x.title)).sort(PROFIT_SORT.find((s) => s.id === state.sort)?.by || (() => 0));
    ui.clear(listHost).append(rows.length ? ui.listGroup({ header: `${rows.length} job${rows.length === 1 ? '' : 's'}`, footer: 'Tap a job for budget against actual by cost code.' }, rows.map((x) => ui.listRow({
      title: x.title || x.number || 'Job',
      subtitle: [x.number, `${ui.fmtMoney(x.revenueCents, { whole: true })} in`, `${ui.fmtMoney(x.costCents, { whole: true })} cost`, x.budgetMarginPct != null ? `budget ${pct(x.budgetMarginPct)}` : null, x.committedCents ? `${ui.fmtMoney(x.committedCents, { whole: true })} committed` : null].filter(Boolean).join(' · '),
      value: h('span', { class: x.grossProfitCents < 0 ? 'rep-neg' : null }, ui.fmtMoney(x.grossProfitCents, { whole: true })),
      badge: x.marginPct != null ? h('span', { class: 'mx-wide-only' }, ui.badge(pct(x.marginPct), x.marginPct < 0 ? 'danger' : x.budgetMarginPct != null && x.marginPct < x.budgetMarginPct ? 'warning' : 'success')) : null,
      href: `#/reports/jobs/${x.jobId}`, dataset: { jobProfit: x.jobId },
    }))) : ui.empty({ icon: 'activity', title: needle ? 'No jobs match' : 'Nothing in this period', text: needle ? 'Try a job number or title.' : 'Jobs with revenue or cost between these dates show here.', compact: true }));
  };
  h(body, null,
    rangeBar(ui, state, [['from', 'From'], ['to', 'To']], redraw),
    summary(ui, [
      { label: 'Revenue', value: ui.fmtMoney(revenue, { whole: true }), hint: 'before tax' },
      { label: 'Cost', value: ui.fmtMoney(cost, { whole: true }), hint: `${ui.fmtMoney(sum('accruedCents'), { whole: true })} accrued` },
      { label: 'Gross profit', value: ui.fmtMoney(revenue - cost, { whole: true }), tone: revenue - cost < 0 ? 'danger' : 'success', hint: revenue ? `${Math.round(((revenue - cost) / revenue) * 1000) / 10}% margin` : '' },
      { label: 'Committed', value: ui.fmtMoney(sum('committedCents'), { whole: true }), hint: 'open POs' },
    ], { label: 'Job profit summary' }),
    list.some((x) => x.burdenMissing) ? repNote(ui, 'Some labour is at the bare wage: no burden is set up yet. Set the rates on Job costing → Rates (and load the year\'s CPP/EI values on Books → Rules).', 'warn') : null,
    list.length > 6 ? h('div', { class: 'rep-tools' }, ui.searchField({ placeholder: 'Job number or title', label: 'Search jobs', value: state.q, onInput: (v) => { state.q = v; drawList(); } })) : null,
    list.length > 1 ? ui.segmented(PROFIT_SORT.map(({ id, label }) => ({ id, label })), state.sort, (sid) => { state.sort = sid; drawList(); }, { label: 'Sort jobs by', className: 'mx-seg' }) : null,
    listHost,
    csvBar(ui, () => ui.download(`job-profit-${state.to}.csv`, jobProfitCsv(list, { money: (c) => ui.centsToInput(c) }), 'text/csv')));
  drawList();
}

function jobDetail(body, ctx, src, id, state) {
  const { ui, store } = ctx;
  const { h } = ui;
  const job = store.get('jobs', id);
  if (!job) { h(body, null, ui.empty({ icon: 'briefcase', title: 'This job no longer exists', action: ui.button('Job profit', { href: '#/reports' }) })); return; }
  const p = jobProfit({ ...src, job, from: '', to: state.to });
  const a = p.actuals;
  const codes = new Map(store.list('costCodes').map((c) => [c.id, c]));
  const byCode = Object.entries(p.byCostCode).map(([k, v]) => ({ id: k, ...v })).sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const poRow = (x) => ui.listRow({ title: `${x.number || 'PO'} line ${x.index + 1}`, subtitle: `${x.description || '—'} · qty ${ui.fmtNum(x.qty, 2)}`, value: ui.fmtMoney(x.cents), href: `#/purchasing/orders/${x.purchaseOrderId}` });
  h(body, null,
    summary(ui, [
      { label: 'Contract', value: ui.fmtMoney(p.contractCents, { whole: true }), hint: 'with approved COs' },
      { label: 'Estimated cost', value: ui.fmtMoney(p.estCostCents, { whole: true }), hint: p.budgetMarginPct != null ? `${p.budgetMarginPct}% budget margin` : 'no budget yet' },
      { label: 'Cost to date', value: ui.fmtMoney(p.costCents, { whole: true }), hint: `as of ${ui.fmtDate(state.to)}`, tone: p.estCostCents && p.costCents > p.estCostCents ? 'danger' : null },
      { label: 'Billed', value: ui.fmtMoney(p.revenueCents, { whole: true }), hint: p.marginPct != null ? `${p.marginPct}% margin` : '' },
      { label: 'Committed', value: ui.fmtMoney(p.committedCents, { whole: true }), hint: 'open purchase orders' },
    ], { label: 'Job cost summary' }),
    p.burdenMissing ? repNote(ui, 'Labour on this job is at the bare wage: no burden is set up yet (Job costing → Rates).', 'warn') : null,
    ui.listGroup({ header: 'By cost type', footer: a.labourCents ? `Labour: ${ui.fmtMoney(a.labourWageCents)} wages, ${ui.fmtMoney(a.burdenCents)} burden, ${ui.fmtMoney(a.otPremiumCents)} overtime premium; ${ui.fmtHours(a.hours)} work, ${ui.fmtHours(a.travelHours)} travel. Trucks ${ui.fmtMoney(a.truckCents)}.` : null },
      Object.entries(p.byType).filter(([, v]) => v).length
        ? Object.entries(p.byType).filter(([, v]) => v).map(([k, v]) => ui.listRow({ title: TYPE_LABEL[k] || k, value: ui.fmtMoney(v), chevron: false }))
        : ui.listRow({ title: 'No cost yet', chevron: false })),
    ui.listGroup({ header: 'Budget against actual by cost code', className: 'mx-list' },
      byCode.length ? byCode.map((x) => ui.listRow({
        title: x.id === NO_CODE ? 'Uncoded' : costCodeLabel(codes.get(x.id)) || x.id,
        subtitle: [x.estCents ? `budget ${ui.fmtMoney(x.estCents)}` : 'no budget', `actual ${ui.fmtMoney(x.actualCents)}`, x.hours ? `${ui.fmtNum(x.hours, 1)} h` : null].filter(Boolean).join(' · '),
        value: x.estCents ? h('span', { class: x.estCents - x.actualCents < 0 ? 'rep-neg' : null }, `${ui.fmtMoney(x.estCents - x.actualCents)} left`) : null, chevron: false,
      })) : ui.listRow({ title: 'No cost codes used yet', chevron: false })),
    a.accrued.length ? ui.listGroup({ header: 'Received, not billed yet (accrued)' }, a.accrued.map(poRow)) : null,
    a.committed.length ? ui.listGroup({ header: 'Committed: on order, not received or billed' }, a.committed.map(poRow)) : null,
    ui.listGroup({}, ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open job', value: job.number || '', href: `#/jobs/${job.id}` })));
}

// ---- WIP ---------------------------------------------------------------------------------------

function wipSection(body, ctx, src, state, redraw) {
  const { ui, nav } = ctx;
  const { h } = ui;
  if (!wipAllowed(ctx)) {
    h(body, null, ui.empty({ icon: 'lock', title: 'Work in progress is on the Pro plan', text: 'Earned revenue, over and under billing and the completed-contracts list for your bonding company.', action: sellsPlans() ? ui.button('Plans', { href: '#/billing' }) : null }));
    return;
  }
  const w = wipReport({ ...src, asOf: state.asOf });
  const t = w.totals;
  const pctText = (x) => (x.pct == null ? '—' : `${Math.round(x.pct * 1000) / 10}%${x.pctOverridden ? ' *' : ''}`);
  const sheet = (x) => factSheet(ui, {
    title: `${x.number} ${x.title}`, subtitle: `Work in progress as of ${ui.fmtDate(w.asOf)}`,
    rows: [['Contract', x.contractCents == null ? 'T&M' : ui.fmtMoney(x.contractCents)], ['Estimated cost', x.estCostCents == null ? '—' : ui.fmtMoney(x.estCostCents)], ['Cost to date', ui.fmtMoney(x.costToDateCents)],
      ['Complete', `${pctText(x)}${x.noEstimate ? ' (no estimate)' : ''}`], ['Earned', ui.fmtMoney(x.earnedCents)], ['Billed', ui.fmtMoney(x.billedCents)],
      ['Under billed', x.underBilledCents ? ui.fmtMoney(x.underBilledCents) : '—'], ['Over billed', x.overBilledCents ? ui.fmtMoney(x.overBilledCents) : '—'], ['Loss provision', x.lossProvisionCents ? ui.fmtMoney(x.lossProvisionCents) : '—']],
    footer: x.pctOverridden ? '* The job\'s own percent complete (material stored on site).' : null,
    actions: (close) => [ui.button('Close', { variant: 'ghost', onClick: close }), h('span', { class: 'grow' }), ui.button('Job costing', { variant: 'primary', icon: 'activity', onClick: () => { close(); nav(`#/reports/jobs/${x.jobId}`); } })],
  });
  h(body, null,
    rangeBar(ui, state, [['asOf', 'As of']], redraw),
    summary(ui, [
      { label: 'Earned', value: ui.fmtMoney(t.earnedCents, { whole: true }) },
      { label: 'Billed', value: ui.fmtMoney(t.billedCents, { whole: true }) },
      { label: 'Under billed', value: ui.fmtMoney(t.underBilledCents, { whole: true }), hint: 'an asset' },
      { label: 'Over billed', value: ui.fmtMoney(t.overBilledCents, { whole: true }), hint: 'a liability' },
      t.lossProvisionCents ? { label: 'Loss provision', value: ui.fmtMoney(t.lossProvisionCents, { whole: true }), tone: 'danger' } : null,
    ], { label: 'WIP summary' }),
    ui.listGroup({ header: `Open jobs · ${w.rows.length}`, className: 'mx-list', footer: 'Percent complete is cost to date over estimated cost (at most 100%), or the job\'s own figure for material stored on site. A job heading for a loss takes the whole loss now. T&M jobs earn what is billed plus time and material not billed yet. Service calls are left out.' },
      w.rows.length ? w.rows.map((x) => ui.listRow({
        title: `${x.number} ${x.title}`,
        subtitle: [`${pctText(x)} complete`, x.noEstimate ? 'no estimate' : null, `earned ${ui.fmtMoney(x.earnedCents, { whole: true })}`, `billed ${ui.fmtMoney(x.billedCents, { whole: true })}`].filter(Boolean).join(' · '),
        value: x.lossProvisionCents ? h('span', { class: 'rep-neg' }, `${ui.fmtMoney(x.lossProvisionCents, { whole: true })} loss`) : x.underBilledCents ? `${ui.fmtMoney(x.underBilledCents, { whole: true })} under` : x.overBilledCents ? `${ui.fmtMoney(x.overBilledCents, { whole: true })} over` : '—',
        onClick: () => sheet(x), dataset: { wip: x.jobId },
      })) : ui.listRow({ title: 'No open jobs', subtitle: 'Jobs scheduled, in progress or on hold show here.', chevron: false })),
    ui.listGroup({ header: `Contracts completed since ${ui.fmtDate(w.fiscalYearStart)}` },
      w.completed.length ? w.completed.map((x) => ui.listRow({
        title: `${x.number} ${x.title}`, subtitle: [ui.fmtDate(x.completedOn), `contract ${ui.fmtMoney(x.contractCents, { whole: true })}`, `cost ${ui.fmtMoney(x.costCents, { whole: true })}`].join(' · '),
        value: h('span', { class: x.grossProfitCents < 0 ? 'rep-neg' : null }, ui.fmtMoney(x.grossProfitCents, { whole: true })), chevron: false,
      })) : ui.listRow({ title: 'None yet this fiscal year', chevron: false })),
    csvBar(ui, () => ui.download(`wip-${w.asOf}.csv`, wipCsv(w, { money: (c) => ui.centsToInput(c) }), 'text/csv'), { label: '', icon: 'printer', title: 'Print', onClick: () => window.print() }));
}

// ---- RST ---------------------------------------------------------------------------------------

function rstSection(body, ctx, src, state, redraw) {
  const { ui, store, auth, nav } = ctx;
  const { h } = ui;
  const today = todayOf(store);
  if (!state.rstFrom) { const end = endOfLastMonth(today); state.rstFrom = firstOfMonth(end); state.rstTo = end; }
  const province = store.settings().company?.province || 'MB';
  const r = rstSelfAssessment({ ...src, from: state.rstFrom, to: state.rstTo, province });
  const jobs = new Map(src.jobs.map((j) => [j.id, j]));
  const vendors = new Map(src.vendors.map((v) => [v.id, v]));
  const writeOff = async (x) => {
    if (!(await ui.confirmDialog(`Move ${ui.fmtMoney(x.rstCents)} of RST into the cost of this line? Do this only when the supplier won't credit it.`, { okLabel: 'Write off to cost', danger: false }))) return;
    const bill = store.get('bills', x.billId);
    if (!bill) return;
    const lines = (bill.lines || []).map((l, i) => (i === x.lineIndex ? { ...l, resaleCreditWrittenOff: { by: String(auth.who().name || 'office').slice(0, 120), at: new Date().toISOString() } } : l));
    store.update('bills', bill.id, { lines }, { summary: 'RST credit written off to cost' });
    ui.toast('Written off to cost', 'success');
  };
  const creditLabel = (x) => `${vendorName(vendors.get(x.vendorId))}: ${x.description || 'line ' + (x.lineIndex + 1)}`;
  h(body, null,
    rangeBar(ui, state, [['rstFrom', 'From'], ['rstTo', 'To']], redraw),
    repNote(ui, ADD_TO_RETURN),
    summary(ui, [
      { label: 'RST to self-assess', value: ui.fmtMoney(r.totals.selfAssessCents), hint: `on ${ui.fmtMoney(r.totals.costCents, { whole: true })}` },
      { label: 'Credits to claim', value: ui.fmtMoney(r.totals.creditCents), hint: 'resale material', tone: r.totals.creditCents ? 'accent' : null },
    ], { label: 'RST summary' }),
    ui.listGroup({ header: 'Self-assess', className: 'mx-list', footer: r.selfAssess.length ? null : 'Own-use material (warranty, no-charge, shop, trucks) and out-of-province purchases show here.' },
      r.selfAssess.length ? r.selfAssess.map((x) => ui.listRow({
        title: x.description, multiline: true,
        subtitle: [ui.fmtDate(x.date), ({ move: 'Stock', request: 'Material request', bill: 'Bill (no RST charged)' })[x.source], jobs.get(x.jobId)?.number, OWN_USE_REASON_LABEL[x.reason] || x.reason, `cost ${ui.fmtMoney(x.costCents)}`].filter(Boolean).join(' · '),
        value: ui.fmtMoney(x.rstCents), chevron: false,
      })) : ui.listRow({ title: 'Nothing to self-assess', chevron: false })),
    ui.listGroup({ header: 'Credits to claim from suppliers', className: 'mx-list', footer: RESALE_RST_MESSAGE },
      r.resaleCredits.length ? r.resaleCredits.map((x) => ui.listRow({
        title: creditLabel(x), subtitle: ui.fmtDate(x.date), value: ui.fmtMoney(x.rstCents), multiline: true,
        onClick: () => factSheet(ui, { title: 'RST charged on resale', rows: [['Bill', creditLabel(x), { multiline: true }], ['Date', ui.fmtDate(x.date)], ['RST charged', ui.fmtMoney(x.rstCents)]],
          actions: (close) => [ui.button('Write off to cost', { variant: 'ghost', onClick: () => { close(); writeOff(x); } }), h('span', { class: 'grow' }), ui.button('Open bill', { variant: 'primary', onClick: () => { close(); nav(`#/purchasing/bills/${x.billId}`); } })] }),
        swipe: [{ label: 'Write off', icon: 'x', tone: 'neutral', onClick: () => writeOff(x) }],
      })) : ui.listRow({ title: 'No RST charged on resale material', chevron: false })),
    csvBar(ui, () => ui.download(`rst-${state.rstFrom}-to-${state.rstTo}.csv`, rstCsv(r, { money: (c) => ui.centsToInput(c), jobs, vendors }), 'text/csv')));
}

// ---- price variances ---------------------------------------------------------------------------------

function variancesSection(body, ctx, src) {
  const { ui, store, auth, nav } = ctx;
  const { h } = ui;
  const tolerancePct = Number(src.settings?.costing?.priceVariancePct ?? 2);
  const vendors = new Map(src.vendors.map((v) => [v.id, v]));
  const rows = [];
  for (const b of src.bills) {
    if (!['open', 'paid'].includes(b.status) || b.varianceAck) continue;
    for (const v of priceVariances(b, { purchaseOrders: src.purchaseOrders, items: src.items, tolerancePct })) rows.push({ bill: b, ...v });
  }
  const check = async (b) => {
    const text = await ui.promptDialog('What did you find? (optional)', { title: 'Mark as checked', okLabel: 'Checked' });
    if (text === null) return;
    store.update('bills', b.id, { varianceAck: { by: String(auth.who().name || 'office').slice(0, 120), at: new Date().toISOString(), note: String(text || '').slice(0, 500) } }, { summary: 'price variance checked' });
    ui.toast('Marked as checked', 'success');
  };
  const billName = (x) => `${vendorName(vendors.get(x.bill.vendorId))} ${x.bill.number || ''}`.trim();
  const against = (x) => (x.refKind === 'po' ? `PO price${x.quoteRef ? ` (quote ${x.quoteRef})` : ''}` : 'Price book');
  h(body, null,
    rows.length ? ui.listGroup({ header: `${rows.length} line${rows.length === 1 ? '' : 's'} to check`, className: 'mx-list', footer: `Bill lines priced more than ${tolerancePct}% and $1.00 above the purchase order (or the wholesaler's job quote on it) or, without an order, the price book's cost. Bills never change the price book.` },
      rows.map((x) => ui.listRow({
        title: x.bill.lines?.[x.lineIndex]?.description || `Line ${x.lineIndex + 1}`,
        subtitle: [billName(x), ui.fmtDate(x.bill.date), `${ui.fmtMoney(x.billUnitCents)} vs ${ui.fmtMoney(x.refUnitCents)} (${against(x)})`].join(' · '), multiline: true,
        value: h('span', { class: 'rep-neg' }, `+${ui.fmtMoney(x.overCents)}`),
        onClick: () => factSheet(ui, { title: 'Price variance', subtitle: billName(x),
          rows: [['Line', x.bill.lines?.[x.lineIndex]?.description || `Line ${x.lineIndex + 1}`, { multiline: true }], ['Date', ui.fmtDate(x.bill.date)], ['Against', against(x)], ['Billed', ui.fmtMoney(x.billUnitCents)], ['Expected', ui.fmtMoney(x.refUnitCents)], ['Over', `${ui.fmtMoney(x.overCents)} (${x.overPct}%)`]],
          actions: (close) => [ui.button('Open bill', { variant: 'ghost', onClick: () => { close(); nav(`#/purchasing/bills/${x.bill.id}`); } }), h('span', { class: 'grow' }), ui.button('Checked', { variant: 'primary', icon: 'check', onClick: () => { close(); check(x.bill); } })] }),
        swipe: [{ label: 'Checked', icon: 'check', tone: 'success', onClick: () => check(x.bill) }],
      })))
      : ui.empty({ icon: 'check', title: 'No price variances', text: 'Supplier bills match their orders and the price book.' }));
}

// ---- rates -------------------------------------------------------------------------------------

function ratesSection(body, ctx, src, redraw) {
  const { ui, store, auth } = ctx;
  const { h } = ui;
  const today = todayOf(store);
  const s = store.settings();
  const be = breakEven({ ...src, on: today });
  const rec = equipmentRecovery({ ...src, from: `${today.slice(0, 4)}-01-01`, to: today });
  const recBy = new Map(rec.map((x) => [x.equipmentId, x]));
  const labourRate = Number(s.labourRateCents) || 0;
  const form = costingForm(ctx, redraw);
  h(body, null,
    summary(ui, [
      { label: 'Crew cost / hour', value: ui.fmtMoney(be.burdenedCostPerProductiveHourCents), hint: 'burdened, productive' },
      { label: be.labourOnly ? 'Labour only' : 'Break-even', value: ui.fmtMoney(be.breakEvenRateCents), hint: be.labourOnly ? 'add overhead' : `incl. ${ui.fmtMoney(be.overheadPerProductiveHourCents)} overhead`, tone: be.labourOnly ? 'accent' : null },
      { label: 'Target rate', value: be.targetRateCents ? ui.fmtMoney(be.targetRateCents) : '—', hint: s.costing?.targetMarginPct != null ? `${s.costing.targetMarginPct}% margin` : 'no target set' },
      { label: 'Your labour rate', value: labourRate ? ui.fmtMoney(labourRate) : '—', tone: labourRate && labourRate < be.breakEvenRateCents ? 'danger' : null, hint: labourRate && labourRate < be.breakEvenRateCents ? 'below break-even' : 'Settings → Billing' },
      { label: 'Equipment', value: ui.fmtMoney(be.equipmentRecoveryPerProductiveHourCents), hint: 'recovery / hour' },
    ], { label: 'Rates summary' }),
    be.warnings.length ? note(ui, h('ul', { class: 'rep-list' }, be.warnings.map((w) => h('li', null, w))), { tone: 'warning', className: 'rep-note' }) : null,
    ui.listGroup({ header: 'Burden per employee', className: 'mx-list' },
      be.rows.length ? be.rows.map((x) => ui.listRow({
        title: x.name, subtitle: [x.role, `wage ${ui.fmtMoney(x.wageCents)}`, `statutory ${pctText(x.statutoryPct)}`, `${ui.fmtMoney(x.costPerPaidHourCents)} per paid hour`].filter(Boolean).join(' · '),
        value: ui.fmtMoney(x.costPerProductiveHourCents), href: `#/employees/${x.employeeId}`,
      })) : ui.listRow({ title: 'No field crew with a wage', subtitle: 'Electricians, apprentices and foremen with a wage count here (Employees).', chevron: false, multiline: true })),
    ui.listGroup({ header: 'Trucks and equipment', className: 'mx-list', footer: 'A truck on a time entry is charged to the job once per day (an hour rate over the hours anyone used it, or a day rate split by hours). Recovered this year against fuel, repairs and lease bills marked for it.' },
      src.equipment.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).map((q) => {
        const r = equipmentRateOn(q, today);
        const x = recBy.get(q.id) || {};
        return ui.listRow({
          title: `${q.name || '—'}${q.unitNo ? ` #${q.unitNo}` : ''}${q.active === false ? ' (inactive)' : ''}`,
          subtitle: [q.kind || 'equipment', r.rateCents ? `${ui.fmtMoney(r.rateCents)}/${r.rateUnit}` : 'no rate', `recovered ${ui.fmtMoney(x.recoveredCents || 0)}`, `actual ${ui.fmtMoney(x.actualCents || 0)}`].join(' · '),
          value: h('span', { class: (x.differenceCents || 0) < 0 ? 'rep-neg' : null }, ui.fmtMoney(x.differenceCents || 0)),
          onClick: auth.can('inventory') ? () => equipmentSheet(ctx, q) : null,
        });
      }),
      !src.equipment.length ? ui.listRow({ title: 'No trucks or equipment yet', subtitle: 'Add each truck with its rate so job costing charges it.', chevron: false }) : null,
      auth.can('inventory') ? ui.listRow({ icon: 'plus', tone: 'green', title: 'Add truck or equipment', onClick: () => equipmentSheet(ctx, null) }) : null),
    card(ui, { header: 'Costing settings' }, form),
    ui.actionBar({ label: 'Save costing settings', icon: 'check', onClick: () => form.requestSubmit(), dataset: { primary: 'save-costing' } }));
}

/** settings.costing (r1-get-paid.md 2.4): edited here by the office. */
function costingForm(ctx, redraw) {
  const { ui, store } = ctx;
  const { h } = ui;
  const c = store.settings().costing || {};
  const num = (name, label, value, hint, step = '1') => ({ label, name, type: 'number', step, min: '0', value: value ?? '', hint });
  const form = h('form', { class: 'rep-form', onSubmit: (e) => { e.preventDefault(); save(); } },
    ui.formGrid([
      num('annualHours', 'Paid hours a year', c.annualHours ?? 2000, 'Per employee; 2,000 is 40 h × 50 weeks.'),
      num('nonProductivePctDefault', 'Non-productive time (%)', c.nonProductivePctDefault ?? 10, 'Shop, school, callbacks and unbilled travel. Travel already charged to jobs is not included.', '0.1'),
      num('statutoryPctFallback', 'Flat statutory % (fallback)', c.statutoryPctFallback, 'Used, with a warning, while a year\'s CPP/EI values are not loaded.', '0.01'),
      { label: 'Yearly overhead', name: 'overheadAnnualCents', type: 'money', value: c.overheadAnnualCents ?? null, hint: 'Office wages, rent, insurance… Leave out truck and equipment costs recovered through equipment rates.' },
      num('targetMarginPct', 'Target margin (%)', c.targetMarginPct, null, '0.1'),
      num('priceVariancePct', 'Flag bill prices above (%)', c.priceVariancePct ?? 2, 'And by more than $1.00 on the line.', '0.1'),
    ]),
    h('button', { type: 'submit', hidden: true }));
  function save() {
    const v = ui.readForm(form);
    const raw = form.querySelector('[name=overheadAnnualCents]').value.trim();
    store.saveSettings({ costing: {
      ...c, annualHours: v.annualHours == null ? 2000 : Math.round(v.annualHours), nonProductivePctDefault: v.nonProductivePctDefault ?? 10,
      statutoryPctFallback: v.statutoryPctFallback, overheadAnnualCents: raw === '' ? null : v.overheadAnnualCents, targetMarginPct: v.targetMarginPct,
      priceVariancePct: v.priceVariancePct ?? 2,
    } });
    ui.toast('Saved', 'success');
    redraw();
  }
  return form;
}

/** A truck or piece of equipment, with its rate history ("New rate from"). */
export function equipmentSheet(ctx, q) {
  const { ui, store } = ctx;
  const { h } = ui;
  const isNew = !q;
  const today = todayOf(store);
  const locs = store.list('locations');
  const people = store.list('employees', (e) => e.active !== false);
  const history = (q?.rateHistory || []).slice().sort((a, b) => String(b.from).localeCompare(String(a.from)));
  const extra = isNew ? null : h('div', { class: 'stack' },
    h('strong', null, 'Rate history'),
    history.length ? h('ul', { class: 'rep-list' }, history.map((r) => h('li', null, `From ${ui.fmtDate(r.from)}: ${ui.fmtMoney(r.rateCents)}/${r.rateUnit || q.rateUnit || 'hour'}`))) : h('p', { class: 'muted rep-small' }, 'One rate so far.'),
    h('p', { class: 'muted rep-small' }, 'A new rate from a date leaves the cost of earlier days alone.'));
  ui.formSheet({
    title: isNew ? 'New truck or equipment' : q.name || 'Equipment',
    submitLabel: isNew ? 'Add' : 'Save',
    fields: [
      { label: 'Name', name: 'name', value: q?.name || '', required: true, span: true },
      { label: 'Kind', name: 'kind', type: 'select', value: q?.kind || 'truck', options: [{ value: 'truck', label: 'Truck' }, { value: 'equipment', label: 'Equipment' }, { value: 'tool', label: 'Tool' }] },
      { label: 'Unit no.', name: 'unitNo', value: q?.unitNo || '' },
      { label: 'Plate', name: 'plate', value: q?.plate || '' },
      { label: 'Cost to the job', name: 'rateCents', type: 'money', value: q?.rateCents ?? 0 },
      { label: 'Per', name: 'rateUnit', type: 'select', value: q?.rateUnit || 'day', options: [{ value: 'hour', label: 'Hour' }, { value: 'day', label: 'Day' }] },
      isNew ? null : { label: 'New rate applies from', name: 'rateFrom', type: 'date', value: today, hint: 'When you change the rate' },
      { label: 'T&M bill rate (optional)', name: 'billRateCents', type: 'money', value: q?.billRateCents ?? null },
      { label: 'Van stock location', name: 'locationId', type: 'select', value: q?.locationId || '', options: ui.recordOptions(locs, 'name', '— none —'), hint: 'The van this truck carries, so its driver counts it' },
      { label: 'Usual driver', name: 'defaultEmployeeId', type: 'select', value: q?.defaultEmployeeId || '', options: ui.recordOptions(people, 'name', '— none —') },
      { label: 'Active', name: 'active', type: 'checkbox', value: q ? q.active !== false : true },
      { label: 'Note', name: 'note', value: q?.note || '', span: true },
    ].filter(Boolean),
    extra,
    onSubmit: (v, form) => {
      const billRaw = form.querySelector('[name=billRateCents]').value.trim();
      const rec = {
        name: String(v.name).trim().slice(0, 120), kind: v.kind, unitNo: v.unitNo || null, plate: v.plate || null, rateCents: v.rateCents, rateUnit: v.rateUnit,
        billRateCents: billRaw === '' ? null : v.billRateCents, locationId: v.locationId || null, defaultEmployeeId: v.defaultEmployeeId || null, active: v.active, note: v.note || null,
      };
      if (isNew) {
        store.add('equipment', { ...rec, rateHistory: [{ from: today, rateCents: v.rateCents, rateUnit: v.rateUnit }] });
        ui.toast('Added', 'success');
        return;
      }
      const changed = v.rateCents !== q.rateCents || v.rateUnit !== (q.rateUnit || 'day');
      let rateHistory = (q.rateHistory || []).slice();
      if (changed) {
        const from = /^\d{4}-\d{2}-\d{2}$/.test(v.rateFrom) ? v.rateFrom : today;
        if (!rateHistory.length) rateHistory.push({ from: '1900-01-01', rateCents: q.rateCents || 0, rateUnit: q.rateUnit || 'day' });
        rateHistory = rateHistory.filter((r) => r.from !== from).concat({ from, rateCents: v.rateCents, rateUnit: v.rateUnit }).sort((a, b) => a.from.localeCompare(b.from)).slice(-200);
      }
      store.update('equipment', q.id, { ...rec, rateHistory }, { summary: `equipment ${rec.name}` });
      ui.toast('Saved', 'success');
    },
  });
}
