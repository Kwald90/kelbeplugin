// Safety dashboard for managers: FLHA completion, near misses and incidents with a 6-month
// trend, open corrective actions, overdue inspections, expiring training. CSV export.
// Flow (docs/ux/flow-guide.md): the numbers as tiles, the trend chart, then the lists as rows.
import { dashboardStats, dashboardCsv, flhaCompletion, addDays } from '../../lib/safety.js';
import { inspectionSchedule, templateById } from '../../lib/safety-inspections.js';
import { nameOf, jobLabel, ICON_HARDHAT } from './common.js';
import { actionList } from './actions.js';
import { dayLabel } from '../fielddocs/kit.js';

export function dashboardTab(el, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const today = ui.today();
  const sched = inspectionSchedule(store.list('safetyInspections'), today);
  const stats = dashboardStats({
    today, days: 30,
    flhas: store.list('flhas'), schedule: store.list('schedule'), timeEntries: store.list('timeEntries'),
    incidents: store.list('incidents'), actions: store.list('correctiveActions'), inspectionStatus: sched,
    certs: store.list('certifications', (c) => c.employeeId),
  });
  const csv = () => {
    ui.download(`safety-dashboard-${today}.csv`, dashboardCsv(stats, store.settings().company?.name || ''), 'text/csv');
    store.log('export', 'Safety dashboard CSV', 'safety');
  };
  el.append(h('p', { class: 'fd-hint sf-window' }, `Last 30 days: ${ui.fmtDate(stats.from)} – ${ui.fmtDate(stats.to)}`));
  el.append(h('div', { class: 'grid stat-grid sf-stats' },
    ui.stat({ label: 'FLHA completion', value: stats.flhaPct == null ? '—' : `${stats.flhaPct}%`, hint: `${stats.flhaDone} of ${stats.flhaExpected} worker-days`, tone: stats.flhaPct == null ? null : stats.flhaPct >= 90 ? 'success' : 'danger' }),
    ui.stat({ label: 'Near misses', value: stats.nearMisses, hint: 'reported, 30 days' }),
    ui.stat({ label: 'Incidents', value: stats.incidents, hint: '30 days', tone: stats.incidents ? 'danger' : 'success' }),
    ui.stat({ label: 'Open corrective actions', value: stats.openActions, hint: `${stats.overdueActions} overdue`, tone: stats.overdueActions ? 'danger' : null }),
    ui.stat({ label: 'Overdue inspections', value: stats.overdueInspections, tone: stats.overdueInspections ? 'danger' : 'success' }),
    ui.stat({ label: 'Training expiring', value: stats.expiringTraining, hint: `${stats.expiredTraining} expired`, tone: stats.expiredTraining ? 'danger' : stats.expiringTraining ? 'accent' : null })));

  // Trend: two bars per month, near misses and incidents, with the numbers written out.
  const max = Math.max(1, ...stats.trend.series.map((s) => Math.max(s.nearMiss, s.incident)));
  const monthName = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' });
  el.append(h('section', { class: 'ios-group fd-group' }, h('div', { class: 'ios-group-header' }, h('h2', null, 'Reports by month')),
    h('div', { class: 'fd-card sf-trend', role: 'img', 'aria-label': `Near misses and incidents per month: ${stats.trend.series.map((s) => `${monthName(s.month)} ${s.nearMiss} near misses, ${s.incident} incidents`).join('; ')}` },
      h('div', { class: 'sf-legend' }, h('span', { class: 'sf-key nm' }), 'Near misses', h('span', { class: 'sf-key inc' }), 'Incidents',
        stats.trend.ratio != null ? h('span', { class: 'muted' }, ` · ${stats.trend.ratio} near misses per incident`) : null),
      h('div', { class: 'sf-bars' }, stats.trend.series.map((s) => h('div', { class: 'sf-bar-col' },
        h('div', { class: 'sf-bar-pair' },
          h('div', { class: 'sf-bar nm', style: { height: `${(s.nearMiss / max) * 100}%` } }, h('span', null, s.nearMiss || '')),
          h('div', { class: 'sf-bar inc', style: { height: `${(s.incident / max) * 100}%` } }, h('span', null, s.incident || ''))),
        h('div', { class: 'sf-bar-label' }, monthName(s.month))))))));

  // Who hasn't filed today.
  const todayGap = flhaCompletion({ flhas: store.list('flhas'), schedule: store.list('schedule'), timeEntries: store.list('timeEntries'), from: today, to: today });
  el.append(ui.listGroup({ header: `FLHAs today · ${todayGap.done} of ${todayGap.expected}`, className: 'fd-list' }, todayGap.missing.length
    ? todayGap.missing.map((m) => ui.listRow({ icon: ICON_HARDHAT, tone: 'orange', title: nameOf(store, m.employeeId), subtitle: jobLabel(store.get('jobs', m.jobId)) || null, badge: ui.badge('missing', 'warning') }))
    : ui.listRow({ icon: 'check', tone: 'green', title: todayGap.expected ? 'Everyone scheduled today has filed' : 'Nobody is scheduled or clocked in today' })));

  const overdue = sched.filter((s) => s.state !== 'ok');
  el.append(ui.listGroup({ header: 'Inspections due', className: 'fd-list' }, overdue.length ? overdue.map((s) => ui.listRow({
    icon: 'check', tone: s.state === 'overdue' ? 'red' : 'orange', title: `${templateById(s.templateId)?.title || s.templateId}${s.assetTag ? ` · ${s.assetTag}` : ''}`, subtitle: `last ${dayLabel(ui, s.lastDate)}`,
    badge: ui.badge(`${s.state} · ${ui.fmtDate(s.nextDue)}`, s.state === 'overdue' ? 'danger' : 'warning'), href: `#/safety/inspections/${s.inspection.id}` }))
    : ui.listRow({ icon: 'check', tone: 'green', title: 'Nothing due' })));

  const open = store.list('correctiveActions', (a) => a.status !== 'done' && a.status !== 'verified').sort((a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')));
  el.append(ui.listGroup({ header: 'Open corrective actions', className: 'fd-list' }, actionList(ctx, open.slice(0, 20), 'None open.')));
  el.append(ui.listGroup({ footer: `Window ${stats.from} to ${stats.to}. FLHA completion counts every worker scheduled or clocked in on a job that day (${addDays(today, -29)} onward).` },
    ui.listRow({ icon: 'download', tone: 'gray', title: 'Export CSV', subtitle: 'These numbers, for the safety committee or the board', onClick: csv })));
}
