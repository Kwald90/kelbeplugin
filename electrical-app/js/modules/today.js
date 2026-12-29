// Today (#/today): the home. What needs you comes first, marked red (lib/needs-you-ui.js: follow-ups,
// overdue work, unread notifications). Then one status card says where you are right now ("Working at
// 1234 · Smith reno · 2 h 14 m") and the one big next action sits at the bottom in thumb reach
// (Clock in, Clock out, Arrived). Below it: the day timeline (lib/day-timeline.js, when present),
// the job you are working on, your tasks for today with Start / Done / Blocked, today's jobs and
// schedule, field tickets, tomorrow, and quick actions. Managers switch to the crew's day.
//
// Tasks are progress only: starting one never starts payroll time (the time clock does that).
// Everything is a store write, so it works offline and syncs later. The task rules live in
// js/lib/workplan.js (shared with the API); the clock flows in js/lib/shift-tracker.js.
import * as W from '../lib/workplan.js';
import { openEntry, costCodeFor } from '../lib/clock.js';
import { fieldSyncStatus, personalShiftStatus, fieldSiteDetails } from '../lib/field-status.js';
import { openSyncSheet } from './account.js';
import { jobFocus, rankJobs, jobLabel, isOpenJob } from '../lib/job-focus.js';
import { openFocusSheet, chooseFocus } from '../lib/job-focus-ui.js';
import { activeCostCodes, costCodeLabel } from '../lib/cost-codes.js';
import { WHEEL, wheelPrefs, orderWheelByUse, addedShortcuts } from '../lib/wheel.js';
import { hrefModule } from '../lib/modules.js';
import * as tracker from '../lib/shift-tracker.js';
import { needsYouSection } from '../lib/needs-you-ui.js';
import { notifyNavButton } from './notifications.js';

// Clipboard with a check (24px grid, stroke): the module icon for Today.
export const ICON_TODAY = '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>';
const ICON_CAMERA = '<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>';
const ICON_BLOCK = '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>';
// Tile colours for the quick actions (ui.quickActions).
const QUICK_TONE = { clock: 'amber', draw: 'orange', lead: 'blue', quote: 'blue', job: 'orange', material: 'teal', receipt: 'green', invoice: 'green', calc: 'gray', sops: 'purple' };

/** The automatic day timeline (another workstream): shown once js/lib/day-timeline.js exists. */
async function mountDayTimeline(ctx, host, date) {
  try {
    const mod = await import('../lib/day-timeline.js');
    if (typeof mod.renderDayTimeline !== 'function' || !host.isConnected) return;
    host.hidden = false;
    await mod.renderDayTimeline(ctx, host, { date });
  } catch { host.hidden = true; /* not built yet, or failed: the rest of Today stands on its own */ }
}

export default {
  id: 'today',
  title: 'Today',
  icon: ICON_TODAY,
  group: 'home',
  perm: 'today',
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    const me = auth.current();
    const empId = me.id || null;
    const manager = auth.isManager();
    let view = ctx.query.view === 'crew' && manager ? 'crew' : 'mine';
    const open = new Set(); // expanded task cards
    let clockJob = null; // the job picked for the next clock-in ('' = no job), null = suggest one
    const host = h('div', { class: 'field-day today' });
    const needs = needsYouSection(ctx); // built once; it repaints itself
    const available = (id) => auth.can(id) && (!ctx.on || ctx.on(id));
    const canTime = available('time');
    const canJobs = available('jobs');
    const flow = { store, ui, auth, app: ctx.app };

    const jobs = () => new Map((canJobs ? store.list('jobs') : []).map((j) => [j.id, j]));
    // My tasks that matter today: anything open, plus finished ones from this week (photos are
    // heavy, so older finished work stays out of memory).
    const myTasks = () => { const since = W.addDays(ui.today(), -7); return store.list('workTasks', (t) => t.employeeId === empId && (t.status !== 'done' || (t.date || '') >= since)); };
    const activeJobs = () => rankJobs(store.list('jobs', (j) => isOpenJob(j) && j.status !== 'lead'), { focus: jobFocus(store, auth) });

    // ---------- the shift: state, suggestion, flows ----------
    /** The job to offer for clock-in: the one picked here, else Working on, else today's schedule or first task. */
    function suggestedJob(todays) {
      if (!canJobs) return { job: null, why: '' };
      if (clockJob !== null) return { job: clockJob ? store.get('jobs', clockJob) : null, why: clockJob ? 'You picked this job' : 'No job picked' };
      const focus = jobFocus(store, auth);
      if (focus) return { job: store.get('jobs', focus), why: 'You are working on this job' };
      const sched = store.list('schedule', (s) => s.employeeId === empId && s.date === ui.today() && s.jobId)[0];
      if (sched && store.get('jobs', sched.jobId)) return { job: store.get('jobs', sched.jobId), why: 'You are scheduled here today' };
      const task = todays.find((t) => t.jobId && t.status !== 'done');
      if (task && store.get('jobs', task.jobId)) return { job: store.get('jobs', task.jobId), why: 'Your first task today is here' };
      return { job: null, why: '' };
    }

    /** Pick a job in a sheet (search first, most-used first). Resolves to a job id, '' for none, or null. */
    function pickJob({ title = 'Pick a job', allowNone = true, current = '' } = {}) {
      return new Promise((resolve) => {
        let picked = null;
        const all = activeJobs();
        const list = h('div');
        const paint = (q = '') => {
          const n = q.trim().toLowerCase();
          const rows = all.filter((j) => !n || `${jobLabel(j)} ${j.address || ''}`.toLowerCase().includes(n));
          ui.clear(list).append(ui.listGroup({},
            allowNone && !n ? ui.listRow({ icon: 'x', tone: 'gray', title: 'No job', subtitle: 'The office codes it later', onClick: () => done(''), accessory: current === '' ? ui.icon('check', 18) : null, chevron: false }) : null,
            rows.map((j) => ui.listRow({ icon: 'briefcase', tone: 'orange', title: jobLabel(j), subtitle: j.address || null, onClick: () => done(j.id), accessory: current === j.id ? ui.icon('check', 18) : null, chevron: false })),
            !rows.length ? ui.listRow({ title: 'No open job matches', subtitle: 'Try a job number, name or street' }) : null));
        };
        const done = (id) => { picked = id; sheet.close(); };
        paint();
        const sheet = ui.openSheet({
          title, detent: all.length > 6 ? 'large' : undefined,
          body: h('div', { class: 'stack' }, all.length > 6 ? ui.searchField({ placeholder: 'Find a job', onInput: paint }) : null, list),
          initialFocus: all.length > 6 ? 'input[type=search]' : null,
          onClose: () => resolve(picked),
        });
      });
    }

    /** Clock in, asking for the phase once when the company requires a cost code (as the time clock does). */
    function clockInNow(jobId) {
      const codes = activeCostCodes(store.list('costCodes'));
      const ask = store.settings().costCodes?.requireOnTime && jobId && !costCodeFor(store, jobId) && codes.length;
      const go = (costCodeId) => tracker.clockInFlow(flow, { jobId: jobId || null, ...(costCodeId ? { costCodeId } : {}) }).then(() => { clockJob = null; draw(); });
      if (!ask) return go();
      ui.formSheet({
        title: 'Which phase are you working on?', submitLabel: 'Clock in',
        fields: [{ label: 'Cost code', name: 'costCodeId', type: 'select', rank: 'costCodes', value: '', options: [{ value: '', label: 'Not sure (the office codes it)' }, ...codes.map((c) => ({ value: c.id, label: costCodeLabel(c) }))], span: true }],
        onSubmit: (v) => { go(v.costCodeId || null); },
      });
      return null;
    }

    /** The status card on top and the one big action for the bottom bar. */
    function shiftParts(todays) {
      const doneCount = todays.filter((t) => t.status === 'done').length;
      const nextTask = todays.find((t) => t.status === 'in-progress') || todays.find((t) => t.status === 'todo');
      const taskLine = todays.length ? `${doneCount} of ${todays.length} task${todays.length === 1 ? '' : 's'} done${nextTask ? ` · next: ${nextTask.title}` : ''}` : null;
      const toTask = nextTask ? () => document.querySelector(`.wp-card[data-task="${CSS.escape(nextTask.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }) : null;
      if (!canTime) {
        return { card: ui.statusCard({ tone: 'neutral', icon: ICON_TODAY, eyebrow: 'Your day', title: todays.length ? `${doneCount} of ${todays.length} tasks done` : 'Nothing on your list yet',
          meta: nextTask ? `Next: ${nextTask.title}` : 'Task progress does not create payroll time entries.' }),
        action: nextTask && !ctx.readOnly ? { label: nextTask.status === 'todo' ? 'Go to next task' : 'Back to your task', icon: 'chevron-down', onClick: toTask } : null };
      }
      const entry = openEntry(store, empId);
      const shift = personalShiftStatus(entry, empId);
      if (!empId) return { card: ui.statusCard({ tone: 'neutral', icon: 'clock', eyebrow: 'Time clock', title: shift.title, meta: shift.detail }), action: null };
      if (!shift.clockIn) {
        const { job, why } = suggestedJob(todays);
        const change = canJobs && !ctx.readOnly ? ui.button(job ? 'Change job' : 'Pick a job', { variant: 'ghost', icon: 'briefcase', onClick: async () => { const id = await pickJob({ title: 'Clock in to', current: job?.id || '' }); if (id != null) { clockJob = id; draw(); } } }) : null;
        return {
          card: ui.statusCard({ tone: 'neutral', icon: 'clock', eyebrow: 'Off the clock', label: 'Your time clock',
            title: job ? `Ready for ${jobLabel(job)}` : 'Ready to start your day?',
            meta: [job ? [why, job.address].filter(Boolean).join(' · ') : null, taskLine, 'Starting a task does not start payroll time.'].filter(Boolean).join('\n'),
            secondary: change, dataset: { shift: 'off' } }),
          action: ctx.readOnly ? null : { label: job ? `Clock in at ${job.number || 'the job'}` : 'Clock in', icon: 'play', onClick: () => clockInNow(job?.id || null), dataset: { primary: 'clock-in' } },
        };
      }
      const job = entry.jobId ? store.get('jobs', entry.jobId) : null;
      const label = job ? jobLabel(job) : null;
      if (entry.breakStart) {
        return { card: ui.statusCard({ tone: 'live', icon: 'coffee', eyebrow: 'On break', since: entry.breakStart, label: 'Your time clock', title: label ? `Break at ${label}` : 'On break', meta: `Clocked in since ${ui.fmtTime(entry.clockIn)}`, dataset: { shift: 'break' } }),
          action: { label: 'End break in the time clock', icon: 'clock', href: '#/time' } };
      }
      if (entry.kind === 'travel') {
        return {
          card: ui.statusCard({ tone: 'live', icon: 'truck', eyebrow: 'Travelling', since: entry.clockIn, label: 'Your time clock', title: label ? `On the way to ${label}` : 'Travelling',
            meta: [job?.address, `On the clock since ${ui.fmtTime(entry.clockIn)}`].filter(Boolean).join(' · '),
            secondary: ctx.readOnly ? null : ui.button('Clock out', { icon: 'log-out', onClick: () => clockOut() }), dataset: { shift: 'travel' } }),
          action: ctx.readOnly ? null : { label: label ? `Arrived at ${job.number || 'the job'}` : 'Arrived', icon: 'map-pin', dataset: { primary: 'arrive' },
            onClick: async () => { const id = job ? job.id : await pickJob({ title: 'Where did you arrive?', allowNone: false }); if (id) { await tracker.arriveFlow(flow, { jobId: id }); draw(); } } },
        };
      }
      return {
        card: ui.statusCard({ tone: 'live', icon: 'zap', eyebrow: 'On the clock', since: entry.clockIn, label: 'Your time clock', title: label ? `Working at ${label}` : 'Working · no job picked',
          meta: [job?.address, `Since ${ui.fmtTime(entry.clockIn)}`, taskLine].filter(Boolean).join(' · '),
          secondary: ctx.readOnly ? null : ui.button('Start travel', { icon: 'truck', onClick: async () => { const id = await pickJob({ title: 'Travelling to', current: '' }); if (id != null) { await tracker.startTravelFlow(flow, { toJobId: id || null }); draw(); } } }),
          dataset: { shift: 'work' } }),
        action: ctx.readOnly ? null : { label: 'Clock out', icon: 'log-out', variant: 'dark', onClick: () => clockOut(), dataset: { primary: 'clock-out' } },
      };
    }

    async function clockOut() {
      if (!(await ui.confirmDialog('Your shift ends now. Task progress is kept.', { title: 'Clock out?', okLabel: 'Clock out', danger: false }))) return;
      const e = await tracker.clockOutFlow(flow, {});
      if (e) ui.toast(`Clocked out · ${ui.fmtElapsed(Date.parse(e.clockOut) - Date.parse(e.clockIn))}`, 'success');
      draw();
    }

    function siteCard(job, expanded) {
      const canClients = available('clients');
      const client = canClients && job?.clientId ? store.get('clients', job.clientId) : null;
      const site = fieldSiteDetails(job, client, { canSeeJobs: canJobs, canSeeClients: canClients });
      if (!site) return null;
      return h('div', { class: 'field-site' },
        h('strong', null, site.title),
        site.address ? h('div', { class: 'field-status-detail' }, ui.icon('map-pin', 14), site.address) : null,
        h('div', { class: 'row' },
          ui.button('Job details', { size: 'sm', href: `#/jobs/${encodeURIComponent(site.jobId)}` }),
          site.directions ? h('a', { class: 'btn sm', href: site.directions, target: '_blank', rel: 'noopener noreferrer' }, ui.icon('navigation', 16), 'Directions') : null),
        expanded && site.contactName ? h('div', { class: 'field-site-contact' },
          h('span', null, `Customer contact: ${site.contactName}`),
          site.phoneHref ? h('a', { class: 'btn sm', href: site.phoneHref }, ui.icon('phone', 16), site.phone) : null) : null);
    }

    // ---------- task actions ----------
    const now = () => new Date().toISOString();
    const by = () => empId || me.id || null;
    const save = (t, patch, summary) => store.update('workTasks', t.id, patch, summary ? { summary } : undefined);
    const fresh = (t) => store.get('workTasks', t.id) || t;
    const markSeen = (t) => { if (!ctx.readOnly && !t.seenAt) save(t, { seenAt: now() }); };

    function start(t) {
      ui.haptic('medium');
      save(t, W.startTask(fresh(t), { now: now(), by: by() }), `started ${t.title}`);
      ui.toast('Task started. Time clock unchanged.', 'success', 3500);
    }

    async function finish(t0) {
      let t = fresh(t0);
      const need = W.photosNeeded(t) - (t.photos || []).filter((p) => p?.dataUrl).length;
      if (need > 0 && !t.evidenceWaived) {
        // The camera opens straight from the tap (a file input needs the user's gesture).
        const shots = await capturePhotos(ui, { count: need });
        if (!shots.length) { ui.toast(need === 1 ? 'Take the photo to finish this task.' : `Take ${need} photos to finish this task.`, 'error', 3500); return; }
        t = save(t, { photos: [...(fresh(t).photos || []), ...shots].slice(0, W.MAX_PHOTOS), seenAt: t.seenAt || now(), progressAt: now(), progressBy: by() }, `photo for ${t.title}`);
        const still = W.evidenceProblem(t);
        if (still) { ui.toast(still, 'error', 4000); return; }
      }
      completeSheet(t);
    }

    function completeSheet(t) {
      const elapsed = t.startedAt ? Math.round(((Date.now() - Date.parse(t.startedAt)) / 3_600_000) * 4) / 4 : null;
      const hours = t.actualHours ?? (elapsed && elapsed <= 14 ? elapsed : t.estHours) ?? '';
      ui.formSheet({
        title: `Finish: ${t.title}`,
        submitLabel: 'Mark done',
        fields: [
          { label: 'Hours spent', name: 'actualHours', type: 'number', step: '0.25', min: '0', max: '24', value: hours, hint: `${t.estHours ? `Planned ${t.estHours} h. ` : ''}Task hours do not create a payroll time entry.` },
          t.qty != null ? { label: `Quantity done${t.unit ? ` (${t.unit})` : ''}`, name: 'qtyDone', type: 'number', step: 'any', min: '0', value: t.qtyDone ?? t.qty, hint: `Planned ${t.qty}` } : null,
          { label: 'Note (optional)', name: 'note', type: 'textarea', rows: 2, value: t.note || '', span: true },
        ].filter(Boolean),
        extra: (t.photos || []).length ? photoStrip(ui, t.photos) : null,
        onSubmit(v) {
          const r = W.completeTask(fresh(t), { now: now(), by: by(), actualHours: v.actualHours, qtyDone: v.qtyDone, note: v.note });
          if (r.error) { ui.toast(r.error, 'error', 4000); return false; }
          save(t, r.patch, `completed ${t.title}`);
          ui.toast('Done. Nice work.', 'success');
        },
      });
    }

    function progressSheet(t) {
      ui.formSheet({
        title: `Progress: ${t.title}`,
        submitLabel: 'Save progress',
        fields: [
          t.qty != null ? { label: `Quantity done so far${t.unit ? ` (${t.unit})` : ''}`, name: 'qtyDone', type: 'number', step: 'any', min: '0', value: t.qtyDone ?? '', hint: `Of ${t.qty}` } : null,
          { label: 'Hours so far', name: 'actualHours', type: 'number', step: '0.25', min: '0', max: '24', value: t.actualHours ?? '', hint: 'Task hours do not create a payroll time entry.' },
          { label: 'Note', name: 'note', type: 'textarea', rows: 3, value: t.note || '', span: true },
        ].filter(Boolean),
        extra: h('div', { class: 'row' }, ui.button('Add a photo', { icon: ICON_CAMERA, onClick: () => addPhoto(t) })),
        onSubmit(v) {
          const cur = fresh(t);
          const patch = { note: String(v.note || '').slice(0, 4000), progressAt: now(), progressBy: by(), seenAt: cur.seenAt || now() };
          if (v.qtyDone != null) patch.qtyDone = Math.max(0, v.qtyDone);
          if (v.actualHours != null) patch.actualHours = Math.max(0, v.actualHours);
          if (cur.status === 'todo') Object.assign(patch, W.startTask(cur, { now: now(), by: by() }));
          save(t, patch, `progress on ${t.title}`);
          ui.toast('Task progress updated', 'success');
        },
      });
    }

    async function addPhoto(t) {
      if ((fresh(t).photos || []).length >= W.MAX_PHOTOS) return ui.toast(`Up to ${W.MAX_PHOTOS} photos per task`, 'error');
      const shots = await capturePhotos(ui, { count: 1 });
      if (!shots.length) return;
      const cur = fresh(t);
      save(t, { photos: [...(cur.photos || []), ...shots].slice(0, W.MAX_PHOTOS), progressAt: now(), progressBy: by(), seenAt: cur.seenAt || now() }, `photo for ${t.title}`);
      ui.toast('Photo added to the task', 'success');
    }

    function blockSheet(t) {
      let reason = W.BLOCK_REASONS[0];
      const note = h('textarea', { class: 'input', rows: 3, placeholder: 'What do you need? (optional)', 'aria-label': 'Details' });
      const choices = h('div', { class: 'wp-reasons', role: 'radiogroup', 'aria-label': 'Reason' });
      const paint = () => {
        ui.clear(choices);
        for (const r of W.BLOCK_REASONS) {
          choices.append(h('button', { type: 'button', class: ['wp-reason', r === reason ? 'on' : null], role: 'radio', 'aria-checked': String(r === reason), onClick: () => { reason = r; ui.haptic('selection'); paint(); } }, r));
        }
      };
      paint();
      const s = ui.openSheet({
        title: `Blocked: ${t.title}`,
        body: h('div', { class: 'stack' }, h('p', { class: 'muted', style: { margin: 0 } }, 'Your foreman sees this as soon as it syncs.'), choices, h('label', { class: 'field' }, h('span', null, 'Details'), note)),
        actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button('Mark blocked', { variant: 'danger solid', icon: ICON_BLOCK, onClick: () => {
          save(t, W.blockTask(fresh(t), reason, { now: now(), by: by(), note: note.value }), `blocked: ${reason}`);
          s.close();
          ui.toast('Marked blocked. Your foreman sees it after sync.', 'info', 3500);
        } })],
      });
    }

    function resume(t) {
      save(t, W.unblockTask(fresh(t), { now: now(), by: by() }), `unblocked ${t.title}`);
      ui.toast('Back on it', 'success');
    }

    async function undo(t) {
      if (!(await ui.confirmDialog(`Put "${t.title}" back to in progress?`, { title: 'Not done yet?', okLabel: 'Not done', danger: false }))) return;
      save(t, W.undoComplete(fresh(t), { now: now(), by: by() }), `undid completion of ${t.title}`);
    }

    function gotIt(list) {
      const at = now();
      for (const t of list) if (!t.ackAt) save(t, { ackAt: at, ackVia: 'self', seenAt: t.seenAt || at });
      store.log('ack', `${me.name} acknowledged ${list.length} task${list.length === 1 ? '' : 's'}`, 'workTasks');
      ui.toast('Got it. Have a good day.', 'success');
    }

    // ---------- task cards ----------
    function card(t, { readOnly = false, jobById, all = [] } = {}) {
      readOnly = readOnly || Boolean(ctx.readOnly);
      const job = jobById.get(t.jobId);
      const need = W.photosNeeded(t);
      const have = (t.photos || []).length;
      const isOpen = open.has(t.id);
      const waiting = W.waitingOn(t, all);
      const openBlock = (t.blocks || []).filter((b) => !b.resolvedAt).at(-1);
      const pct = t.qty > 0 && t.qtyDone != null ? Math.min(100, Math.round((100 * t.qtyDone) / t.qty)) : null;
      const big = (label, opts) => ui.button(label, { size: 'lg', ...opts });
      const actions = readOnly ? null : h('div', { class: 'wp-actions' },
        t.status === 'todo' ? [big('Start task', { variant: 'primary', icon: 'play', onClick: () => start(t) }), big('Done', { icon: need > have ? ICON_CAMERA : 'check', onClick: () => finish(t) })] : null,
        t.status === 'in-progress' ? [big('Done', { variant: 'primary', icon: need > have ? ICON_CAMERA : 'check', onClick: () => finish(t) }), big('Progress', { icon: 'edit', onClick: () => progressSheet(t) })] : null,
        t.status === 'blocked' ? big('Resume', { variant: 'primary', icon: 'play', onClick: () => resume(t) }) : null,
        t.status === 'done' ? big('Not done', { variant: 'ghost', icon: 'undo', onClick: () => undo(t) }) : null,
        ['todo', 'in-progress'].includes(t.status) ? big('Blocked', { variant: 'ghost danger', icon: ICON_BLOCK, onClick: () => blockSheet(t) }) : null);
      const toggle = () => { if (open.has(t.id)) open.delete(t.id); else { open.add(t.id); markSeen(t); } draw(); };
      return h('article', { class: ['wp-card', `is-${t.status}`, W.isNew(t) ? 'is-new' : null], dataset: { task: t.id } },
        h('div', { class: 'wp-card-main', role: 'button', tabindex: 0, 'aria-expanded': String(isOpen), onClick: toggle, onKeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggle(); } } },
          h('div', { class: 'wp-card-top' },
            W.isNew(t) ? ui.badge('New', 'accent') : null,
            t.priority === 'high' ? ui.badge('Priority', 'danger') : null,
            t.status === 'done' ? ui.badge(`Done ${ui.fmtTime(t.completedAt)}`, 'success') : t.status !== 'todo' ? ui.statusBadge(t.status) : null,
            need ? h('span', { class: ['wp-photo-flag', have >= need ? 'ok' : null], title: 'Photo evidence required' }, ui.icon(ICON_CAMERA, 16), have >= need ? `${have} photo${have === 1 ? '' : 's'}` : need === 1 ? 'Photo required' : `${need} photos required`) : null),
          h('h3', { class: 'wp-card-title' }, t.title || 'Untitled task'),
          h('div', { class: 'wp-card-meta' }, [job ? job.number : null, t.phaseName || null, t.qty != null ? `${ui.fmtNum(t.qty, t.qty % 1 ? 2 : 0)} ${t.unit || ''}`.trim() : null, t.estHours ? `${t.estHours} h` : null].filter(Boolean).join(' · ')),
          pct != null && t.status !== 'done' ? h('div', { class: 'wp-bar', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Quantity done' }, h('span', { style: { width: `${pct}%` } })) : null,
          openBlock ? h('div', { class: 'wp-blocked-why' }, ui.icon(ICON_BLOCK, 14), ` ${openBlock.reason}${openBlock.note ? `: ${openBlock.note}` : ''}`) : null,
          waiting.length ? h('div', { class: 'wp-waiting muted' }, `Waiting on: ${waiting.map((x) => x.title).join(', ')}`) : null),
        isOpen ? siteCard(job, true) : null,
        isOpen ? h('div', { class: 'wp-card-more' },
          t.description ? h('p', { class: 'wp-desc' }, t.description) : null,
          linkButton(ui, t),
          t.note ? h('p', { class: 'wp-note' }, h('strong', null, 'Note: '), t.note) : null,
          (t.photos || []).length ? photoStrip(ui, t.photos) : null,
          !readOnly && t.status !== 'done' ? h('div', { class: 'row' }, ui.button('Add a photo', { size: 'sm', icon: ICON_CAMERA, onClick: () => addPhoto(t) }), t.status === 'todo' ? ui.button('Log progress', { size: 'sm', icon: 'edit', onClick: () => progressSheet(t) }) : null) : null) : null,
        actions);
    }

    // ---------- sections ----------
    /** "Working on": the job this device is set up for (lib/job-focus.js), as one row, plus its shortcuts. */
    function workingOn() {
      if (!canJobs && !canTime) return null;
      const focus = jobFocus(store, auth);
      const job = focus ? store.get('jobs', focus) : null;
      const row = ui.listRow({ icon: 'briefcase', tone: 'amber', title: job ? jobLabel(job) : 'All jobs', subtitle: job ? 'Plans, materials, logs and time open on this job' : 'Pick a job to set the app up for it',
        onClick: () => openFocusSheet(ctx), label: job ? `Working on ${jobLabel(job)}. Change job` : 'Working on: all jobs. Pick a job', dataset: { workingOn: focus || 'all' },
        swipe: job ? [{ label: 'Clear', icon: 'x', tone: 'neutral', onClick: () => chooseFocus(ctx, '') }] : [] });
      return ui.listGroup({ header: 'Working on', className: 'today-focus' }, row);
    }

    /** Jobs on today's schedule or task list, with directions in one tap. */
    function todaysJobs(todays, jobById) {
      if (!canJobs) return null;
      const day = ui.today();
      const sched = available('schedule') || canJobs ? store.list('schedule', (s) => s.employeeId === empId && s.date === day) : [];
      const ids = [...new Set([...sched.map((s) => s.jobId), ...todays.map((t) => t.jobId)].filter(Boolean))];
      const rows = ids.map((id) => jobById.get(id)).filter(Boolean);
      if (!rows.length) return null;
      return ui.listGroup({ header: "Today's jobs", footer: 'Swipe a job for directions or to work on it.' }, rows.map((j) => {
        const hours = sched.filter((s) => s.jobId === j.id).reduce((n, s) => n + (Number(s.hours) || 0), 0);
        const directions = j.address ? 'https://maps.apple.com/?daddr=' + encodeURIComponent(j.address) : null;
        return ui.listRow({ icon: 'briefcase', tone: 'orange', title: j.title || j.number, subtitle: [j.number, j.address].filter(Boolean).join(' · '), value: hours ? `${ui.fmtNum(hours, hours % 1 ? 1 : 0)} h` : null,
          href: `#/jobs/${encodeURIComponent(j.id)}`,
          swipe: [directions ? { label: 'Directions', icon: 'navigation', tone: 'info', onClick: () => window.open(directions, '_blank', 'noopener') } : null,
            isOpenJob(j) ? { label: 'Work on', icon: 'briefcase', tone: 'accent', onClick: () => chooseFocus(ctx, j.id) } : null] });
      }));
    }

    // Field tickets (r1-get-paid.md 4.1): extra work and T&M signed on site, offline.
    function ticketsBlock(day, jobById) {
      const on = ctx.on ? ctx.on('tickets') : true;
      if (!on || !empId) return null;
      const openShift = store.list('timeEntries', (e) => e.employeeId === empId && !e.clockOut && e.jobId)[0] || null;
      const mineOpen = store.list('fieldTickets', (t) => t.employeeId === empId && (t.status === 'draft' || t.date === day))
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
      const label = (t) => t.number || `T-pending ${String(t.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 4)}`;
      return h('div', { class: 'tk-today', dataset: { ticketsToday: String(mineOpen.length) } }, ui.listGroup({ header: 'Field tickets', footer: mineOpen.length ? null : 'Extra work or T&M today? Write a ticket and get it signed before you leave.' },
        mineOpen.map((t) => ui.listRow({ icon: 'pen', tone: 'purple', title: `${label(t)} · ${t.title || 'Untitled'}`, subtitle: jobById.get(t.jobId)?.number || null, badge: ui.statusBadge(t.status), href: `#/tickets/${t.id}` })),
        ctx.readOnly ? null : ui.listRow({ icon: 'plus', tone: 'purple', title: 'New ticket', href: `#/tickets/new${openShift ? `?jobId=${encodeURIComponent(openShift.jobId)}` : ''}`, dataset: { newTicket: '1' } })));
    }

    /** The home's Quick actions (its own per-device list, shared with the dashboard: wheel scope 'home'). */
    function quick() {
      const prefs = wheelPrefs(auth.current?.()?.id, 'home');
      const pool = [...WHEEL, ...addedShortcuts(prefs)].filter((w) => auth.can(w.perm) && (!ctx.on || ctx.on(hrefModule('#/' + w.go))));
      const items = orderWheelByUse(pool, prefs).filter((w) => w.id !== 'clock' || !canTime).slice(0, 8);
      if (!items.length) return null;
      return h('section', { class: 'ios-group prominent today-quick', 'aria-label': 'Quick actions' }, h('div', { class: 'ios-group-header' }, h('h2', null, 'Quick actions')),
        ui.quickActions(items.map((w) => ({ label: w.label, icon: w.icon, tone: QUICK_TONE[w.id] || 'gray', href: '#/' + w.go, dataset: { quick: w.id } }))));
    }

    function syncNotice() {
      const s = ctx.app?.sync?.status?.();
      const state = fieldSyncStatus(s, { demo: !auth.synced });
      // Fine (or demo) stays quiet; anything that needs attention shows as one row.
      if (!s || ['success', 'neutral'].includes(state.tone)) return null;
      return h('div', { class: `field-sync is-${state.tone}`, role: 'status', 'aria-live': 'polite' },
        h('div', { class: 'grow' }, h('strong', null, state.title), h('div', { class: 'field-status-detail' }, state.detail)),
        ctx.app ? ui.button('Details', { size: 'sm', icon: 'activity', onClick: () => openSyncSheet(ctx.app) }) : null);
    }

    // ---------- views ----------
    function mine() {
      const day = ui.today();
      const all = myTasks();
      const jobById = jobs();
      const todays = W.tasksFor(all, empId, day);
      const carried = W.carriedOver(all, empId, day);
      const upcoming = [...new Set(all.filter((t) => t.date > day && W.isPublished(t)).map((t) => t.date))].sort();
      const next = upcoming[0] || null;
      const nextTasks = next ? W.tasksFor(all, empId, next) : [];
      const done = todays.filter((t) => t.status === 'done').length;
      const hours = todays.reduce((s, t) => s + (Number(t.estHours) || 0), 0);
      const unacked = todays.filter((t) => !t.ackAt && t.status !== 'done');
      const nextLabel = next === W.addDays(day, 1) ? 'Tomorrow' : next ? ui.fmtDate(next, { weekday: 'long', month: 'short', day: 'numeric' }) : 'Tomorrow';
      const { card: status, action } = shiftParts(todays);
      status.classList.add('field-shift');
      const timeline = h('section', { class: 'today-timeline', hidden: true, 'aria-label': 'Your day so far', dataset: { slot: 'day-timeline' } });
      mountDayTimeline(ctx, timeline, day);
      needs.paint();
      return [
        syncNotice(),
        needs.el,
        status,
        // ---- automatic day timeline: filled by js/lib/day-timeline.js renderDayTimeline(ctx, host, { date }) once it exists ----
        timeline,
        workingOn(),
        h('section', { class: 'ios-group prominent today-tasks', 'aria-label': 'Your tasks' },
          h('div', { class: 'ios-group-header' }, h('h2', null, 'Your tasks'),
            todays.length ? h('span', { class: 'today-count num', 'aria-label': `${done} of ${todays.length} done` }, `${done}/${todays.length}`) : null),
          todays.length ? h('div', { class: 'wp-dayhead' },
            h('div', { class: 'wp-dayhead-bar', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemin': 0, 'aria-valuemax': todays.length, 'aria-label': 'Tasks done today' }, h('span', { style: { width: `${todays.length ? (100 * done) / todays.length : 0}%` } })),
            h('span', { class: 'muted' }, `${Math.round(hours * 100) / 100} h planned`)) : null,
          unacked.length && !ctx.readOnly ? h('div', { class: 'wp-ack' },
            h('div', { class: 'grow' }, h('strong', null, "Today's list is ready"), h('div', { class: 'muted' }, `${unacked.length} task${unacked.length === 1 ? '' : 's'}. Tap "Got it" once you've read them.`)),
            ui.button('Got it', { variant: 'primary', size: 'lg', icon: 'check', onClick: () => gotIt(unacked) })) : null,
          carried.length ? [h('h3', { class: 'today-sub' }, 'Still open from earlier'), h('div', { class: 'wp-cards' }, carried.map((t) => card(t, { jobById, all })))] : null,
          todays.length
            ? h('div', { class: 'wp-cards' }, todays.map((t) => card(t, { jobById, all })))
            : h('div', { class: 'ios-list' }, ui.empty({ compact: true, icon: ICON_TODAY, title: 'Nothing on your list today', text: empId ? 'Your foreman publishes the day\'s tasks the evening before or at the morning meeting. They show up here when your device syncs.' : 'Your account is not linked to an employee record yet, so it has no tasks. Ask an owner or admin to link it.' })),
          h('p', { class: 'ios-group-footer field-task-note' }, 'Start task updates progress only. It does not clock you in or out of payroll time.')),
        todaysJobs(todays, jobById),
        ticketsBlock(day, jobById),
        ui.listGroup({ header: nextLabel, className: 'today-next', footer: nextTasks.length ? null : `${nextLabel}'s list isn't out yet.` },
          nextTasks.map((t) => ui.listRow({ icon: ICON_TODAY, tone: 'gray', title: t.title || 'Task', subtitle: [jobById.get(t.jobId)?.number, t.estHours ? `${t.estHours} h` : null].filter(Boolean).join(' · ') || null }))),
        quick(),
        manager && auth.can('dashboard') ? ui.listGroup({ header: 'Office' },
          ui.listRow({ icon: 'home', tone: 'amber', title: 'Company dashboard', subtitle: 'Money, jobs and the crew at a glance', href: '#/dashboard' }),
          auth.can('workplan') ? ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Work plans', href: '#/workplan' }) : null) : null,
        action ? ui.actionBar(action) : null,
      ];
    }

    function crew() {
      const day = ui.today();
      const tomorrow = W.nextWorkDay(day);
      const people = store.list('employees', (e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));
      const tasks = store.list('workTasks', (t) => t.date === day && W.isPublished(t), { omit: ['photos'] });
      const jobById = jobs();
      return [
        h('p', { class: 'muted today-crew-note' }, `Everyone's published tasks for ${ui.fmtDate(day, { weekday: 'long', month: 'short', day: 'numeric' })}.`),
        h('div', { class: 'wp-crew' }, people.map((p) => {
          const mineToday = W.sortTasks(tasks.filter((t) => t.employeeId === p.id));
          const done = mineToday.filter((t) => t.status === 'done').length;
          const blocked = mineToday.filter((t) => t.status === 'blocked').length;
          return h('div', { class: 'card wp-crew-card' },
            h('div', { class: 'row' },
              h('span', { class: 'avatar', style: { background: p.color || '#5f5a51' } }, ui.initials(p.name)),
              h('div', { class: 'grow' }, h('div', { class: 'wp-crew-name' }, p.name), h('div', { class: 'muted wp-small' }, mineToday.length ? `${done}/${mineToday.length} done${blocked ? ` · ${blocked} blocked` : ''}${mineToday.some((t) => t.ackAt) ? ' · got it' : ''}` : 'No tasks today')),
              !ctx.readOnly ? ui.button('', { icon: 'plus', size: 'sm', title: `Add a task for ${p.name}`, onClick: () => quickTaskSheet(ctx, { day, tomorrow, employeeId: p.id }) }) : null),
            mineToday.length ? h('ul', { class: 'wp-mini' }, mineToday.map((t) => h('li', { class: `is-${t.status}` },
              h('span', { class: 'wp-dot', 'aria-hidden': 'true' }), h('span', { class: 'grow' }, t.title), jobById.get(t.jobId) ? h('span', { class: 'muted wp-small' }, jobById.get(t.jobId).number) : null,
              t.status === 'blocked' ? ui.badge('blocked', 'danger') : null))) : null);
        })),
        !ctx.readOnly ? ui.actionBar({ label: 'Add a task', icon: 'plus', onClick: () => quickTaskSheet(ctx, { day, tomorrow }) }) : null,
      ];
    }

    let seg = null;
    const draw = () => {
      const keep = root.closest?.('.main')?.scrollTop;
      const subtitle = ui.fmtDate(ui.today(), { weekday: 'long', month: 'long', day: 'numeric' });
      seg = manager ? ui.segmented([{ id: 'mine', label: 'My day' }, { id: 'crew', label: 'Crew' }], view, (id) => { view = id; draw(); }, { label: 'Whose day', className: 'today-seg' }) : null;
      ui.clear(host).append(ui.page({
        title: view === 'crew' ? "Crew's day" : 'Today',
        subtitle,
        className: 'is-reading',
        trailing: [auth.can('dashboard') ? notifyNavButton(ui) : null, manager && auth.can('workplan') ? ui.navButton({ icon: 'calendar', label: 'Work plans', href: '#/workplan' }) : null].filter(Boolean),
      },
      seg,
      view === 'crew' ? crew() : mine()));
      if (keep != null) { const m = root.closest?.('.main'); if (m) m.scrollTop = keep; }
    };

    root.append(host);
    draw();
    let pending = null;
    const later = () => { clearTimeout(pending); pending = setTimeout(draw, 40); };
    const arrived = new Set();
    let arrivedTimer = null;
    const announce = () => {
      const days = [...arrived].sort();
      arrived.clear();
      const label = (d) => (d === ui.today() ? 'today' : d === W.addDays(ui.today(), 1) ? 'tomorrow' : ui.fmtDate(d, { weekday: 'long' }));
      if (days.length) ui.toast(`Your list for ${days.map(label).join(' and ')} is ready`, 'success', 4500);
    };
    let lastSyncTone = null;
    const offs = [
      store.on('workTasks', (e) => {
        // Tasks reaching my list from the server: a day just published, or one added to a
        // published day (the "new" badge). Drafts never reach a worker's device.
        if (e.remote && e.type === 'add' && e.record?.employeeId === empId && W.isPublished(e.record) && e.record.status !== 'done') {
          if (W.isNew(e.record)) ui.toast(`New task: ${e.record.title}`, 'info', 4000);
          else if (e.record.date >= ui.today()) { arrived.add(e.record.date); clearTimeout(arrivedTimer); arrivedTimer = setTimeout(announce, 300); }
        }
        later();
      }),
      store.on('jobs', later),
      store.on('employees', later),
      store.on('fieldTickets', later),
      store.on('timeEntries', later),
      store.on('schedule', later),
      ...(available('clients') ? [store.on('clients', later)] : []),
      // The sync row only appears when something needs attention; redraw when that changes.
      ctx.app?.onSyncStatus?.((s) => { const t = fieldSyncStatus(s, { demo: !auth.synced }).tone; if (t !== lastSyncTone) { lastSyncTone = t; later(); } }) || (() => {}),
    ];
    const onFocus = () => later();
    addEventListener('ft:jobfocus', onFocus);
    const onHome = (e) => { if ((e.detail?.scope || 'wheel') === 'home') later(); };
    addEventListener('ft:wheel-changed', onHome);
    return () => { needs.destroy(); clearTimeout(pending); clearTimeout(arrivedTimer); offs.forEach((f) => f()); removeEventListener('ft:jobfocus', onFocus); removeEventListener('ft:wheel-changed', onHome); };
  },
};

// ---------- shared with the work-plan screens ----------

/** "Open drawing" / "Open wire run" / an external link, or null. */
export function linkButton(ui, t) {
  const l = t?.link;
  if (!l?.kind) return null;
  if (l.kind === 'drawing' && l.id) return ui.button(l.label || 'Open drawing', { size: 'sm', icon: 'pen', href: `#/drawings/${encodeURIComponent(l.id)}` });
  if (l.kind === 'wireRun' && l.id) return ui.button(l.label || 'Open wire run', { size: 'sm', icon: 'ruler', href: `#/wireruns/${encodeURIComponent(l.id)}` });
  if (l.kind === 'url' && /^https?:\/\//.test(l.url || '')) return ui.h('a', { class: 'btn secondary sm', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, ui.icon('link', 16), ui.h('span', null, l.label || 'Open link'));
  return null;
}

/** Evidence thumbnails; tapping one opens it large (browsers won't open data: URLs in a tab). */
export function photoStrip(ui, photos) {
  const { h } = ui;
  const when = (p) => (p.takenAt ? ui.fmtDateTime(p.takenAt) : '');
  return h('div', { class: 'wp-photos' }, (photos || []).filter((p) => p?.dataUrl).map((p, i) =>
    h('button', { type: 'button', class: 'wp-photo', title: when(p) || `Photo ${i + 1}`, 'aria-label': `Open evidence photo ${i + 1}`,
      onClick: () => ui.openSheet({ title: `Photo ${i + 1}${when(p) ? ` · ${when(p)}` : ''}`, wide: true, body: h('img', { src: p.dataUrl, alt: `Evidence photo ${i + 1}`, class: 'wp-photo-big' }) }) },
    h('img', { src: p.dataUrl, alt: '', loading: 'lazy' }))));
}

/**
 * Open the camera (rear camera on phones and iPads) and return downscaled JPEG photos:
 * [{ id, dataUrl, takenAt, width, height }]. Resolves [] when cancelled. Must be called
 * straight from a tap: the file input needs the user's gesture.
 */
export function capturePhotos(ui, { count = 1 } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    if (count > 1) input.multiple = true;
    input.className = 'wp-file';
    let settled = false;
    const done = async (files) => {
      if (settled) return;
      settled = true;
      input.remove();
      const out = [];
      for (const f of files.slice(0, Math.max(1, count))) {
        try { out.push(await downscalePhoto(f)); } catch (e) { console.error(e); ui.toast(`Couldn't read that photo`, 'error'); }
      }
      resolve(out);
    };
    input.addEventListener('change', () => done([...(input.files || [])]));
    input.addEventListener('cancel', () => done([]));
    document.body.append(input);
    input.click();
  });
}

const approxBytes = (dataUrl) => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

/** Downscale a photo to a JPEG data URL under PHOTO_MAX_BYTES (longest side PHOTO_MAX_SIDE). */
export async function downscalePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let side = W.PHOTO_MAX_SIDE, q = 0.72, out = null, w = 0, hgt = 0;
    for (let i = 0; i < 10; i++) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      w = Math.max(1, Math.round(img.naturalWidth * k));
      hgt = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas');
      c.width = w; c.height = hgt;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, hgt);
      g.drawImage(img, 0, 0, w, hgt);
      out = c.toDataURL('image/jpeg', q);
      if (approxBytes(out) <= W.PHOTO_MAX_BYTES) break;
      if (q > 0.5) q -= 0.1; else side = Math.round(side * 0.8);
    }
    return { id: crypto.randomUUID?.() || `ph-${Date.now().toString(36)}`, dataUrl: out, takenAt: new Date().toISOString(), width: w, height: hgt };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Quick "add a task to someone's list" (My day's crew view, the meeting screen). Without a
 * plan the task goes out at once; on a plan, a published day gets it at once with a "new"
 * badge, and an unpublished day keeps it as a draft until the day is published.
 * @param {{ day: string, tomorrow?: string, employeeId?: string, planId?: string, jobId?: string, onSaved?: Function }} o
 */
export function quickTaskSheet(ctx, { day, tomorrow, employeeId = '', planId = '', jobId = '', onSaved } = {}) {
  const { store, ui, auth } = ctx;
  const people = store.list('employees', (e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const focus = jobFocus(store, auth);
  const jobsList = rankJobs(store.list('jobs', (j) => ['scheduled', 'in-progress', 'on-hold'].includes(j.status) || j.id === jobId || j.id === focus).sort((a, b) => String(a.number).localeCompare(String(b.number))));
  const plans = store.list('workPlans', (p) => p.status !== 'archived');
  const templates = store.list('taskTemplates').sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const defaultPlan = planId || (jobId ? plans.find((p) => p.jobId === jobId)?.id : '') || '';
  ui.formSheet({
    title: 'Add a task',
    submitLabel: 'Add task',
    fields: [
      templates.length ? { label: 'From a template', name: 'templateId', type: 'select', value: '', span: true, rank: 'taskTemplates', options: [{ value: '', label: '— none —' }, ...templates.map((t) => ({ value: t.id, label: t.name || t.title }))] } : null,
      { label: 'Task', name: 'title', required: true, span: true, placeholder: 'e.g. Pull home runs to panel B' },
      { label: 'Who', name: 'employeeId', type: 'select', rank: 'employees', value: employeeId, required: true, options: [{ value: '', label: 'Pick someone' }, ...people.map((p) => ({ value: p.id, label: p.name }))] },
      { label: 'Day', name: 'date', type: 'select', value: day, options: [{ value: day, label: `Today (${ui.fmtDate(day, { weekday: 'short' })})` }, ...(tomorrow ? [{ value: tomorrow, label: `${tomorrow === W.addDays(day, 1) ? 'Tomorrow' : 'Next working day'} (${ui.fmtDate(tomorrow, { weekday: 'short' })})` }] : [])] },
      { label: 'Job', name: 'jobId', type: 'select', value: jobId || store.get('workPlans', defaultPlan)?.jobId || focus || '', options: ui.recordOptions(jobsList, (j) => `${j.number} · ${j.title}`, 'No job') },
      plans.length ? { label: 'Work plan', name: 'planId', type: 'select', value: defaultPlan, options: [{ value: '', label: 'Not on a plan' }, ...plans.map((p) => ({ value: p.id, label: p.name || store.get('jobs', p.jobId)?.title || 'Plan' }))] } : null,
      { label: 'Hours', name: 'estHours', type: 'number', step: '0.25', min: '0', max: '24', value: 1 },
      { label: 'Quantity', name: 'qty', type: 'number', step: 'any', min: '0', value: '' },
      { label: 'Unit', name: 'unit', placeholder: 'boxes, m, runs…', value: '' },
      { label: 'Priority', name: 'priority', type: 'select', value: 'normal', options: W.PRIORITIES.map((p) => ({ value: p, label: p })) },
      { label: 'Needs a photo to finish', name: 'requiresPhoto', type: 'checkbox', value: false, span: true },
      { label: 'Details', name: 'description', type: 'textarea', rows: 2, value: '', span: true },
    ].filter(Boolean),
    onSubmit(v) {
      if (!v.employeeId) { ui.toast('Pick who the task is for', 'error'); return false; }
      const tpl = v.templateId ? store.get('taskTemplates', v.templateId) : null;
      const plan = v.planId ? store.get('workPlans', v.planId) : null;
      const now = new Date().toISOString();
      const by = auth.current().id || null;
      const base = tpl ? W.fromTemplate(tpl) : W.newTask();
      const order = store.count('workTasks', (t) => t.employeeId === v.employeeId && t.date === v.date) + 1;
      const t = store.add('workTasks', {
        ...base,
        title: v.title || base.title, description: v.description || base.description, employeeId: v.employeeId, date: v.date,
        jobId: v.jobId || plan?.jobId || null, planId: plan?.id || null, estHours: Number(v.estHours) || base.estHours || 0,
        qty: v.qty == null ? base.qty : Number(v.qty), unit: v.unit || base.unit, priority: v.priority || 'normal',
        requiresPhoto: v.requiresPhoto || base.requiresPhoto, order, createdBy: by,
        ...W.placement(plan, v.date, { now, by, adHoc: !plan }),
      });
      const who = store.get('employees', v.employeeId)?.name || 'them';
      ui.toast(t.status === 'draft' ? `Added as a draft for ${who}: publish ${ui.fmtDate(v.date, { weekday: 'long' })} to send it` : `Added to ${who}'s list. It shows on their next sync.`, 'success', 3500);
      onSaved?.(t);
    },
  });
}
