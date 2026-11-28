// Time clock (S21): clock in and out against a job, travel between jobs, breaks, who's on the
// clock, weekly timesheets with overtime by province, one-tap approval and payroll exports.
// With the worker's consent, one location fix is taken at each clock change (only while clocked
// in) to suggest the job, flag off-site clock-ins and notice travel (lib/shift-tracker.js).
//
// The screen works like a trip in Uber (docs/ux/flow-guide.md): one live status card on top (off
// the clock, on the clock, travelling with km so far, on break) with the one big action at the
// bottom (Clock in, Clock out, Arrived, End break), then "Your day" as a timeline, then the rest as
// rows. Routes, each a pushed screen with a back button to the clock:
//   #/time            the clock, Your day, who's on the clock and flags to review (managers)
//   #/time/week       timesheets: week segments, a person's week, or the crew's week with approval
//                     and payroll export (?week=YYYY-MM-DD&who=<employee id>)
//   #/time/location   My location: Automatic day (the opt-in) and the worker's own location records
//   #/time/settings   owner: location policy, payroll rules and supplier stops
//   #/time/map        the opt-in live crew map
// Automatic day (lib/auto-day.js): the worker's opt-in (lib/auto-day-ui.js), "Your day"
// (lib/day-timeline.js), km on travel entries, and the office's supplier stops in Settings.
//
// Release 1 (docs/releases/r1-get-paid.md 2.6, 2.8, 8.2): the open shift shows its cost code (the
// job's phase) and truck, set at clock-in without asking, with a "Change" row; managers recode a
// week's entries in approval; entries in an exported payroll run (or a closed period) are read-only
// and changed by a correction entry; exporting payroll offers "Lock these timesheets" (on by
// default), includes late hours and corrections from earlier periods, and lists what the run leaves
// out. The lock is a server call; made offline it waits on Books → Payroll.
import { addDays } from './schedule.js';
import { openEntry, reviewFlag, approveEntries, costCodeFor } from '../lib/clock.js';
import { qboBadge } from '../lib/qbo-ui.js';
import { weekSheet, weekOf, otRule, ruleText, fmtH, entryMinutes, kindOf, PAYROLL_FORMATS, payrollCsv, fillWagepointTemplate, isCorrection, entryDay } from '../lib/timesheet.js';
import { locksFrom, isLocked, zoneFor, isLateHours } from '../lib/closing.js';
import { activeCostCodes, costCodeLabel } from '../lib/cost-codes.js';
import { PENDING_RUNS_META } from './books.js';
import { locationSettings, locationState } from '../lib/location-policy.js';
import { fmtDistance } from '../lib/geo.js';
import { myLocation, settingsForm, crewMap } from '../lib/location-ui.js';
import { parseCSV, toCSV } from '../lib/csv.js';
import * as tracker from '../lib/shift-tracker.js';
import { renderDayTimeline, fmtKm, fmtDuration, pickJobSheet } from '../lib/day-timeline.js';
import { autoDayCard, supplierStopsCard } from '../lib/auto-day-ui.js';
import { loadPrefs, autoReady, windowText, supplierSites } from '../lib/auto-day-device.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';

const pad = (n) => String(n).padStart(2, '0');
function clockText(min) {
  const s = Math.max(0, Math.floor(min * 60));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
/** Minutes so far, net of breaks, a running break included. */
const liveMin = (e) => {
  if (!e?.clockIn) return 0;
  const run = e.breakStart ? (Date.now() - Date.parse(e.breakStart)) / 60000 : 0;
  return Math.max(0, (Date.now() - Date.parse(e.clockIn)) / 60000 - (Number(e.breakMins) || 0) - run);
};
const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Payroll settings with defaults: overtime rule key, week start, export format. */
export function payrollPrefs(settings) {
  const p = settings?.payroll || {};
  return { otRule: p.otRule || settings?.company?.province || 'ON', weekStartsOn: Number.isInteger(p.weekStartsOn) ? p.weekStartsOn : 1, format: p.format || 'wagepoint' };
}

/** Location words for an entry: "at the site", "4.2 km from the job site", "no location". */
function locBadge(ui, e) {
  if (e.flag && !e.flag.reviewedAt) return ui.badge(e.flag.text || 'off site', 'danger');
  if (e.flag?.reviewedAt) return ui.badge(`${e.flag.text} · reviewed`, 'neutral');
  if (e.siteCheck?.inside) return ui.badge('at the site', 'success');
  if (e.siteCheck && Number.isFinite(e.siteCheck.distanceM)) return ui.badge(`${fmtDistance(e.siteCheck.distanceM)} away`, 'warning');
  if (e.locStatus && !['captured', 'pending'].includes(e.locStatus)) return ui.h('span', { class: 'muted loc-small' }, e.locStatus === 'declined' || e.locStatus === 'off' ? 'no location' : `no fix (${e.locStatus})`);
  return null;
}

const kindBadge = (ui, e) => (kindOf(e) === 'travel' ? ui.badge(e.supplierId ? 'supplier stop' : 'travel', 'info') : ui.badge('work', 'neutral'));
/** Made by the worker's phone (Automatic day), and whether they changed it since. */
const autoBadge = (ui, e) => (e.source === 'auto' ? ui.badge(e.autoEdited ? 'auto · edited' : 'auto', 'neutral') : null);

/** Dashboard tile: hours this week by person, work and travel. Managers see everyone, others themselves. */
export function weekHoursTile(ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  if (!auth.can('time')) return null;
  const prefs = payrollPrefs(store.settings());
  const ws = weekOf(ui.today(), prefs.weekStartsOn);
  const entries = store.list('timeEntries', (t) => t.clockIn && ui.localDay(t.clockIn) >= ws && ui.localDay(t.clockIn) <= addDays(ws, 6));
  const ids = auth.isManager() ? [...new Set(entries.map((e) => e.employeeId))] : [auth.current().id].filter(Boolean);
  const rows = ids.map((id) => ({ p: store.get('employees', id), s: weekSheet(entries, { employeeId: id, weekStart: ws, province: prefs.otRule }) }))
    .filter((r) => r.s.totals.total > 0).sort((a, b) => b.s.totals.total - a.s.totals.total);
  const max = Math.max(1, ...rows.map((r) => r.s.totals.total));
  return h('a', { class: 'card time-tile', href: '#/time/week', 'aria-label': 'Hours this week by person, work and travel' },
    h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'Hours this week by person'), h('span', { class: 'time-legend' }, h('i', { class: 'tw' }), 'work ', h('i', { class: 'tt' }), 'travel')),
    rows.length ? h('div', { class: 'time-bars' }, rows.map(({ p, s }) => h('div', { class: 'time-bar-row' },
      h('span', { class: 'time-bar-name' }, p?.name?.split(' ')[0] || 'Someone'),
      h('span', { class: 'time-bar', role: 'img', 'aria-label': `${p?.name}: ${fmtH(s.totals.work)} h work, ${fmtH(s.totals.travel)} h travel` },
        h('i', { class: 'tw', style: { width: `${(100 * s.totals.work) / max}%` } }), h('i', { class: 'tt', style: { width: `${(100 * s.totals.travel) / max}%` } })),
      h('span', { class: 'num time-bar-val' }, `${fmtH(s.totals.work)} / ${fmtH(s.totals.travel)}`, s.totals.ot + s.totals.dt ? h('span', { class: 'time-ot' }, ` OT ${fmtH(s.totals.ot + s.totals.dt)}`) : null))))
      : h('p', { class: 'muted', style: { margin: 0 } }, 'No hours yet this week.'));
}

export default {
  id: 'time',
  title: 'Time clock',
  icon: 'clock',
  group: 'people',
  perm: 'time',
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    let me = auth.current();
    const mgr = auth.isManager();
    const canApprove = auth.can('time-approve');
    const view = ['week', 'location', 'settings', 'map'].includes(ctx.params[0]) ? ctx.params[0] : 'clock';
    const prefs = () => payrollPrefs(store.settings());
    let week = ctx.query.week && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.week) ? weekOf(ctx.query.week, prefs().weekStartsOn) : weekOf(ui.today(), prefs().weekStartsOn);
    let who = ctx.query.who || (mgr ? 'all' : me.id);
    if (!mgr) who = me.id;
    const host = h('div');
    const timers = [];
    let dayDate = ui.today();
    const flow = { store, ui, auth, app: ctx.app };
    // "Working on" (lib/job-focus.js): the clock-in job defaults to it; pickers list most-used jobs first.
    const focus = () => jobFocus(store, auth);
    const activeJobs = () => rankJobs(store.list('jobs', (j) => ['scheduled', 'in-progress', 'on-hold'].includes(j.status) || j.id === focus()).sort((a, b) => String(a.number).localeCompare(String(b.number))), { focus: focus() });
    const jobName = (id) => { const j = store.get('jobs', id); return j ? `${j.number} · ${j.title}` : null; };
    // Release 1: locks, cost codes and trucks.
    const zone = zoneFor(store.settings()?.company?.province);
    const locksNow = () => locksFrom(store.settings(), store.list('payrollRuns'));
    const lockedEntry = (e) => isLocked(locksNow(), 'timeEntries', e, { zone });
    // Only an exported payroll run locks approval; late hours in a closed month stay approvable (2.6).
    const payrollLocked = (e) => locksNow().payrollEntryIds.has(e.id);
    const codes = () => activeCostCodes(store.list('costCodes'));
    const codeName = (id) => { const c = id ? store.get('costCodes', id) : null; return c ? costCodeLabel(c) : null; };
    const trucks = () => store.list('equipment', (q) => q.active !== false && q.kind === 'truck');
    const truckName = (id) => { const q = id ? store.get('equipment', id) : null; return q ? [q.unitNo, q.name].filter(Boolean).join(' ') : null; };
    const codeOptions = (blank = 'No cost code') => [{ value: '', label: blank }, ...codes().map((c) => ({ value: c.id, label: costCodeLabel(c) }))];

    /** Clock in. With "ask for a code" on and no phase set on the job, ask once; otherwise nothing is asked. */
    function clockInWith(opts) {
      const ask = store.settings().costCodes?.requireOnTime && opts.jobId && !costCodeFor(store, opts.jobId) && codes().length;
      const go = (o) => tracker.clockInFlow(flow, o).then((e) => { clockJob = null; noteText = null; return e; });
      if (!ask) return go(opts);
      ui.formSheet({
        title: 'Which phase are you working on?', submitLabel: 'Clock in',
        fields: [{ label: 'Cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: '', options: codeOptions('Not sure (the office codes it)'), span: true }],
        onSubmit: (v) => { go({ ...opts, costCodeId: v.costCodeId || null }); },
      });
      return null;
    }
    /** The cost code and truck on the open shift, as a row that opens "Change" (nothing is asked at clock-in). */
    function codingRow(open) {
      if (!open || !(codes().length || trucks().length)) return null;
      const change = () => ui.formSheet({
        title: 'Cost code and truck',
        fields: [
          { label: 'Cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: open.costCodeId || '', options: codeOptions() },
          { label: 'Truck', name: 'equipmentId', type: 'select', value: open.equipmentId || '', options: [{ value: '', label: 'No truck' }, ...trucks().map((q) => ({ value: q.id, label: truckName(q.id) }))] },
        ],
        onSubmit: (v) => { store.update('timeEntries', open.id, { costCodeId: v.costCodeId || null, equipmentId: v.equipmentId || null }, { silent: true }); ui.toast('Changed', 'success'); },
      });
      return ui.listRow({ icon: 'sliders', tone: 'gray', title: 'Code and truck', subtitle: `Code: ${codeName(open.costCodeId) || 'none'} · Truck: ${truckName(open.equipmentId) || 'none'}`, value: 'Change', onClick: change, dataset: { clockCoding: '1' } });
    }

    /** A locked entry is changed by a correction: minutes added or taken away on its work day. */
    function correctionSheet(entry) {
      const day = entryDay(entry) || ui.today();
      ui.formSheet({
        title: 'Add a correction', submitLabel: 'Add correction',
        fields: [
          { label: 'Minutes to add (negative to take away)', name: 'adjustMinutes', type: 'number', step: '1', value: '', required: true },
          { label: 'Day it belongs to', name: 'workDay', type: 'date', value: day, required: true },
          { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: entry ? entry.jobId || '' : focus(), options: ui.recordOptions(store.list('jobs'), (j) => `${j.number} · ${j.title}`, 'No job') },
          { label: 'Cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: entry?.costCodeId || '', options: codeOptions() },
          { label: 'Why', name: 'note', value: '', required: true, span: true },
        ],
        extra: h('p', { class: 'muted loc-small' }, 'These hours were exported to payroll or are in a closed period, so they are not edited. The correction goes in the next payroll export as a prior-period adjustment.'),
        onSubmit(v) {
          const mins = Math.round(Number(v.adjustMinutes));
          if (!mins) { ui.toast('Enter the minutes to add or take away.', 'error'); return false; }
          store.add('timeEntries', {
            kind: 'correction', correctsId: entry?.id || null, workDay: v.workDay, adjustMinutes: mins, employeeId: entry?.employeeId || who,
            jobId: v.jobId || null, costCodeId: v.costCodeId || null, note: v.note, approved: true, approvedAt: new Date().toISOString(), approvedBy: me.id || null, source: 'manual',
          });
          ui.toast('Correction added', 'success');
        },
      });
    }

    /** Recode in approval: pick entries of the week and give them a cost code. */
    function recodeSheet(entries) {
      const open = entries.filter((e) => !lockedEntry(e) && !isCorrection(e));
      if (!open.length) { ui.toast('Nothing to recode: these entries are locked.', 'info'); return; }
      const boxes = open.map((e) => h('label', { class: 'field check' }, h('input', { type: 'checkbox', checked: true, value: e.id }),
        h('span', null, `${ui.fmtDate(e.clockIn, { weekday: 'short', month: 'short', day: 'numeric' })} ${jobName(e.jobId) || 'No job'} · ${fmtH(entryMinutes(e))} h · ${codeName(e.costCodeId) || 'no code'}`)));
      ui.formSheet({
        title: 'Change cost code', submitLabel: 'Change',
        fields: [{ label: 'New cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: '', options: codeOptions(), span: true }],
        extra: h('div', { class: 'stack' }, boxes),
        onSubmit(v, form) {
          const ids = [...form.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value);
          for (const id of ids) store.update('timeEntries', id, { costCodeId: v.costCodeId || null }, { silent: true });
          store.log('update', `Recoded ${ids.length} time entr${ids.length === 1 ? 'y' : 'ies'}`, 'timeEntries');
          ui.toast(`${ids.length} entr${ids.length === 1 ? 'y' : 'ies'} recoded`, 'success');
        },
      });
    }

    // ---------- the clock ----------
    let clockJob = null; // the job picked for the next clock-in ('' = no job), null = suggest one
    let noteText = null; // the note for the next clock-in (a running part's note is saved on it at once)
    const supplierName = (id) => supplierSites(store).find((s) => s.id === id)?.name || store.get('vendors', id)?.name || 'a supplier';
    const jobShort = (id) => store.get('jobs', id)?.number || null;

    /** The job to offer for clock-in: picked here, else Working on, else a job the person is crew on. */
    function clockInJob() {
      if (clockJob !== null) return { id: clockJob, why: clockJob ? 'You picked this job' : 'No job: the office codes it later' };
      if (focus()) return { id: focus(), why: 'You are working on this job' };
      const crew = activeJobs().find((j) => (j.crewIds || []).includes(me.id));
      return crew ? { id: crew.id, why: 'You are on the crew' } : { id: '', why: '' };
    }

    function startTravel() {
      pickJobSheet(ctx, { title: 'Where are you going?', subtitle: 'Travel time is recorded against the job you are going to.', jobs: activeJobs(), current: focus() || null,
        noneLabel: 'Supply house / not sure yet', noneSub: 'Pick the job when you arrive' })
        .then((id) => { if (id != null) tracker.startTravelFlow(flow, { toJobId: id || null }); });
    }

    /** Arrived: straight to work at the job you were going to, unless the phone puts you somewhere else. */
    async function arrive(open) {
      const { suggestion } = await tracker.suggestArrival(flow);
      const here = suggestion?.inside && suggestion.jobId ? suggestion.jobId : null;
      if (open.jobId && (!here || here === open.jobId)) { await tracker.arriveFlow(flow, { jobId: open.jobId }); return; }
      const id = await pickJobSheet(ctx, { title: 'Where did you arrive?', jobs: activeJobs(), current: here || open.jobId || focus() || null,
        suggested: here ? { jobId: here, text: `You're at ${jobName(here)}` } : null, noneLabel: 'No job (shop / admin)' });
      if (id != null) tracker.arriveFlow(flow, { jobId: id || null });
    }

    async function clockOut() {
      if (!(await ui.confirmDialog('Your shift ends now. Fix any part of it later in Your day.', { title: 'Clock out?', okLabel: 'Clock out', danger: false }))) return;
      const e = await tracker.clockOutFlow(flow, {});
      if (e) ui.toast(`Clocked out · ${fmtH(entryMinutes(e))} h`, 'success');
    }

    function toggleBreak(open) {
      const cur = store.get('timeEntries', open.id);
      if (cur.breakStart) {
        const mins = Math.round((Date.now() - Date.parse(cur.breakStart)) / 60000);
        store.update('timeEntries', cur.id, { breakMins: (Number(cur.breakMins) || 0) + mins, breakStart: null }, { silent: true });
        ui.toast(`Break ended · ${mins} min`);
      } else {
        store.update('timeEntries', cur.id, { breakStart: new Date().toISOString() }, { silent: true });
        ui.toast('On break');
      }
    }

    /** The note: saved on the running part at once, or kept for the next clock-in. */
    async function editNote(open) {
      const v = await ui.promptDialog(open ? 'Saved on the part you are on now.' : 'Saved on the shift when you clock in.', { title: 'Note', value: open ? open.note || '' : noteText ?? '', okLabel: 'Save' });
      if (v == null) return;
      if (open) { store.update('timeEntries', open.id, { note: v.trim() }, { silent: true }); noteText = null; ui.toast('Note saved', 'success'); }
      else { noteText = v.trim(); draw(); }
    }

    /** Signed-in owner/manager with no employee record yet: create one and link the membership to it. */
    async function setupTimecard() {
      const acct = auth.account;
      if (!acct?.membershipId) { ui.toast('Your account is not ready to set up a timecard yet.', 'error'); return; }
      const ROLE_SET = ['owner', 'admin', 'office', 'foreman', 'electrician', 'apprentice'];
      try {
        const emp = store.add('employees', { name: acct.name || 'Me', role: ROLE_SET.includes(acct.role) ? acct.role : 'owner', active: true });
        await ctx.app.api.patch('/api/v1/members/' + acct.membershipId, { employeeId: emp.id });
        await ctx.app.sync?.syncNow?.().catch(() => {});
        // Refresh the account so auth.account.employeeId (and me.id) reflect the new link without a reload.
        const freshMe = await ctx.app.api.get('/api/v1/me');
        store.setMeta('me', freshMe);
        if (ctx.app.session) ctx.app.session.me = freshMe;
        auth.setAccount(freshMe);
        me = auth.current();
        ui.toast('Your timecard is ready', 'success');
        draw();
      } catch (e) {
        ui.toast(e?.message || "Couldn't set up your timecard. Try again when you're online.", 'error', 5000);
      }
    }

    /** No employee record on this account: say why there is no clock, and the one way to get one. */
    function setupParts() {
      // Signed in to a company, a manager, not yet linked to an employee record: offer to set one up.
      if (auth.synced && mgr && !auth.account?.employeeId) {
        let busy = false;
        return {
          card: ui.statusCard({ tone: 'neutral', icon: 'clock', eyebrow: 'Time clock', title: "You're not set up to track time yet",
            meta: 'Set up your timecard to clock in and out and log hours to jobs.',
            secondary: ui.button('Add or manage members', { variant: 'ghost', icon: 'users', onClick: () => ctx.nav('#/employees') }) }),
          action: { label: 'Set up my timecard', icon: 'clock', onClick: async () => { if (busy) return; busy = true; await setupTimecard(); busy = false; } },
        };
      }
      // Demo (or non-manager) fallback: the old guidance, with a shortcut to people for managers.
      return {
        card: ui.statusCard({ tone: 'neutral', icon: 'clock', eyebrow: 'Time clock', title: mgr ? 'No clock for this account' : 'Who is using this device?',
          meta: mgr ? 'Your account is not linked to an employee record, so it has no clock.' : 'Pick who is using this device (avatar at the bottom of the rail) to clock in.',
          secondary: mgr ? ui.button('Manage people', { variant: 'ghost', icon: 'users', onClick: () => ctx.nav('#/employees') }) : null }),
        action: null,
      };
    }

    /** Minutes paid today so far: today's closed parts plus the running one, net of breaks. */
    function paidToday(open) {
      const day = ui.today();
      const done = store.list('timeEntries', (t) => t.employeeId === me.id && t.clockIn && t.clockOut && !isCorrection(t) && ui.localDay(t.clockIn) === day);
      return done.reduce((n, t) => n + entryMinutes(t), 0) + (open ? liveMin(open) : 0);
    }

    /** The live status card, the shift's rows under it, and the one big action. */
    function clockParts() {
      if (!me.id) return { ...setupParts(), rows: null };
      const open = openEntry(store, me.id);
      const travel = open && kindOf(open) === 'travel';
      const ls = locationSettings(store.settings());
      const state = locationState(store.list('locationConsents'), me.id, store.settings());
      const ap = loadPrefs(me.id);
      const autoIsOn = ls.enabled && state === 'granted' && autoReady(ap, store.settings());
      const before = paidToday(null);

      // The big readout: paid time today, ticking every second while on the clock.
      const readout = open || before ? h('div', { class: 'clk-readout' },
        h('span', { class: 'clk-readout-time num', 'aria-live': 'off' }, clockText(paidToday(open))),
        h('span', { class: 'clk-readout-label' }, open?.breakStart ? 'paid today · on break' : 'paid today')) : null;
      if (open && readout) {
        const out = readout.firstChild;
        timers.push(setInterval(() => { out.textContent = clockText(before + liveMin(store.get('timeEntries', open.id) || open)); }, 1000));
      }
      const chips = h('div', { class: 'clk-chips' },
        open && ls.enabled ? (locBadge(ui, open) || h('span', { class: 'clk-chip' }, ui.icon('map-pin', 14), open.clockInLoc ? `Location recorded at ${ui.fmtTime(open.clockInLoc.at || open.clockIn)}` : state === 'granted' ? 'Getting your location…' : 'No location')) : null,
        open && autoIsOn ? h('span', { class: 'clk-chip' }, ui.icon('zap', 14), 'Automatic day is on') : null,
        open?.source === 'auto' ? ui.badge(open.autoEdited ? 'auto · edited' : 'auto', 'info') : null);
      const body = [readout, chips.childNodes.length ? chips : null];
      const btn = (label, icon, onClick) => ui.button(label, { icon, onClick });
      let card, action;
      if (!open) {
        const pick = clockInJob();
        const job = pick.id ? store.get('jobs', pick.id) : null;
        card = ui.statusCard({ tone: 'neutral', icon: autoIsOn ? 'zap' : 'clock', eyebrow: 'Off the clock', label: 'Your time clock',
          title: autoIsOn ? 'Automatic day is on' : job ? `Ready for ${jobName(job.id)}` : `Hi ${me.name.split(' ')[0]}, ready to start?`,
          meta: autoIsOn ? `Leaving home (${windowText(ap)}) clocks you in. Or clock in now.` : job ? [pick.why, job.address].filter(Boolean).join(' · ') : 'Pick a job below, or clock in and pick it when you arrive.',
          children: body, secondary: btn('Start with travel', 'truck', () => clockInWith({ jobId: pick.id || null, kind: 'travel', note: noteText || '' })), dataset: { state: 'off' } });
        action = { label: job ? `Clock in at ${job.number || 'the job'}` : 'Clock in', icon: 'play', dataset: { primary: 'clock-in' }, onClick: () => clockInWith({ jobId: pick.id || null, note: noteText || '' }) };
      } else if (open.breakStart) {
        card = ui.statusCard({ tone: 'live', icon: 'coffee', eyebrow: 'On break', since: open.breakStart, label: 'Your time clock',
          title: open.jobId ? `Break at ${jobName(open.jobId)}` : 'On break', meta: `On the clock since ${ui.fmtTime(open.clockIn)}${open.breakMins ? ` · ${open.breakMins} min of break before this` : ''}`,
          children: body, secondary: btn('Clock out', 'log-out', clockOut), dataset: { state: kindOf(open), break: '1' } });
        action = { label: 'End break', icon: 'play', dataset: { primary: 'end-break' }, onClick: () => toggleBreak(open) };
      } else if (travel) {
        const from = open.supplierId ? null : open.travelFromJobId ? `From ${jobShort(open.travelFromJobId) || 'a job'}` : null;
        const km = Number.isFinite(open.distanceM) ? `${fmtKm(open.distanceM)} so far` : null;
        card = ui.statusCard({ tone: 'live', icon: open.supplierId ? 'box' : 'truck', eyebrow: open.supplierId ? 'Supplier stop' : 'Travelling', since: open.clockIn, label: 'Your time clock',
          title: open.supplierId ? `At ${supplierName(open.supplierId)}` : open.jobId ? `On the way to ${jobName(open.jobId)}` : open.autoPending ? 'Driving to your next job' : 'Travelling · destination not set',
          meta: [open.supplierId ? (open.jobId ? `Billed to ${jobShort(open.jobId)}` : 'Billed to the next job you reach') : from, `Since ${ui.fmtTime(open.clockIn)}`, km, open.breakMins ? `${open.breakMins} min break` : null].filter(Boolean).join(' · '),
          children: body, secondary: btn('Clock out', 'log-out', clockOut), dataset: { state: 'travel' } });
        action = { label: open.jobId ? `Arrived at ${jobShort(open.jobId) || 'the job'}` : 'Arrived', icon: 'map-pin', dataset: { primary: 'arrive' }, onClick: () => arrive(open) };
      } else {
        card = ui.statusCard({ tone: 'live', icon: 'zap', eyebrow: 'On the clock', since: open.clockIn, label: 'Your time clock',
          title: open.jobId ? `Working at ${jobName(open.jobId)}` : 'Working · no job picked',
          meta: [store.get('jobs', open.jobId)?.address, `Since ${ui.fmtTime(open.clockIn)}`, open.breakMins ? `${open.breakMins} min break` : null].filter(Boolean).join(' · '),
          children: body, action: btn('Start break', 'coffee', () => toggleBreak(open)), secondary: btn('Travel', 'truck', startTravel), dataset: { state: 'work' } });
        action = { label: 'Clock out', icon: 'log-out', variant: 'dark', dataset: { primary: 'clock-out' }, onClick: clockOut };
      }
      card.classList.add('clk-clock');

      // The shift's details, one row each.
      const note = open ? open.note || '' : noteText || '';
      const pick = open ? null : clockInJob();
      const locText = !ls.enabled ? null : autoIsOn ? 'Off the clock, only your home circle is watched, on your work days.'
        : state === 'granted' ? 'Location is recorded only while you are clocked in.' : state === 'ask' ? 'You will be asked about location when you clock in.' : 'Location is off for you.';
      const rows = ui.listGroup({ className: 'clk-shift', footer: open ? null : locText },
        open ? null : ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Clock in to', value: pick.id ? jobShort(pick.id) : 'No job', subtitle: pick.id ? store.get('jobs', pick.id)?.title : 'Shop, admin, or pick later',
          onClick: async () => { const id = await pickJobSheet(ctx, { title: 'Clock in to', jobs: activeJobs(), current: pick.id, noneLabel: 'No job (shop / admin)', noneSub: 'The office codes it later' }); if (id != null) { clockJob = id; draw(); } },
          dataset: { clockJob: pick.id || 'none' } }),
        open ? codingRow(open) : null,
        ui.listRow({ icon: 'edit', tone: 'gray', title: 'Note', value: note || 'Add', subtitle: null, onClick: () => editNote(open), dataset: { clockNote: '1' } }));
      return { card, rows, action };
    }

    function reviewButton(e) {
      return mgr && e.flag && !e.flag.reviewedAt ? ui.button('Reviewed', { size: 'sm', icon: 'check', onClick: async (ev) => {
        ev?.stopPropagation?.();
        const note = await ui.promptDialog(`${store.get('employees', e.employeeId)?.name || 'Someone'} ${e.kind === 'travel' ? 'started travel' : 'clocked in'} ${e.flag.text}. Note (optional):`, { title: 'Review off-site clock-in', okLabel: 'Mark reviewed' });
        if (note == null) return;
        reviewFlag(store, e.id, { by: me.id, note });
        ui.toast('Marked reviewed', 'success');
      } }) : null;
    }

    const avatar = (p) => h('span', { class: 'avatar', style: { background: p?.color || '#5f5a51' } }, ui.initials(p?.name));

    function whoIsOn() {
      const open = store.list('timeEntries', (t) => t.clockIn && !t.clockOut).sort((a, b) => a.clockIn.localeCompare(b.clockIn));
      return ui.listGroup({ header: `Who's on the clock (${open.length})`, className: 'prominent clk-who-on', footer: open.length ? null : 'Nobody is clocked in.' },
        open.map((t) => {
          const p = store.get('employees', t.employeeId);
          const timer = h('span', { class: 'num' }, clockText(liveMin(t)));
          timers.push(setInterval(() => { timer.textContent = clockText(liveMin(store.get('timeEntries', t.id) || t)); }, 1000));
          const tags = [t.breakStart ? ui.badge('on break', 'warning') : null, autoBadge(ui, t), locBadge(ui, t)].filter(Boolean);
          return ui.listRow({ leading: avatar(p), title: p?.name || 'Unknown', multiline: true, dataset: { entry: t.id },
            subtitle: h('span', { class: 'clk-sub' }, h('span', null, `${t.supplierId ? `At ${supplierName(t.supplierId)}` : kindOf(t) === 'travel' ? (t.jobId ? `Travelling to ${jobName(t.jobId)}` : t.autoPending ? 'Driving to the next job' : 'Travelling') : jobName(t.jobId) || 'No job'} · in at ${ui.fmtTime(t.clockIn)}`),
              tags.length ? h('span', { class: 'clk-tags' }, tags) : null),
            value: timer, accessory: reviewButton(t) });
        }));
    }

    function needsReview() {
      if (!mgr) return null;
      const since = addDays(ui.today(), -14);
      const flagged = store.list('timeEntries', (t) => t.flag && !t.flag.reviewedAt && t.clockOut && ui.localDay(t.clockIn) >= since).sort((a, b) => b.clockIn.localeCompare(a.clockIn));
      if (!flagged.length) return null;
      return ui.listGroup({ header: `Off-site clock-ins to review (${flagged.length})`, className: 'prominent clk-review', footer: 'Check the note with the person, then mark it reviewed. The entry stays as it is.' },
        flagged.map((t) => ui.listRow({ icon: 'alert', tone: 'red', multiline: true, dataset: { entry: t.id },
          title: `${store.get('employees', t.employeeId)?.name || 'Someone'} · ${ui.fmtDate(t.clockIn, { weekday: 'short', month: 'short', day: 'numeric' })} ${ui.fmtTime(t.clockIn)}`,
          subtitle: `${jobName(t.jobId) || 'No job'} · ${t.flag.text}${t.siteCheck?.accuracyM != null ? ` (±${t.siteCheck.accuracyM} m)` : ''}`,
          accessory: reviewButton(t) })));
    }

    /** Where everything else lives: timesheets, Automatic day, the crew map, settings. */
    function moreRows() {
      const ls = locationSettings(store.settings());
      const ws = weekOf(ui.today(), prefs().weekStartsOn);
      const mineWeek = me.id ? weekSheet(store.list('timeEntries', (t) => t.employeeId === me.id), { employeeId: me.id, weekStart: ws, province: prefs().otRule }) : null;
      const pending = canApprove ? store.count('timeEntries', (t) => t.clockOut && !t.approved && !isCorrection(t) && ui.localDay(t.clockIn) >= addDays(ws, -7)) : 0;
      const ap = me.id ? loadPrefs(me.id) : null;
      const autoOn = me.id && ls.enabled && locationState(store.list('locationConsents'), me.id, store.settings()) === 'granted' && autoReady(ap, store.settings());
      return ui.listGroup({ header: 'More', className: 'clk-more' },
        ui.listRow({ icon: 'calendar', tone: 'blue', title: mgr ? 'Timesheets' : 'Your timesheet', href: '#/time/week', dataset: { timeLink: 'week' },
          subtitle: [mgr ? 'Approvals and payroll' : null, mineWeek ? `this week ${fmtH(mineWeek.totals.total)} h${mineWeek.totals.distanceM ? ` · ${fmtKm(mineWeek.totals.distanceM)}` : ''}` : null].filter(Boolean).join(' · ').replace(/^t/, 'T') || null,
          badge: pending ? ui.badge(`${pending} to approve`, 'warning') : null }),
        ls.enabled ? ui.listRow({ icon: 'zap', tone: 'amber', title: 'My location', href: '#/time/location', dataset: { timeLink: 'location' },
          subtitle: autoOn ? `Automatic day on · ${windowText(ap)}` : ls.autoDay !== false ? 'Turn on Automatic day: no more tapping in and out' : 'Your answer and location records' }) : null,
        mgr && ls.enabled && ls.liveCrewMap ? ui.listRow({ icon: 'map-pin', tone: 'teal', title: 'Crew map', subtitle: 'Where the crew on the clock is now', href: '#/time/map', dataset: { timeLink: 'map' } }) : null,
        auth.can('settings') ? ui.listRow({ icon: 'settings', tone: 'gray', title: 'Time clock settings', subtitle: 'Location, payroll rules, supplier stops', href: '#/time/settings', dataset: { timeLink: 'settings' } }) : null);
    }

    // ---------- entries ----------
    function editEntry(entry) {
      // Exported to payroll or in a closed period: changed by a correction, never edited.
      if (entry && (lockedEntry(entry) || isCorrection(entry))) {
        if (isCorrection(entry)) { ui.toast(lockedEntry(entry) ? 'This correction is locked.' : 'Corrections are not edited: add another one.', 'info'); return; }
        if (canApprove) correctionSheet(entry); else ui.toast('These hours are locked. Ask the office to add a correction.', 'info');
        return;
      }
      const people = store.list('employees', (e) => e.active !== false || e.id === entry?.employeeId);
      const jobs = store.list('jobs');
      const whoDefault = entry?.employeeId || (who !== 'all' ? who : people[0]?.id);
      ui.formSheet({
        title: entry ? 'Edit time entry' : 'Add time entry',
        fields: [
          { label: 'Employee', name: 'employeeId', type: 'select', value: whoDefault, options: people.map((p) => ({ value: p.id, label: p.name })) },
          { label: 'Type', name: 'kind', type: 'select', value: kindOf(entry), options: [{ value: 'work', label: 'Work' }, { value: 'travel', label: 'Travel (to the job below)' }] },
          { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: entry ? entry.jobId || '' : focus(), options: ui.recordOptions(jobs, (j) => `${j.number} · ${j.title}`, 'No job') },
          { label: 'Clock in', name: 'clockIn', type: 'datetime-local', value: toLocalInput(entry?.clockIn) || `${week}T07:00`, required: true },
          { label: 'Clock out', name: 'clockOut', type: 'datetime-local', value: toLocalInput(entry?.clockOut) || (entry ? '' : `${week}T15:30`), hint: 'Leave blank if still on the clock' },
          { label: 'Break (minutes)', name: 'breakMins', type: 'number', min: '0', value: entry?.breakMins ?? 30 },
          codes().length ? { label: 'Cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: entry?.costCodeId || '', options: codeOptions('The job\'s phase') } : null,
          { label: 'Note', name: 'note', value: entry?.note || '', span: true },
        ].filter(Boolean),
        danger: entry ? { label: 'Delete', onClick: () => store.remove('timeEntries', entry.id) } : null,
        onSubmit(v) {
          const data = { ...v, jobId: v.jobId || null, breakMins: Number(v.breakMins) || 0, clockIn: new Date(v.clockIn).toISOString(), clockOut: v.clockOut ? new Date(v.clockOut).toISOString() : null };
          if ('costCodeId' in v) data.costCodeId = v.costCodeId || costCodeFor(store, data.jobId);
          if (data.clockOut && data.clockOut <= data.clockIn) { ui.toast('Clock out must be after clock in', 'error'); return false; }
          const other = openEntry(store, data.employeeId);
          if (!data.clockOut && other && other.id !== entry?.id) { ui.toast('That person already has an open shift', 'error'); return false; }
          if (entry) store.update('timeEntries', entry.id, data);
          else store.add('timeEntries', { ...data, approved: false, breakStart: null, source: 'manual' });
          ui.toast('Time saved', 'success');
        },
      });
    }

    /** Approve or unapprove one entry (the round check on its row). */
    function setApproved(t, on) {
      store.update('timeEntries', t.id, on ? { approved: true, approvedAt: new Date().toISOString(), approvedBy: me.id || null } : { approved: false, approvedAt: null, approvedBy: null },
        { summary: `${on ? 'approved' : 'unapproved'} time ${isCorrection(t) ? t.workDay : ui.localDay(t.clockIn)}` });
      ui.haptic('selection');
    }

    /**
     * One time entry as a row: what and where, when, hours, and its marks (auto, travel or supplier
     * stop, location, approval, QuickBooks). Approvers tick the round check on the left; managers tap
     * the row to edit it (or add a correction when it is locked).
     */
    function entryRow(t) {
      const corr = isCorrection(t);
      const locked = payrollLocked(t);
      const travel = kindOf(t) === 'travel';
      const canTick = canApprove && !locked && (t.clockOut || corr);
      const what = corr ? 'Correction' : t.supplierId ? `At ${supplierName(t.supplierId)}` : travel ? 'Drive' : 'Work';
      const job = store.get('jobs', t.jobId);
      const look = corr ? ['edit', 'gray'] : t.supplierId ? ['box', 'purple'] : travel ? ['truck', 'blue'] : ['wrench', 'green'];
      const lead = canTick
        ? h('button', { type: 'button', class: ['clk-tick', t.approved ? 'on' : null], role: 'checkbox', 'aria-checked': String(!!t.approved), 'aria-label': `Approve ${what} ${corr ? t.workDay : ui.fmtTime(t.clockIn)}`, onClick: (e) => { e.stopPropagation(); setApproved(t, !t.approved); } }, ui.icon('check', 16))
        : h('span', { class: ['ios-tile', `tone-${look[1]}`], 'aria-hidden': 'true' }, ui.icon(look[0], 16));
      const when = corr ? (t.note || 'Prior-period adjustment') : `${ui.fmtTime(t.clockIn)} – ${t.clockOut ? ui.fmtTime(t.clockOut) : 'open'}`;
      const code = t.costCodeId ? store.get('costCodes', t.costCodeId) : null;
      const sub = [when, !corr && t.breakMins ? `${t.breakMins} min break` : null, code ? `Code ${code.code}` : null, Number.isFinite(t.distanceM) ? fmtKm(t.distanceM) : null].filter(Boolean).join(' · ');
      const status = locked ? h('span', { class: 'time-locked', title: 'Exported to payroll: add a correction to change it' }, ui.icon('lock', 14), 'locked')
        : t.approved ? ui.badge('approved', 'success') : t.clockOut || corr ? null : ui.badge('open', 'info');
      const tags = [corr ? ui.badge('correction', 'info') : t.supplierId ? kindBadge(ui, t) : null, autoBadge(ui, t), corr ? null : locBadge(ui, t), status,
        // QuickBooks (contract 8.5): office roles only; qboBadge is null for foremen and crew.
        t.approved ? qboBadge(ctx, 'timeEntries', t.id, { record: t }) : null].filter(Boolean);
      const hours = corr ? `${t.adjustMinutes > 0 ? '+' : ''}${fmtH(t.adjustMinutes)}` : fmtH(entryMinutes(t));
      const main = [
        h('span', { class: 'clk-entry-top' }, h('span', { class: 'clk-entry-title' }, job ? `${what} · ${job.number}` : what), h('span', { class: ['clk-entry-hours', 'num', corr ? 'time-correction' : null] }, hours)),
        h('span', { class: 'clk-entry-sub' }, sub),
        job && !corr ? h('span', { class: 'clk-entry-job' }, job.title) : null,
        tags.length ? h('span', { class: 'clk-tags' }, tags) : null,
      ];
      return h('div', { class: ['clk-entry', mgr ? 'is-link' : null], role: 'listitem', dataset: { entry: t.id } },
        lead,
        mgr ? h('button', { type: 'button', class: 'clk-entry-main', onClick: () => editEntry(t) }, main) : h('div', { class: 'clk-entry-main' }, main),
        reviewButton(t));
    }

    /** The week's entries, one group per day, with the day's hours and reminders. */
    function entryGroups(s) {
      if (!s.entries.length) return ui.empty({ icon: 'clock', title: 'No time this week', text: 'Nothing recorded for this week yet.' });
      const byDay = new Map();
      for (const t of [...s.entries].sort((a, b) => String(entryDay(a) || '').localeCompare(String(entryDay(b) || '')) || String(a.clockIn || '').localeCompare(String(b.clockIn || '')))) {
        const d = entryDay(t);
        if (!byDay.has(d)) byDay.set(d, []);
        byDay.get(d).push(t);
      }
      const rule = s.rule;
      return h('div', { class: 'clk-entries' }, [...byDay].map(([d, list]) => {
        const day = s.days.find((x) => x.date === d);
        const notes = day ? [day.travel ? `${fmtH(day.travel)} h travel` : null, day.distanceM ? fmtKm(day.distanceM) : null, day.ot + day.dt ? `${fmtH(day.ot + day.dt)} h overtime` : null,
          day.breakShort ? `A ${rule.meal.mins} min meal break is owed after ${rule.meal.afterH} h.` : null].filter(Boolean).join(' · ') : '';
        return h('section', { class: ['ios-group', 'clk-day', d === ui.today() ? 'is-today' : null], 'aria-label': ui.fmtDate(d, { weekday: 'long', month: 'long', day: 'numeric' }) },
          h('div', { class: 'ios-group-header' }, h('h2', null, ui.fmtDate(d, { weekday: 'long', month: 'short', day: 'numeric' })), day ? h('span', { class: 'clk-day-total num' }, `${fmtH(day.total)} h`) : null),
          h('div', { class: 'ios-list', role: 'list' }, list.map(entryRow)),
          notes ? h('p', { class: ['ios-group-footer', day?.breakShort ? 'time-warn' : null] }, notes) : null);
      }));
    }

    // ---------- timesheets ----------
    const weekEntries = () => store.list('timeEntries', (t) => { const d = isCorrection(t) ? t.workDay : t.clockIn && ui.localDay(t.clockIn); return d && d >= addDays(week, -1) && d <= addDays(week, 7); });
    const sheetFor = (id, entries = weekEntries()) => weekSheet(entries, { employeeId: id, weekStart: week, province: prefs().otRule });

    function approveSheet(sheet, person) {
      const n = approveEntries(store, sheet.entries, { by: me.id });
      store.log('approve', `Approved week ${week} for ${person?.name || 'someone'} (${n} entr${n === 1 ? 'y' : 'ies'})`, 'timeEntries');
      return n;
    }

    const tile = (label, value, hint, tone) => h('div', { class: ['clk-stat', tone] }, h('span', { class: 'clk-stat-label' }, label), h('span', { class: 'clk-stat-value num' }, value), hint ? h('span', { class: 'clk-stat-hint' }, hint) : null);

    /** Work and travel per day, as a small bar chart (the week at a glance). */
    function weekBars(s) {
      const max = Math.max(60, ...s.days.map((d) => d.total));
      const label = s.days.map((d) => `${ui.fmtDate(d.date, { weekday: 'long' })} ${fmtH(d.total)} h${d.travel ? ` (${fmtH(d.travel)} travel)` : ''}${d.ot + d.dt ? `, ${fmtH(d.ot + d.dt)} overtime` : ''}`).join('; ');
      return h('div', { class: 'clk-bars time-week', role: 'img', 'aria-label': `Hours by day: ${label}` }, s.days.map((d) => h('div', { class: ['clk-bar-day', d.date === ui.today() ? 'today' : null, d.ot + d.dt ? 'over' : null] },
        h('span', { class: 'clk-bar-val num' }, d.total ? fmtH(d.total).replace(/\.00$/, '') : ''),
        h('span', { class: 'clk-bar' },
          d.travel ? h('i', { class: 'tt', style: { height: `${(100 * d.travel) / max}%` } }) : null,
          d.work ? h('i', { class: 'tw', style: { height: `${(100 * d.work) / max}%` } }) : null),
        h('span', { class: 'clk-bar-label' }, ui.fmtDate(d.date, { weekday: 'narrow' })),
        d.breakShort ? h('span', { class: 'clk-bar-flag time-warn', title: `${s.rule.meal.mins} min meal break owed after ${s.rule.meal.afterH} h` }, 'break?') : null)));
    }

    /** One job's hours by day, in a sheet (what the job-by-day table showed). */
    function jobDaysSheet(s, j) {
      const job = j.jobId ? store.get('jobs', j.jobId) : null;
      const days = s.days.filter((d) => j.days[d.date]);
      ui.openSheet({
        title: job ? `${job.number} · ${job.title}` : 'No job (shop / admin)', subtitle: `${fmtH(j.work)} h work · ${fmtH(j.travel)} h travel${j.distanceM ? ` · ${fmtKm(j.distanceM)}` : ''}`,
        body: h('div', { class: 'stack' },
          ui.listGroup({}, days.map((d) => { const c = j.days[d.date]; return ui.listRow({ title: ui.fmtDate(d.date, { weekday: 'long', month: 'short', day: 'numeric' }), value: `${fmtH(c.work)} h`, subtitle: c.travel ? `+${fmtH(c.travel)} h travel` : null }); })),
          job ? ui.listGroup({}, ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open the job', href: `#/jobs/${job.id}` })) : null),
      });
    }

    function personSheet(id) {
      const s = sheetFor(id);
      const person = store.get('employees', id);
      const rule = s.rule;
      const t = s.totals;
      const client = (j) => (j?.clientId ? store.get('clients', j.clientId)?.name : '');
      const statusText = s.approvedAll ? 'Approved' : s.counts.entries ? `${s.counts.pending} pending` : 'Nothing yet';
      const flags = [s.counts.open ? `${s.counts.open} open` : null, s.counts.flagged ? `${s.counts.flagged} to review` : null].filter(Boolean).join(' · ');
      const manage = canApprove ? ui.listGroup({ header: 'Fix the week', footer: s.counts.flagged && s.counts.pending ? `${s.counts.flagged} off-site clock-in${s.counts.flagged === 1 ? '' : 's'} not reviewed yet.` : 'Exported or closed hours change only by a correction.' },
        codes().length && s.entries.length ? ui.listRow({ icon: 'edit', tone: 'blue', title: 'Change cost code', onClick: () => recodeSheet(s.entries) }) : null,
        ui.listRow({ icon: 'plus', tone: 'gray', title: 'Add a correction', onClick: () => correctionSheet({ employeeId: id }) })) : null;
      return [
        h('div', { class: 'clk-stats time-stats', role: 'group', 'aria-label': 'Week totals' },
          tile('Work', fmtH(t.work), 'hours on jobs'),
          tile('Travel', fmtH(t.travel), t.distanceM ? `${fmtKm(t.distanceM)} driven` : 'between jobs', 'travel'),
          tile('Total', fmtH(t.total), `${fmtH(t.reg)} regular`),
          tile('Overtime', fmtH(t.ot + t.dt), t.dt ? `${fmtH(t.dt)} double time` : `${rule.rate}x`, t.ot + t.dt ? 'accent' : null)),
        ui.listGroup({ footer: `Overtime: ${ruleText(rule)}.${rule.note ? ` ${rule.note}` : ''}` },
          ui.listRow({ icon: 'check', tone: s.approvedAll ? 'green' : s.counts.entries ? 'amber' : 'gray', title: 'Status', subtitle: flags || null, value: statusText, dataset: { weekStatus: s.approvedAll ? 'approved' : 'open' } })),
        weekBars(s),
        s.jobs.length ? ui.listGroup({ header: 'By job', className: 'time-jobs' }, s.jobs.map((j) => {
          const job = j.jobId ? store.get('jobs', j.jobId) : null;
          return ui.listRow({ icon: 'briefcase', tone: job ? 'orange' : 'gray', title: job ? `${job.number} · ${job.title}` : 'No job (shop / admin)',
            subtitle: [client(job) || null, j.travel ? `+${fmtH(j.travel)} h travel` : null, j.distanceM ? fmtKm(j.distanceM) : null].filter(Boolean).join(' · ') || null,
            value: `${fmtH(j.work)} h`, onClick: () => jobDaysSheet(s, j) });
        })) : null,
        entryGroups(s),
        manage,
        canApprove && s.counts.pending ? ui.actionBar({ label: `Approve week for ${person?.name?.split(' ')[0] || 'them'}`, icon: 'check', dataset: { primary: 'approve-week' }, onClick: () => {
          const n = approveSheet(s, person);
          ui.toast(`Week approved (${n} entr${n === 1 ? 'y' : 'ies'})`, 'success');
        } }) : null,
      ];
    }

    /**
     * Export payroll (8.2): the file, then (ticked by default) the lock. Late hours and corrections
     * from earlier periods go in as prior-period rows; entries in the week that are open or not
     * approved stay out and wait in Late hours. The lock is a server call; offline it waits on Books.
     */
    function exportPayroll(format, sheets) {
      const locks = locksNow();
      const end = addDays(week, 6);
      const inRun = (e) => locks.payrollEntryIds.has(e.id);
      const weekRows = sheets.flatMap((s) => s.entries);
      const ready = (e) => (isCorrection(e) || e.clockOut) && e.approved && !inRun(e);
      const leftOut = weekRows.filter((e) => !ready(e) && !inRun(e));
      // Earlier days no run has taken: late hours (on or before the exported-through date) and corrections.
      const late = store.list('timeEntries', (e) => {
        const d = entryDay(e);
        return d && d < week && !inRun(e) && (isCorrection(e) || e.clockOut) && (isLateHours(e, locks, { zone }) || isCorrection(e));
      });
      const people = new Map(store.list('employees').map((e) => [e.id, e]));
      const name = (e) => people.get(e.employeeId)?.name || 'Someone';
      const lockBox = h('input', { type: 'checkbox', checked: true, name: 'lock' });
      const lateBoxes = late.map((e) => h('label', null, h('input', { type: 'checkbox', checked: Boolean(e.approved), disabled: !e.approved, value: e.id }),
        h('span', null, `${name(e)} · ${entryDay(e)} · ${isCorrection(e) ? `correction ${e.adjustMinutes > 0 ? '+' : ''}${fmtH(e.adjustMinutes)} h` : `${fmtH(entryMinutes(e))} h`}${e.approved ? '' : ' (not approved yet)'}`)));
      const body = h('div', { class: 'stack' },
        late.length ? h('div', { class: 'time-late' }, h('strong', null, `Late hours and corrections from earlier periods (${late.length})`), ...lateBoxes) : null,
        leftOut.length ? h('div', { class: 'time-late' }, h('strong', null, `These ${leftOut.length} entr${leftOut.length === 1 ? 'y is' : 'ies are'} not in this run. They will wait in Late hours for the next run.`),
          h('ul', { class: 'time-warnings' }, leftOut.map((e) => h('li', null, `${name(e)} · ${entryDay(e)} · ${e.clockOut || isCorrection(e) ? 'not approved' : 'still on the clock'}`)))) : null,
        h('label', { class: 'field check' }, lockBox, h('span', null, 'Lock these timesheets (recommended): exported hours can then only change by a correction')),
        h('p', { class: 'muted loc-small' }, PAYROLL_FORMATS[format]?.note || ''));
      const s = ui.openSheet({ title: `Export payroll ${ui.fmtDate(week, { month: 'short', day: 'numeric' })} – ${ui.fmtDate(end, { month: 'short', day: 'numeric' })}`, body,
        actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button('Export', { variant: 'primary', icon: 'download', onClick: () => { s.close(); run(); } })] });

      async function run() {
        const lock = lockBox.checked;
        const lateIds = new Set(lateBoxes.map((l) => l.querySelector('input')).filter((x) => x.checked).map((x) => x.value));
        const lateEntries = late.filter((e) => lateIds.has(e.id));
        // With the lock, the file holds exactly what the run locks: approved, closed entries not exported before.
        const fileSheets = lock ? sheets.map((sh) => weekSheet(sh.entries.filter(ready), { employeeId: sh.employeeId, weekStart: week, province: prefs().otRule })) : sheets;
        const ctxp = { employees: people, jobs: new Map(store.list('jobs').map((j) => [j.id, j])), clients: new Map(store.list('clients').map((c) => [c.id, c])), periodStart: week, periodEnd: end, lateEntries,
          // Late hours count overtime on their own week, against what earlier runs already paid.
          paidEntries: store.list('timeEntries', inRun), province: prefs().otRule, weekStartsOn: prefs().weekStartsOn };
        const out = payrollCsv(format, fileSheets, ctxp);
        ui.download(`${PAYROLL_FORMATS[format].file}-${week}.csv`, out.text, 'text/csv');
        store.log('export', `Payroll CSV (${PAYROLL_FORMATS[format].label}) week ${week}`, 'timeEntries');
        if (out.warnings.length) showWarnings(`Exported ${out.count} row${out.count === 1 ? '' : 's'}`, out.warnings, PAYROLL_FORMATS[format].note);
        else ui.toast(`Exported ${out.count} row${out.count === 1 ? '' : 's'} for ${store.settings().company?.name || 'payroll'}`, 'success');
        if (!lock) return;
        const entryIds = weekRows.filter(ready).map((e) => e.id);
        if (!entryIds.length && !lateEntries.length) return;
        const req = {
          id: `run-${week}-${Date.now().toString(36)}`, from: week, to: end, format, entryIds, lateEntryIds: [...lateIds],
          employeeIds: [...new Set([...entryIds, ...lateIds].map((x) => store.get('timeEntries', x)?.employeeId).filter(Boolean))],
          totals: { otMinutes: fileSheets.reduce((n, sh) => n + sh.totals.ot + sh.totals.dt, 0) }, lockThrough: true,
        };
        await lockRun(req, leftOut.length > 0);
      }
    }

    /** POST the run; ask about entries only the server knows of; keep it for Books when offline. */
    async function lockRun(req, ack) {
      if (!auth.synced || !ctx.app?.api) { ui.toast('Demo: timesheets are locked when you are signed in to your company.', 'info', 4000); return; }
      try {
        await ctx.app.sync?.syncNow?.().catch(() => {});
        await ctx.app.api.post('/api/v1/closing/payroll-runs', { ...req, leftOutAck: ack });
        await ctx.app.sync?.syncNow?.().catch(() => {});
        ui.toast('Timesheets locked', 'success');
      } catch (e) {
        if (e.code === 'unexported_entries' && !ack) {
          const n = e.details?.entries?.length || 0;
          if (await ui.confirmDialog(`${n} more entr${n === 1 ? 'y' : 'ies'} in this period ${n === 1 ? 'is' : 'are'} not in this run (from other devices). They will wait in Late hours for the next run.`, { title: 'Lock anyway?', okLabel: 'Lock', danger: false })) await lockRun(req, true);
          return;
        }
        if (e.code === 'offline' || e.status === 0 || e.status >= 500) {
          store.setMeta(PENDING_RUNS_META, [...(store.meta(PENDING_RUNS_META) || []), req]);
          ui.toast('Exported. The timesheets lock when you are back online (Books → Payroll).', 'info', 5000);
          return;
        }
        ui.toast(e.message || 'The timesheets could not be locked.', 'error', 5000);
      }
    }

    async function fillTemplate(sheets) {
      const file = await ui.pickFile('.csv,text/csv');
      if (!file) return;
      const rows = parseCSV(await file.text());
      const ctxp = { employees: new Map(store.list('employees').map((e) => [e.id, e])), jobs: new Map(store.list('jobs').map((j) => [j.id, j])), clients: new Map(), periodStart: week, periodEnd: addDays(week, 6) };
      const r = fillWagepointTemplate(rows, sheets, ctxp);
      if (!r.filled) { showWarnings('Nothing filled', r.warnings); return; }
      ui.download(`wagepoint-hours-${week}.csv`, toCSV(r.rows), 'text/csv');
      store.log('export', `Wagepoint template filled for week ${week}`, 'timeEntries');
      if (r.warnings.length) showWarnings(`Filled ${r.filled} row${r.filled === 1 ? '' : 's'}`, r.warnings); else ui.toast(`Filled ${r.filled} rows`, 'success');
    }

    function showWarnings(title, list, note) {
      const s = ui.openSheet({ title, dialog: true, body: h('div', { class: 'stack' }, note ? h('p', { class: 'muted', style: { margin: 0 } }, note) : null, h('ul', { class: 'time-warnings' }, list.map((w) => h('li', null, w)))),
        actions: [ui.button('OK', { variant: 'primary', onClick: () => s.close() })] });
    }

    function crewSheet() {
      const entries = weekEntries();
      const ids = [...new Set([...store.list('employees', (e) => e.active !== false).map((e) => e.id), ...entries.map((e) => e.employeeId)])];
      const sheets = ids.map((id) => sheetFor(id, entries)).filter((s) => s.counts.entries);
      const people = new Map(store.list('employees').map((e) => [e.id, e]));
      sheets.sort((a, b) => (people.get(a.employeeId)?.name || '').localeCompare(people.get(b.employeeId)?.name || ''));
      const fmt = h('select', { class: 'clk-select', name: 'payrollFormat', 'aria-label': 'Payroll format' }, Object.entries(PAYROLL_FORMATS).map(([v, f]) => h('option', { value: v, selected: v === prefs().format }, f.label)));
      const pending = sheets.reduce((n, s) => n + s.counts.pending, 0);
      const sum = (k) => sheets.reduce((n, s) => n + s.totals[k], 0);
      const km = sum('distanceM');
      const statusBadge = (s) => (s.counts.flagged ? ui.badge(`${s.counts.flagged} to review`, 'danger') : s.approvedAll ? ui.badge('approved', 'success') : s.counts.open ? ui.badge(`${s.counts.open} open`, 'info') : ui.badge(`${s.counts.pending} pending`, 'warning'));
      return [
        sheets.length ? h('div', { class: 'clk-stats', role: 'group', 'aria-label': 'Crew totals' },
          tile('Work', fmtH(sum('work')), `${sheets.length} ${sheets.length === 1 ? 'person' : 'people'}`),
          tile('Travel', fmtH(sum('travel')), km ? `${fmtKm(km)} driven` : 'between jobs', 'travel'),
          tile('Total', fmtH(sum('total')), `${fmtH(sum('reg'))} regular`),
          tile('Overtime', fmtH(sum('ot') + sum('dt')), pending ? `${pending} to approve` : 'all approved', sum('ot') + sum('dt') ? 'accent' : null)) : null,
        ui.listGroup({ header: `Crew · ${sheets.length}`, className: 'time-crew', footer: sheets.length ? (canApprove ? 'Tap a person for their week. Swipe to approve.' : 'Tap a person for their week.') : 'No time recorded this week.' },
          sheets.map((s) => {
            const p = people.get(s.employeeId);
            const approve = () => { approveSheet(s, p); ui.toast(`${p?.name}: week approved`, 'success'); };
            const t = s.totals;
            return ui.listRow({ leading: avatar(p), title: p?.name || 'Unknown', dataset: { emp: s.employeeId }, multiline: true,
              subtitle: h('span', { class: 'clk-sub' }, h('span', null, [`Work ${fmtH(t.work)}`, `Travel ${fmtH(t.travel)}`, t.distanceM ? fmtKm(t.distanceM) : null, t.ot + t.dt ? `OT ${fmtH(t.ot + t.dt)}` : null].filter(Boolean).join(' · ')),
                h('span', { class: 'clk-tags' }, statusBadge(s))),
              value: `${fmtH(t.total)} h`, onClick: () => ctx.nav(weekHref(s.employeeId)),
              swipe: canApprove && s.counts.pending ? [{ label: 'Approve', icon: 'check', tone: 'success', onClick: approve }] : [] });
          })),
        canApprove ? ui.listGroup({ header: 'Payroll export', className: 'clk-payroll', footer: PAYROLL_FORMATS[prefs().format]?.note || null },
          h('div', { class: 'ios-row-wrap', role: 'listitem' }, h('label', { class: 'ios-row clk-select-row' },
            h('span', { class: 'ios-tile tone-gray', 'aria-hidden': 'true' }, ui.icon('file-text', 18)),
            h('span', { class: 'ios-row-body' }, h('span', { class: 'ios-row-text' }, h('span', { class: 'ios-row-title' }, 'Format')), fmt, h('span', { class: 'ios-row-chev', 'aria-hidden': 'true' }, ui.icon('chevron-down', 16))))),
          ui.listRow({ icon: 'download', tone: 'green', title: 'Export CSV', onClick: () => exportPayroll(fmt.value, sheets), chevron: false }),
          ui.listRow({ icon: 'upload', tone: 'blue', title: 'Fill my Wagepoint template', onClick: () => fillTemplate(sheets), chevron: false })) : null,
        canApprove && pending ? ui.actionBar({ label: `Approve week for everyone (${pending})`, icon: 'check', dataset: { primary: 'approve-all' }, onClick: () => {
          let n = 0;
          for (const s of sheets) n += approveSheet(s, people.get(s.employeeId));
          ui.toast(`Approved ${n} entr${n === 1 ? 'y' : 'ies'}`, 'success');
        } }) : null,
      ];
    }

    /** #/time/week with a person and a week (this week and "everyone" are left out of the link). */
    function weekHref(person = who, w = week) {
      const q = new URLSearchParams();
      if (w !== weekOf(ui.today(), prefs().weekStartsOn)) q.set('week', w);
      if (person && person !== 'all' && mgr) q.set('who', person);
      const qs = q.toString();
      return `#/time/week${qs ? `?${qs}` : ''}`;
    }

    /** Week segments: last week and this week, with arrows for any other. */
    function weekBar() {
      const cur = weekOf(ui.today(), prefs().weekStartsOn);
      const last = addDays(cur, -7);
      const range = (w) => `${ui.fmtDate(w, { month: 'short', day: 'numeric' })} – ${ui.fmtDate(addDays(w, 6), { month: 'short', day: 'numeric' })}`;
      const items = [{ id: last, label: 'Last week' }, { id: cur, label: 'This week' }];
      if (week < last) items.unshift({ id: week, label: range(week) });
      else if (week > cur) items.push({ id: week, label: range(week) });
      const go = (w) => { week = w; draw(); };
      return h('div', { class: 'clk-weekbar' },
        ui.button('', { variant: 'ghost', icon: 'chevron-left', title: 'Previous week', onClick: () => go(addDays(week, -7)) }),
        ui.segmented(items, week, go, { label: 'Week', className: 'clk-weekseg' }),
        ui.button('', { variant: 'ghost', icon: 'chevron-right', title: 'Next week', onClick: () => go(addDays(week, 7)) }));
    }

    /** Managers: whose week (a native picker, the iOS wheel on a phone). */
    function whoRow() {
      const people = store.list('employees', (e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));
      const sel = h('select', { class: 'clk-select', name: 'who', 'aria-label': 'Employee', onChange: (e) => ctx.nav(weekHref(e.target.value)) },
        h('option', { value: 'all', selected: who === 'all' }, 'Everyone'),
        people.map((p) => h('option', { value: p.id, selected: p.id === who }, p.name)));
      return ui.listGroup({ className: 'clk-who' }, h('div', { class: 'ios-row-wrap', role: 'listitem' }, h('label', { class: 'ios-row clk-select-row' },
        h('span', { class: 'ios-tile tone-purple', 'aria-hidden': 'true' }, ui.icon('users', 18)),
        h('span', { class: 'ios-row-body' }, h('span', { class: 'ios-row-text' }, h('span', { class: 'ios-row-title' }, 'Showing')), sel, h('span', { class: 'ios-row-chev', 'aria-hidden': 'true' }, ui.icon('chevron-down', 16))))));
    }

    /** Your day (lib/day-timeline.js): the day's parts, km and gaps, each one fixable. */
    function dayTimeline() {
      const box = h('div', { class: 'time-day' });
      renderDayTimeline({ store, ui, auth, app: ctx.app }, box, { date: dayDate, employeeId: me.id, onDate: (d) => { dayDate = d; draw(); } });
      return box;
    }

    // ---------- page ----------
    const back = { href: '#/time', label: 'Time' };
    const weekRange = () => `${ui.fmtDate(week, { month: 'short', day: 'numeric' })} – ${ui.fmtDate(addDays(week, 6), { month: 'short', day: 'numeric' })}`;

    function screen() {
      if (view === 'week') {
        const person = who !== 'all' ? store.get('employees', who) : null;
        return ui.page({
          title: mgr ? (person ? person.name : 'Timesheets') : 'Your timesheet', subtitle: `Week of ${weekRange()}`, className: 'is-reading clk-page clk-week-page',
          back: mgr && who !== 'all' ? { href: weekHref('all'), label: 'Crew' } : back,
          trailing: mgr ? [ui.navButton({ icon: 'plus', label: 'Add entry', onClick: () => editEntry(null) })] : [],
        }, weekBar(), mgr ? whoRow() : null, who === 'all' ? crewSheet() : personSheet(who));
      }
      if (view === 'location') {
        return ui.page({ title: 'My location', subtitle: 'Automatic day and your location records', back, className: 'is-reading clk-page clk-location-page' },
          autoDayCard(ctx, me.id, { tracker }), myLocation(ctx, me.id));
      }
      if (view === 'settings' && auth.can('settings')) {
        return ui.page({ title: 'Time clock settings', back, className: 'is-reading clk-page clk-settings-page' }, settingsForm(ctx), supplierStopsCard(ctx));
      }
      if (view === 'map' && mgr) return ui.page({ title: 'Crew map', back, className: 'is-reading clk-page' }, crewMap(ctx));
      const { card, rows, action } = clockParts();
      return ui.page({ title: 'Time clock', subtitle: ui.fmtDate(new Date(), { weekday: 'long', month: 'long', day: 'numeric' }), className: 'is-reading clk-page clk-clock-page',
        trailing: [ui.navButton({ icon: 'calendar', label: mgr ? 'Timesheets and approvals' : 'Your timesheet', href: '#/time/week' })] },
      card, rows,
      me.id ? dayTimeline() : null,
      mgr ? whoIsOn() : null,
      needsReview(),
      moreRows(),
      action ? ui.actionBar(action) : null);
    }

    const draw = () => {
      timers.splice(0).forEach(clearInterval);
      const keep = root.closest?.('.main')?.scrollTop;
      ui.clear(host).append(screen());
      if (keep != null) { const m = root.closest?.('.main'); if (m) m.scrollTop = keep; }
    };
    root.append(host);
    draw();
    // Settings forms and the crew map keep their own state; don't redraw them on every sync.
    const live = view === 'clock' || view === 'week' || view === 'location';
    let pending = null;
    const later = () => { clearTimeout(pending); pending = setTimeout(draw, 60); };
    const offs = live ? ['timeEntries', 'jobs', 'employees', 'locationConsents', 'locationPoints'].map((c) => store.on(c, later)) : [];
    if (live) offs.push(onJobFocus(later));
    return () => { offs.forEach((f) => f()); clearTimeout(pending); timers.splice(0).forEach(clearInterval); };
  },
};
