// Safety: field level hazard assessments, toolbox talks, incidents and near misses,
// inspections, training and orientation, emergency info per job, and the manager dashboard.
// Every role files and signs; managers investigate, assign and see medical details.
// Background, rules and sources: docs/safety/README.md. Pure logic: js/lib/safety*.js.
// Flow (docs/ux/flow-guide.md): sibling sections in one scrollable row of tabs; Today leads with
// big report tiles, the day's hazard assessment as a status card and "Start FLHA" in the action bar;
// each list has the job row on top and its one action in the action bar; records are pushed screens.
import { hasFlhaToday, flhaFor, lastFlha, isSigned, flhaRequired, openActions } from '../lib/safety.js';
import { emergencyCard, jobSafetyOf } from '../lib/safety-emergency.js';
import { inspectionSchedule } from '../lib/safety-inspections.js';
import { ICON_HARDHAT, ICON_STOP, me, todaysJobs, jobLabel, emptyNoEmployee, focusOf, listJob, listNote } from './safety/common.js';
import { onJobFocus } from '../lib/job-focus.js';
import { flhaView } from './safety/flha.js';
import { talksList, talkView } from './safety/talks.js';
import { incidentsList, incidentForm, incidentView } from './safety/incidents.js';
import { inspectionsList, inspectionView, startInspection } from './safety/inspections.js';
import { actionsTab, actionList } from './safety/actions.js';
import { trainingTab } from './safety/training.js';
import { dashboardTab } from './safety/dashboard.js';
import { jobInfoView } from './safety/jobinfo.js';
import { dayLabel, groupBy, loadKitCss } from './fielddocs/kit.js';

const TABS = [
  { id: 'today', label: 'Today' }, { id: 'flhas', label: 'FLHAs' }, { id: 'talks', label: 'Toolbox talks' },
  { id: 'incidents', label: 'Incidents' }, { id: 'actions', label: 'Actions' }, { id: 'inspections', label: 'Inspections' },
  { id: 'training', label: 'Training' }, { id: 'dashboard', label: 'Dashboard', manager: true },
];

export default {
  id: 'safety',
  title: 'Safety',
  icon: ICON_HARDHAT,
  group: 'field',
  perm: 'safety',
  render(root, ctx) {
    loadKitCss();
    const [sub, id] = ctx.params;
    if (sub === 'flha') return flhaView(root, ctx, id || 'new');
    if (sub === 'talks' && id) return talkView(root, ctx, id);
    if (sub === 'incidents' && id === 'new') return incidentForm(root, ctx);
    if (sub === 'incidents' && id) return incidentView(root, ctx, id);
    if (sub === 'inspections' && id) return inspectionView(root, ctx, id);
    if (sub === 'job' && id) return jobInfoView(root, ctx, id);
    return home(root, ctx);
  },
};

function home(root, ctx) {
  const { store, ui, auth, query } = ctx;
  const { h } = ui;
  const manager = auth.isManager();
  const tabs = TABS.filter((t) => !t.manager || manager);
  let tab = tabs.some((t) => t.id === query.tab) ? query.tab : 'today';
  const tabHost = h('div', { class: 'sf-tabs' });
  const body = h('div', { class: 'sf-body' });
  // Lists open on the "Working on" job; the job row on top of a list changes it until the focus changes.
  const scope = { jobId: null };
  const draw = () => {
    ui.clear(tabHost).append(ui.tabs(tabs, tab, (t) => { tab = t; history.replaceState(null, '', `#/safety?tab=${t}`); draw(); }));
    // The row scrolls sideways on a phone: keep the chosen tab in view.
    requestAnimationFrame(() => { const b = tabHost.querySelector('[aria-selected="true"]'); b?.scrollIntoView?.({ inline: 'center', block: 'nearest' }); });
    ui.clear(body);
    const render = { today, flhas: flhaTab, talks: talksList, incidents: incidentsList, actions: actionsTab, inspections: inspectionsList, training: trainingTab, dashboard: dashboardTab }[tab];
    try { render(body, { ...ctx, safetyScope: scope, safetyRedraw: draw }); } catch (e) { console.error(e); body.append(ui.empty({ icon: 'alert', title: 'Something went wrong', text: e.message })); }
  };
  root.append(ui.page({ title: 'Safety', className: 'is-reading sf-page' }, tabHost, body));
  draw();
  // Redraw when records change, but not while someone is typing or signing in a sheet.
  let pending = false;
  const redraw = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; if (!document.querySelector('.sheet, .dialog')) draw(); }, 50); };
  const offs = ['flhas', 'toolboxTalks', 'incidents', 'correctiveActions', 'safetyInspections', 'siteOrientations', 'jobSafety', 'certifications'].map((c) => store.on(c, redraw));
  offs.push(onJobFocus(() => { scope.jobId = null; redraw(); }));
  return () => offs.forEach((f) => f());
}

/** My day in safety: report tiles, the FLHA for each of my jobs, talks to sign, my actions, emergency info. */
function today(el, ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const person = me(ctx);
  const t = ui.today();
  const flhas = store.list('flhas');
  // Big tiles for gloved hands: report first, then inspect and the FLHA.
  el.append(h('div', { class: 'sf-quick' }, ui.quickActions([
    { label: 'Near miss', icon: 'alert', tone: 'orange', href: '#/safety/incidents/new?kind=near-miss' },
    { label: 'Incident', icon: ICON_STOP, tone: 'red', href: '#/safety/incidents/new?kind=incident' },
    { label: 'Inspect', icon: 'check', tone: 'blue', onClick: () => startInspection(ctx) },
    { label: 'FLHA', icon: ICON_HARDHAT, tone: 'amber', href: '#/safety/flha/new' },
  ], { label: 'Report or start' })));
  if (!person.id) { el.append(emptyNoEmployee(ui)); return; }

  // The "Working on" job leads, then the jobs they're on today.
  const focused = focusOf(ctx) ? store.get('jobs', focusOf(ctx)) : null;
  const jobs = [focused, ...todaysJobs(store, person.id, t).filter((j) => j.id !== focused?.id)].filter(Boolean);
  const states = jobs.map((j) => {
    const f = flhaFor(person.id, j.id, t, flhas);
    return { j, f, prev: !f ? lastFlha(person.id, j.id, t, flhas) : null, required: flhaRequired(jobSafetyOf(store, j.id), store.settings()), ok: hasFlhaToday(person.id, j.id, t, flhas) };
  });
  const nb = (j) => String(j.number || jobLabel(j)).replace(/-/g, '‑'); // a non-breaking hyphen keeps J-1001 on one line
  const stop = states.find((s) => s.f?.stopWork);
  const todo = states.find((s) => !s.ok);
  // The day's state on top: work stopped, an FLHA to do (required first), or all signed.
  el.append(ui.statusCard(stop ? { tone: 'danger', icon: ICON_STOP, eyebrow: 'Stop work', title: `Work stopped on ${nb(stop.j)}`, meta: stop.f.stopWorkReason || 'Tell your foreman.' }
    : todo ? { tone: todo.required ? 'warning' : 'accent', icon: ICON_HARDHAT, eyebrow: 'Before you start', title: `Hazard assessment for ${nb(todo.j)}`, meta: todo.required ? 'This job requires an FLHA before work.' : 'Take two minutes: hazards, controls, PPE, sign.' }
      : jobs.length ? { tone: 'success', icon: 'check', eyebrow: 'Today', title: 'Hazard assessments done', meta: `${states.length} job${states.length === 1 ? '' : 's'} · signed` }
        : { tone: 'neutral', icon: ICON_HARDHAT, eyebrow: 'Today', title: 'Not scheduled on a job', meta: 'You can still start an FLHA for any job.' }));

  for (const j of jobs) {
    const card = emergencyCard(ctx, j.id, { compact: true, editHref: auth.isManager() ? `#/safety/job/${j.id}` : null });
    if (card) el.append(card);
  }
  el.append(ui.listGroup({ header: 'Your hazard assessments today', className: 'fd-list sf-flha-today' },
    states.length ? states.flatMap(({ j, f, prev, required, ok }) => [
      ui.listRow({
        icon: ICON_HARDHAT, tone: f?.stopWork ? 'red' : ok ? 'green' : f ? 'amber' : required ? 'red' : 'gray',
        title: jobLabel(j), subtitle: f ? (isSigned(f) ? 'Signed' : 'Draft: finish and sign') : required ? 'FLHA required before work' : 'FLHA',
        badge: f?.stopWork ? ui.badge('stop work', 'danger') : ok ? ui.badge('signed', 'success') : f ? ui.badge('draft', 'warning') : ui.badge('not done', required ? 'danger' : 'neutral'),
        href: f ? `#/safety/flha/${f.id}` : `#/safety/flha/new?jobId=${j.id}`, dataset: { flhaJob: j.id },
      }),
      !f && prev ? ui.listRow({ icon: 'copy', tone: 'gray', title: 'Same as last time, re-checked', subtitle: `Copy ${dayLabel(ui, prev.date)} and re-check every hazard`, href: `#/safety/flha/new?jobId=${j.id}&copy=${prev.id}` }) : null,
    ]) : ui.listRow({ icon: ICON_HARDHAT, tone: 'gray', title: 'Start an FLHA anyway', subtitle: 'You are not scheduled on a job today', href: '#/safety/flha/new' })));

  const talks = store.list('toolboxTalks', (x) => x.status !== 'cancelled' && x.date === t && !(x.attendees || []).some((a) => a.employeeId === person.id));
  if (talks.length) {
    el.append(ui.listGroup({ header: 'Toolbox talks to sign', className: 'fd-list' }, talks.map((x) => ui.listRow({
      icon: 'book', tone: 'blue', title: x.title, subtitle: [x.time, x.location].filter(Boolean).join(' · ') || null, badge: ui.badge('sign', 'accent'), href: `#/safety/talks/${x.id}` }))));
  }

  const mine = openActions(store.list('correctiveActions', (a) => a.ownerId === person.id), t);
  if (mine.open) el.append(ui.listGroup({ header: `Your corrective actions · ${mine.open}`, className: 'fd-list' }, actionList(ctx, mine.list)));

  if (auth.isManager()) {
    const due = inspectionSchedule(store.list('safetyInspections'), t).filter((s) => s.state === 'overdue');
    const reports = store.list('incidents', (r) => (r.status || 'reported') === 'reported');
    const stops = flhas.filter((f) => f.date === t && f.stopWork);
    const toReview = flhas.filter((f) => f.date === t && isSigned(f) && !f.review);
    el.append(ui.listGroup({ header: 'Needs a manager', className: 'fd-list sf-manager' },
      ui.listRow({ icon: ICON_STOP, tone: stops.length ? 'red' : 'green', title: 'Stop work today', value: String(stops.length), href: '#/safety?tab=flhas' }),
      ui.listRow({ icon: 'alert', tone: reports.length ? 'orange' : 'gray', title: 'New reports', value: String(reports.length), href: '#/safety?tab=incidents' }),
      ui.listRow({ icon: ICON_HARDHAT, tone: toReview.length ? 'blue' : 'gray', title: 'FLHAs to review', value: String(toReview.length), href: '#/safety?tab=flhas' }),
      ui.listRow({ icon: 'check', tone: due.length ? 'red' : 'green', title: 'Inspections overdue', value: String(due.length), href: '#/safety?tab=inspections' })));
    if (stops.length || toReview.length) {
      el.append(ui.listGroup({ header: 'To review', className: 'fd-list' }, [...stops, ...toReview].map((f) => ui.listRow({
        icon: ICON_HARDHAT, tone: f.stopWork ? 'red' : 'blue', title: store.get('employees', f.employeeId)?.name || '—', subtitle: jobLabel(store.get('jobs', f.jobId)) || null,
        badge: f.stopWork ? ui.badge('stop work', 'danger') : ui.badge('review', 'info'), href: `#/safety/flha/${f.id}` }))));
    }
  }
  // The one big action: the next FLHA to do.
  if (todo && !ctx.readOnly) {
    el.append(ui.actionBar({ label: `Start FLHA · ${todo.j.number || 'job'}`, icon: 'plus', href: `#/safety/flha/new?jobId=${todo.j.id}`, dataset: { primary: 'start-flha' } }));
  }
}

function flhaTab(el, ctx) {
  const { store, ui, auth } = ctx;
  const person = me(ctx);
  const job = listJob(ctx);
  const rows = store.list('flhas', (f) => (auth.isManager() || f.employeeId === person.id) && (!job || f.jobId === job))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 200);
  el.append(listNote(ctx));
  if (!rows.length) el.append(ui.empty({ icon: 'check', title: 'No hazard assessments yet', text: 'Each worker fills one in before starting work on a job each day.' }));
  for (const [day, list] of groupBy(rows, (f) => f.date || '')) {
    el.append(ui.listGroup({ header: dayLabel(ui, day), className: 'fd-list' }, list.map((f) => ui.listRow({
      icon: ICON_HARDHAT, tone: f.stopWork ? 'red' : isSigned(f) ? (f.review ? 'green' : 'blue') : 'amber',
      title: store.get('employees', f.employeeId)?.name || '—',
      subtitle: [jobLabel(store.get('jobs', f.jobId)) || 'No job', `${(f.hazards || []).filter((x) => x.present).length} hazards`].join(' · '),
      badge: f.stopWork ? ui.badge('stop work', 'danger') : isSigned(f) ? ui.badge(f.review ? 'reviewed' : 'signed', f.review ? 'success' : 'info') : ui.badge('draft', 'warning'),
      href: `#/safety/flha/${f.id}`, dataset: { flha: f.id },
    }))));
  }
  if (!ctx.readOnly) el.append(ui.actionBar({ label: 'New FLHA', icon: 'plus', href: '#/safety/flha/new', dataset: { primary: 'new-flha' } }));
}
