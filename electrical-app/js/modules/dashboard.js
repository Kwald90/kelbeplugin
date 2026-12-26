// S11 Dashboard: today at a glance, plus every alert the other modules raise.
// Apple-style flow (docs/ux/flow-guide.md): one status card on top (your clock and the day's read),
// Working on, what needs attention as an inset list, quick actions, the business in rows, and the
// supporting detail (who is on site, crew progress, drawings, activity) behind disclosure rows.
// New quote is the one big action, in the action bar.
import { invoiceShown, moneyFormatter } from '../lib/money.js';
import { onboardingCard } from './onboarding.js';
import { workplanTiles } from './workplan.js';
import { weekHoursTile } from './time.js';
import { moduleOn, switchOn, hrefModule } from '../lib/modules.js';
import { WHEEL, wheelPrefs, orderWheelByUse, addedShortcuts } from '../lib/wheel.js';
import { noteUse } from '../lib/usage-rank.js';
import { isShort } from '../lib/shelf.js';
import { toolAlerts, toolPath, toolTitle } from '../lib/toolbox.js';
import { jobFocus, onJobFocus, jobLabel } from '../lib/job-focus.js';
import { workingOnPicker } from '../lib/job-focus-ui.js';
import { renderWheelEditor } from '../lib/wheel-editor.js';
import { MODULES } from './index.js';
import { unbilledAcrossJobs } from '../lib/tm.js';
import { tmSources } from './jobs.js';
import { dashboardActions, dashboardRouteAllowed } from '../lib/dashboard-actions.js';
import { readyToBill } from '../lib/receivables.js';

/**
 * Bills whose prices are above the PO or price book and not acknowledged (r1-get-paid.md 6.3, R1-E's
 * costing.js priceVariances). Null until that library is there.
 */
function varianceCount(costing, store) {
  if (typeof costing?.priceVariances !== 'function') return null;
  const purchaseOrders = store.list('purchaseOrders');
  const items = store.list('items');
  const tolerancePct = store.settings().costing?.priceVariancePct ?? 2;
  let n = 0;
  for (const bill of store.list('bills', (b) => ['open', 'paid'].includes(b.status) && !b.varianceAck)) {
    try { if ((costing.priceVariances(bill, { purchaseOrders, items, tolerancePct }) || []).length) n++; } catch { /* skip that bill */ }
  }
  return n;
}

// Tile colours: attention rows by tone, quick actions by shortcut (the same as Today).
const TONE_TILE = { danger: 'red', warning: 'orange', accent: 'amber', info: 'blue' };
const QUICK_TONE = { clock: 'amber', draw: 'orange', lead: 'blue', quote: 'blue', job: 'orange', material: 'teal', receipt: 'green', invoice: 'green', calc: 'gray', sops: 'purple' };

export default {
  id: 'dashboard',
  title: 'Dashboard',
  icon: 'home',
  group: 'home',
  perm: 'dashboard',
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    const moduleEnabled = typeof ctx.on === 'function' ? ctx.on : () => true;
    const expanded = new Set();
    let costing = null;
    // Money roles only: the ready-to-bill and price-variance rows (4.7).
    const billing = () => auth.can('invoices') && (auth.seesMoney?.() ?? true) && moduleOn(store.settings(), 'invoices');
    if (billing() && store.count('bills') > 0) import('../lib/costing.js').then((m) => { costing = m; if (root.isConnected) draw(); }).catch(() => {});

    // Due sequence steps are queued whenever the office opens the app (not when follow-ups are off).
    if (auth.can('sequences') && moduleOn(store.settings(), 'sequences')) import('./sequences.js').then((m) => m.processSequences?.(store)).catch(() => {});

    // "Working on": built once (one focus listener for the screen's life); it repaints itself on a
    // focus change and each draw refreshes its job list.
    const picker = workingOnPicker(ctx);

    const draw = () => {
      const keep = root.closest?.('.main')?.scrollTop;
      ui.clear(root);
      const focus = jobFocus(store, auth);
      picker.refresh();
      const me = auth.current();
      const settings = store.settings();
      const money = moneyFormatter(settings);
      // Rows, alerts and buttons for turned-off modules are left out (Settings → Modules).
      const on = (m) => moduleOn(settings, m);
      const allowed = (href) => dashboardRouteAllowed(settings, (p) => auth.can(p), href);
      const moneyVisible = auth.seesMoney();
      // A quiet disclosure row (inset grouped) for supporting detail; it remembers being open.
      const detail = (id, label, ...content) => h('details', { class: 'dash-details', open: expanded.has(id), dataset: { dashDetail: id },
        onToggle: (e) => { if (!e.currentTarget.isConnected) return; if (e.currentTarget.open) expanded.add(id); else expanded.delete(id); } },
      h('summary', null, label), h('div', { class: 'dash-details-body' }, ...content));
      const day = ui.today();
      const hour = new Date().getHours();
      const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
      const jobs = store.list('jobs');
      const jobById = new Map(jobs.map((j) => [j.id, j]));
      const empById = new Map(store.list('employees').map((e) => [e.id, e]));
      const avatar = (e, size = 28) => h('span', { class: 'avatar dash-avatar', 'aria-hidden': 'true', style: { background: e?.color || '#5f5a51', width: `${size}px`, height: `${size}px` } }, ui.initials(e?.name || 'System'));

      // ---- numbers ----
      const openLeads = store.list('leads', (l) => !['won', 'lost'].includes(l.stage));
      const pipeline = openLeads.reduce((s, l) => s + (l.valueCents || 0), 0);
      const active = jobs.filter((j) => j.status === 'in-progress');
      const invoices = moneyVisible && allowed('#/invoices') ? store.list('invoices', (i) => !['void', 'draft'].includes(i.status)) : [];
      const shown = new Map(invoices.map((i) => [i.id, invoiceShown(store, i)]));
      const outstanding = invoices.reduce((s, i) => s + Math.max(0, shown.get(i.id).balanceCents), 0);
      const overdue = invoices.filter((i) => shown.get(i.id).status === 'overdue');
      const onClock = allowed('#/time') ? store.list('timeEntries', (e) => !e.clockOut && (auth.isManager() || e.employeeId === me.id)) : [];
      const myOpen = onClock.find((e) => e.employeeId === me.id);
      const unbilled = moneyVisible && allowed('#/invoices') && allowed('#/jobs') ? unbilledAcrossJobs(jobs.filter((j) => !['lead'].includes(j.status)), { settings, ...tmSources(store), dayOf: ui.localDay }) : null;
      const ready = billing() ? readyToBill({ jobs, invoices: store.list('invoices'), payments: store.list('payments'), ...tmSources(store), settings, dayOf: ui.localDay }, { asOf: day }) : null;
      const variances = billing() ? varianceCount(costing, store) : null;

      const stat = (o) => ui.listRow({ ...o, multiline: false });
      const overview = [
        moneyVisible && allowed('#/leads') ? stat({ icon: 'funnel', tone: 'purple', title: 'Open pipeline', subtitle: `${openLeads.length} open leads`, value: money(pipeline, { whole: true }), href: '#/leads' }) : null,
        allowed('#/jobs') ? stat({ icon: 'briefcase', tone: 'orange', title: 'Jobs in progress', subtitle: `${jobs.filter((j) => j.status === 'scheduled').length} scheduled`, value: String(active.length), href: '#/jobs' }) : null,
        moneyVisible && allowed('#/invoices') ? stat({ icon: 'receipt', tone: overdue.length ? 'red' : 'green', title: 'Owed to you', subtitle: overdue.length ? `${overdue.length} overdue` : 'nothing overdue',
          value: h('span', { class: overdue.length ? 'dash-value-danger' : null }, money(outstanding, { whole: true })), href: '#/invoices' }) : null,
        unbilled ? stat({ icon: 'clock', tone: 'amber', title: 'Unbilled T&M', subtitle: unbilled.count ? `${unbilled.count} time & material job${unbilled.count === 1 ? '' : 's'} · ${unbilled.hours} h` : 'all billed',
          value: money(unbilled.cents, { whole: true }), href: '#/jobs', dataset: { unbilledTm: String(unbilled.cents) } }) : null,
        ready ? stat({ icon: 'file-text', tone: ready.length ? 'amber' : 'gray', title: 'Ready to bill', subtitle: ready.length ? `oldest ${ready[0].ageDays} day${ready[0].ageDays === 1 ? '' : 's'}` : 'nothing waiting',
          value: String(ready.length), href: '#/invoices/ready', dataset: { readyToBill: String(ready.length) } }) : null,
        variances != null ? stat({ icon: 'alert', tone: variances ? 'orange' : 'gray', title: 'Price variances', subtitle: variances ? 'bills above the PO or price book' : 'none to check',
          value: String(variances), href: '#/purchasing', dataset: { variances: String(variances) } }) : null,
        allowed('#/time') ? stat({ icon: 'users', tone: onClock.length ? 'green' : 'gray', title: 'On the clock', subtitle: onClock.map((e) => empById.get(e.employeeId)?.name.split(' ')[0]).filter(Boolean).join(', ') || 'nobody yet',
          value: String(onClock.length), href: '#/time' }) : null,
      ].filter(Boolean);

      // ---- quick actions (home's own shortcut list, scope 'home' — independent of the + wheel) ----
      const wprefs = wheelPrefs(auth.current?.()?.id, 'home');
      const quickPool = [...WHEEL, ...addedShortcuts(wprefs)].filter((w) => auth.can(w.perm) && moduleEnabled(hrefModule('#/' + w.go)));
      // Their own arrangement wins; otherwise the shortcuts they use most come first.
      const quick = orderWheelByUse(quickPool, wprefs).slice(0, 8);
      // Edit the home's quick actions right here: its own per-device list, separate from the + wheel.
      const openQuickEditor = () => {
        const host = h('div', { class: 'stack wheel-prefs' });
        renderWheelEditor(host, { ui, auth, on: moduleEnabled, modules: MODULES, scope: 'home' });
        const s = ui.openSheet({ title: 'Edit quick actions', body: host, actions: [ui.button('Done', { variant: 'primary', onClick: () => s.close() })] });
      };
      const quickGrid = quickPool.length ? h('section', { class: 'ios-group prominent dash-quick', 'aria-labelledby': 'dash-quick-title' },
        h('div', { class: 'ios-group-header' }, h('h2', { id: 'dash-quick-title' }, 'Quick actions'),
          h('button', { type: 'button', class: 'dash-link-btn', onClick: openQuickEditor, 'aria-label': 'Edit quick actions' }, 'Edit')),
        quick.length ? ui.quickActions(quick.map((w) => ({ label: w.label, icon: w.icon, tone: QUICK_TONE[w.id] || 'gray', href: '#/' + w.go, onClick: () => noteUse('quick', w.id), dataset: { quick: w.id } })))
          : h('p', { class: 'ios-group-footer' }, 'No shortcuts shown. Tap Edit to add some.')) : null;

      // ---- today's crew board ----
      const todays = allowed('#/schedule') && allowed('#/jobs') ? store.list('schedule', (s) => s.date === day) : [];
      const byJob = new Map();
      for (const s of todays) { if (!byJob.has(s.jobId)) byJob.set(s.jobId, []); byJob.get(s.jobId).push(s); }
      const onSite = ui.listGroup({ className: 'dash-sites', footer: byJob.size ? null : 'Nobody is scheduled today.' }, [...byJob].map(([jobId, rows]) => {
        const j = jobById.get(jobId);
        const people = [...new Set(rows.map((r) => r.employeeId))].map((id) => empById.get(id));
        return ui.listRow({
          icon: 'users', tone: 'purple', multiline: true,
          title: j ? `${j.number} · ${j.title}` : 'Job removed', subtitle: [people.map((e) => e?.name || 'Unassigned').join(', '), j ? String(j.status || '').replace(/-/g, ' ') : null, j?.address].filter(Boolean).join(' · '),
          href: `#/jobs/${jobId}`,
        });
      }), ui.listRow({ icon: 'calendar', tone: 'red', title: 'Open the schedule', href: '#/schedule' }));

      // ---- alerts ----
      const alerts = [];
      const add = (tone, iconName, text, href) => alerts.push({ tone, iconName, text, href });

      for (const e of store.list('employees', (x) => x.active !== false && x.licenceExpiry)) {
        const d = ui.daysUntil(e.licenceExpiry);
        if (d < 0) add('danger', 'id-card', `${e.name}'s licence expired ${-d} days ago`, `#/employees/${e.id}`);
        else if (d <= 30) add('warning', 'id-card', `${e.name}'s licence expires in ${d} days`, `#/employees/${e.id}`);
      }
      for (const c of store.list('certifications')) {
        const d = ui.daysUntil(c.expiry);
        const who = c.employeeId ? empById.get(c.employeeId)?.name + ': ' : '';
        if (d < 0) add('danger', 'shield-check', `${who}${c.name} expired`, '#/compliance');
        else if (d <= 30) add('warning', 'shield-check', `${who}${c.name} expires in ${d} days`, '#/compliance');
      }
      for (const ins of store.list('inspections', (x) => x.result === 'scheduled' && ui.daysUntil(x.date) >= 0 && ui.daysUntil(x.date) <= 7)) {
        const j = jobById.get(ins.jobId);
        add('info', 'calendar', `${ins.type} inspection ${ui.daysUntil(ins.date) === 0 ? 'today' : 'on ' + ui.fmtDate(ins.date)}${j ? ' · ' + j.title : ''}`, '#/compliance');
      }
      for (const l of openLeads.filter((x) => x.nextActionAt && ui.daysUntil(x.nextActionAt) <= 0)) {
        add('accent', 'funnel', `Follow up: ${l.title} (${l.contactName || 'lead'})`, '#/leads');
      }
      for (const it of switchOn(settings, 'inventory') && !moduleOn(settings, 'shelf') ? store.list('items', (x) => x.reorderPoint > 0) : []) {
        const total = Object.values(it.stock || {}).reduce((s, q) => s + (Number(q) || 0), 0);
        if (total < it.reorderPoint) add('warning', 'box', `Low stock: ${it.name} (${total} ${it.unit})`, '#/inventory');
      }
      if (moduleOn(settings, 'shelf')) {
        const n = store.count('items', (x) => !x.archived && !x.mergedInto && isShort(x));
        if (n) add('warning', 'layers', n === 1 ? 'One item on the shelf is low' : `${n} items on the shelf are low`, '#/shelf/list');
      }
      if (moduleOn(settings, 'toolbox')) {
        const t = toolAlerts(store.list('tools', null, { omit: ['photos'] }), ui.today());
        if (t.overdue.length) add('warning', 'wrench', t.overdue.length === 1 ? `${toolTitle(t.overdue[0])} was due back ${ui.fmtDate(t.overdue[0].dueBack)}` : `${t.overdue.length} tools are late coming back`, t.overdue.length === 1 ? toolPath(t.overdue[0].id) : '#/toolbox');
        for (const x of auth.isManager() ? t.warranty.slice(0, 3) : []) add('info', 'wrench', `${toolTitle(x)}: warranty ends ${ui.fmtDate(x.warrantyEnd)}`, toolPath(x.id));
      }
      // Company set-up that invoices and the code book depend on.
      if (auth.can('settings')) {
        const co = settings.company || {};
        if (!co.province) add('warning', 'settings', 'Set your province: it picks the code amendments, permit authority and sales tax', '#/settings');
        else if (!co.gstHstNo && store.count('invoices') > 0) add('info', 'settings', 'Add your GST/HST number in Settings so it prints on invoices', '#/settings');
      }
      const queued = store.count('outbox', (o) => o.status === 'queued');
      if (queued) add('info', 'send', `${queued} follow-up message${queued > 1 ? 's' : ''} waiting in the outbox`, '#/sequences');
      // Material requests: what the office still has to order.
      if (auth.isManager()) {
        const waiting = store.count('materialRequests', (r) => (r.status || 'requested') === 'requested');
        const toOrder = store.count('materialRequests', (r) => r.status === 'sent');
        if (toOrder) add('accent', 'truck', `${toOrder} material request${toOrder === 1 ? '' : 's'} to order`, '#/materials');
        else if (waiting) add('info', 'truck', `${waiting} material request${waiting === 1 ? '' : 's'} going to the office at the next send`, '#/materials');
      }
      const toneOrder = { danger: 0, warning: 1, accent: 2, info: 3 };
      // Alerts about turned-off modules are left out (Settings → Modules).
      alerts.splice(0, alerts.length, ...alerts.filter((a) => allowed(a.href)));
      alerts.sort((a, b) => toneOrder[a.tone] - toneOrder[b.tone]);
      const priorities = dashboardActions({ settings, can: (p) => auth.can(p), seesMoney: moneyVisible, day, jobs,
        estimates: allowed('#/estimates') ? store.list('estimates') : [],
        schedule: allowed('#/schedule') ? store.list('schedule') : [],
        tasks: allowed('#/workplan') ? store.list('workTasks', null, { omit: ['photos'] }) : [],
        overdue: overdue.map((i) => ({ ...i, balanceCents: shown.get(i.id).balanceCents })),
        tmSources: moneyVisible && allowed('#/invoices') ? { ...tmSources(store), dayOf: ui.localDay } : {}, money });
      const attentionRows = [...priorities, ...alerts.map((a) => ({ ...a, title: a.text, action: 'Review' }))]
        .sort((a, b) => toneOrder[a.tone] - toneOrder[b.tone]);
      const actionRow = (a) => ui.listRow({ icon: a.iconName, tone: TONE_TILE[a.tone] || 'gray', title: a.title, subtitle: a.detail || null, value: a.action, href: a.href, multiline: true, dataset: { attention: a.tone } });
      const showAll = expanded.has('attention');
      const attention = ui.listGroup({ header: 'Needs attention', className: 'prominent dash-attention',
        footer: attentionRows.length ? 'Keep work moving: review a blocker, plan the next visit, or follow up.' : null },
      attentionRows.length ? [
        (showAll ? attentionRows : attentionRows.slice(0, 5)).map(actionRow),
        attentionRows.length > 5 ? ui.listRow({ icon: showAll ? 'chevron-up' : 'chevron-down', tone: 'gray', chevron: false, dataset: { attentionMore: '1' },
          title: showAll ? 'Show fewer' : `Show ${attentionRows.length - 5} more item${attentionRows.length - 5 === 1 ? '' : 's'}`,
          onClick: () => { if (showAll) expanded.delete('attention'); else expanded.add('attention'); draw(); } }) : null,
      ] : ui.listRow({ icon: 'check', tone: 'green', title: "You're up to date", subtitle: 'No action items in the modules you can access.', multiline: true }));

      // ---- recent drawings ----
      const drawings = store.list('drawings', (d) => !focus || d.jobId === focus, { omit: ['underlay', 'strokes', 'texts', 'rooms'] }).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 4);
      const drawingCards = auth.can('drawings') && on('drawings') ? h('div', { class: 'dash-drawings' },
        drawings.map((d) => h('a', { class: 'dash-drawing', href: `#/drawings/${d.id}` },
          h('div', { class: 'dash-thumb', style: { backgroundImage: d.thumb ? `url(${d.thumb})` : 'none' } }, d.thumb ? null : ui.icon('pen', 28)),
          h('div', { class: 'dash-drawing-name' }, d.name),
          h('div', { class: 'dash-drawing-sub' }, jobById.get(d.jobId)?.number || 'No job'))),
        h('a', { class: 'dash-drawing dash-drawing-new', href: '#/drawings/new' + (focus ? `?jobId=${encodeURIComponent(focus)}` : '') },
          ui.icon('plus', 28), h('span', null, 'New drawing'))) : null;

      // ---- activity ----
      const log = allowed('#/security') ? store.list('auditLog').slice(0, 8) : [];
      const activity = log.length ? ui.listGroup({ className: 'dash-activity' }, log.map((a) => {
        const who = empById.get(a.userId);
        return ui.listRow({ leading: avatar(who), multiline: true,
          title: h('span', null, h('strong', null, who?.name || 'System'), ` ${a.action} ${a.collection === 'app' ? '' : a.collection.replace(/s$/, '')} `, h('span', { class: 'dash-muted' }, a.summary)),
          subtitle: ui.fmtDateTime(a.at) });
      })) : null;

      const wp = allowed('#/workplan') && allowed('#/today') && auth.can('kpis') ? workplanTiles(ctx) : null;
      const hours = allowed('#/time') ? weekHoursTile(ctx) : null;

      // ---- the status card: your clock and a one-line read on the day ----
      const needs = attentionRows.length;
      const bits = [];
      if (needs) bits.push(`${needs} thing${needs === 1 ? '' : 's'} need${needs === 1 ? 's' : ''} you`);
      if (active.length) bits.push(`${active.length} job${active.length === 1 ? '' : 's'} on the go`);
      const read = bits.length ? bits.join(' · ') : "You're all clear.";
      const clock = auth.can('time') && on('time');
      const status = myOpen && clock
        ? ui.statusCard({ tone: 'live', icon: myOpen.kind === 'travel' ? 'truck' : 'zap', eyebrow: myOpen.kind === 'travel' ? 'Travelling' : 'On the clock', since: myOpen.clockIn, label: 'Your day',
          title: jobById.get(myOpen.jobId)?.title || 'No job picked', meta: `Since ${ui.fmtTime(myOpen.clockIn)} · ${read}`,
          action: ui.button('Open time clock', { href: '#/time', size: 'lg' }), dataset: { dashClock: 'on' } })
        : ui.statusCard({ tone: needs ? 'accent' : 'neutral', icon: clock ? 'clock' : 'home', eyebrow: clock ? 'Not clocked in' : 'Today', label: 'Your day',
          title: `${hello}, ${me.name.split(' ')[0]}`, meta: read,
          action: clock ? ui.button('Clock in', { href: '#/time', size: 'lg', icon: 'clock' }) : null, dataset: { dashClock: clock ? 'off' : 'none' } });

      const newQuote = allowed('#/estimates');
      const newLead = allowed('#/leads');
      const bar = newQuote || newLead ? ui.actionBar(
        newQuote ? { label: 'New quote', icon: 'file-text', href: '#/estimates/new' } : { label: 'New lead', icon: 'funnel', href: '#/leads?new=1' },
        newQuote && newLead ? { label: '', icon: 'funnel', title: 'New lead', href: '#/leads?new=1' } : null) : null;

      root.append(ui.page({
        title: 'Dashboard',
        subtitle: [new Date().toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' }), settings.company?.name].filter(Boolean).join(' · '),
        className: 'is-reading dash-page',
      },
      status,
      picker,
      attention,
      quickGrid,
      overview.length ? ui.listGroup({ header: 'Business overview', className: 'prominent dash-stats' }, overview) : null,
      onboardingCard(ctx),
      allowed('#/schedule') && allowed('#/jobs') ? detail('sites', byJob.size ? `Today on site · ${byJob.size}` : 'Today on site', onSite) : null,
      wp || hours ? detail('crew', 'Crew progress & hours', wp, hours) : null,
      drawingCards ? detail('drawings', focus ? `Recent plans & drawings · ${jobLabel(jobById.get(focus))}` : 'Recent plans & drawings', drawingCards) : null,
      activity ? detail('activity', 'Recent activity', activity) : null,
      bar));
      if (keep != null) { const m = root.closest?.('.main'); if (m) m.scrollTop = keep; }
    };

    draw();
    let pending = null;
    const off = store.on('*', () => { clearTimeout(pending); pending = setTimeout(draw, 50); });
    // Quick-action edits live in localStorage (not the store), so redraw the home when they change.
    // Only the home's own list (scope 'home') matters here; ignore + wheel (scope 'wheel') edits.
    const onWheel = (e) => { if ((e.detail?.scope || 'wheel') !== 'home') return; clearTimeout(pending); pending = setTimeout(draw, 50); };
    addEventListener('ft:wheel-changed', onWheel);
    const offFocus = onJobFocus(() => { clearTimeout(pending); pending = setTimeout(draw, 50); });
    return () => { clearTimeout(pending); off(); offFocus(); removeEventListener('ft:wheel-changed', onWheel); };
  },
};
