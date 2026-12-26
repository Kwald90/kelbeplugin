// "Your day": one worker's day as a vertical timeline of drives (with km), supplier stops, work at
// job sites and the unpaid gaps off the clock (a lunch at home). Automatic day fills it in by itself
// (lib/auto-day.js); here the worker fixes anything. Tap a part: a sheet shows its job, times, km and
// who recorded it, and lets the worker change the job (a picker sheet), change the times (the touching
// part moves too), merge it into the part before, or delete it. Entries made by the phone are marked
// "auto", and the ones the worker changed "edited", for the foreman. Approved or locked entries show
// the same sheet read-only. The time clock (#/time) and Today both draw it.
//
//   renderDayTimeline(ctx, host, { date: 'YYYY-MM-DD', employeeId?, onDate?(date) })
//   pickJobSheet(ctx, { title, jobs, current, allowNone, noneLabel, suggested }) -> Promise<id | '' | null>
import { entryMinutes, kindOf, isCorrection } from './timesheet.js';
import { costCodeFor } from './clock.js';
import { locksFrom, isLocked, zoneFor } from './closing.js';
import { supplierSites } from './auto-day-device.js';

const MIN = 60_000;
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const shiftDay = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return localDay(d); };

/** "45 min", "2 h 05 min". */
export function fmtDuration(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
}
/** "18.4 km" (one decimal under 100 km). */
export const fmtKm = (m) => (Number.isFinite(Number(m)) && m !== null ? `${(Number(m) / 1000).toFixed(Number(m) < 100_000 ? 1 : 0)} km` : '');

/**
 * The day's parts and the gaps between them, oldest first:
 * [{ type: 'entry', entry } | { type: 'gap', start, end }]. Pure.
 */
export function dayRows(entries, date) {
  const list = (entries || []).filter((t) => t.clockIn && !isCorrection(t) && localDay(t.clockIn) === date).sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  const rows = [];
  list.forEach((e, i) => {
    const prev = list[i - 1];
    if (prev?.clockOut && Date.parse(e.clockIn) - Date.parse(prev.clockOut) >= MIN) rows.push({ type: 'gap', start: prev.clockOut, end: e.clockIn });
    rows.push({ type: 'entry', entry: e });
  });
  return rows;
}

/** Work and travel minutes and km of a day's entries. Pure. */
export function dayTotals(entries, now = Date.now()) {
  const t = { work: 0, travel: 0, distanceM: 0, auto: 0 };
  for (const e of entries) {
    t[kindOf(e)] += entryMinutes(e, now);
    if (Number.isFinite(e.distanceM)) t.distanceM += e.distanceM;
    if (e.source === 'auto') t.auto++;
  }
  return t;
}

/**
 * New clock-in/out times for an entry, moving the neighbour it touches so nothing overlaps and no
 * gap opens. Returns { patches: [[id, patch]] } or { error }. Pure.
 */
export function retime(entries, id, { clockIn, clockOut }) {
  const list = [...entries].sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  const i = list.findIndex((e) => e.id === id);
  if (i < 0) return { error: 'That entry is gone.' };
  const e = list[i];
  const prev = list[i - 1];
  const next = list[i + 1];
  const start = Date.parse(clockIn);
  const end = clockOut ? Date.parse(clockOut) : null;
  if (!Number.isFinite(start)) return { error: 'Pick a start time.' };
  if (!e.clockOut && clockOut) return { error: 'This part is still running: clock out on the clock to end it.' };
  if (end != null && end <= start) return { error: 'The end must be after the start.' };
  const patches = [[e.id, { clockIn: new Date(start).toISOString(), ...(end != null ? { clockOut: new Date(end).toISOString() } : {}) }]];
  if (prev) {
    const touching = prev.clockOut === e.clockIn;
    if (touching) {
      if (start <= Date.parse(prev.clockIn)) return { error: 'That start is before the part before it begins.' };
      patches.push([prev.id, { clockOut: new Date(start).toISOString() }]);
    } else if (prev.clockOut && start < Date.parse(prev.clockOut)) return { error: 'That start overlaps the part before it.' };
  }
  if (next && end != null) {
    const touching = next.clockIn === e.clockOut;
    if (touching) {
      if (next.clockOut && end >= Date.parse(next.clockOut)) return { error: 'That end is after the next part ends.' };
      patches.push([next.id, { clockIn: new Date(end).toISOString() }]);
    } else if (end > Date.parse(next.clockIn)) return { error: 'That end overlaps the next part.' };
  }
  return { patches };
}

/** The entry `id` merged into the one before it (they must touch). Returns { keep, patch, remove } or { error }. Pure. */
export function mergeIntoPrevious(entries, id) {
  const list = [...entries].sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  const i = list.findIndex((e) => e.id === id);
  const e = list[i];
  const prev = list[i - 1];
  if (!e || !prev) return { error: 'There is no part before this one.' };
  if (prev.clockOut !== e.clockIn) return { error: 'Only parts that run on from each other can be merged.' };
  const km = [prev.distanceM, e.distanceM].filter((x) => Number.isFinite(x));
  return {
    keep: prev.id, remove: e.id,
    patch: {
      clockOut: e.clockOut || null, breakMins: (Number(prev.breakMins) || 0) + (Number(e.breakMins) || 0), breakStart: e.breakStart || null,
      ...(km.length ? { distanceM: km.reduce((a, b) => a + b, 0) } : {}),
      ...(prev.source === 'auto' ? { autoEdited: true } : {}),
    },
  };
}

/**
 * Pick a job in a sheet: a search field when the list is long, the place the phone says you are on
 * top, then the jobs (most-used first, as the caller ranked them). Resolves to a job id, '' for
 * "no job", or null when closed without a choice. Rows carry data-pick="<id>".
 */
export function pickJobSheet(ctx, { title = 'Pick a job', subtitle, jobs = [], current = null, allowNone = true, noneLabel = 'No job', noneSub = null, also = null, suggested = null } = {}) {
  const { ui } = ctx;
  const { h } = ui;
  return new Promise((resolve) => {
    let picked = null;
    const list = h('div', { class: 'clk-pick' });
    const label = (j) => [j.number, j.title].filter(Boolean).join(' · ');
    const check = (id) => (current === id ? ui.icon('check', 18) : null);
    const done = (id) => { picked = id; ui.haptic('selection'); sheet.close(); };
    const row = (j, sub) => ui.listRow({ icon: 'briefcase', tone: 'orange', title: label(j), subtitle: sub || j.address || null, onClick: () => done(j.id), accessory: check(j.id), chevron: false, dataset: { pick: j.id } });
    const here = suggested?.jobId ? jobs.find((j) => j.id === suggested.jobId) : null;
    const paint = (q = '') => {
      const n = q.trim().toLowerCase();
      const rows = jobs.filter((j) => j.id !== here?.id || n).filter((j) => !n || `${label(j)} ${j.address || ''}`.toLowerCase().includes(n));
      h(ui.clear(list), null,
        here && !n ? ui.listGroup({ header: 'Where you are' }, row(here, suggested.text || 'You are at this job site')) : null,
        ui.listGroup({ header: here && !n ? 'Other jobs' : null },
          allowNone && !n ? ui.listRow({ icon: 'x', tone: 'gray', title: noneLabel, subtitle: noneSub, onClick: () => done(''), accessory: check(''), chevron: false, dataset: { pick: '' } }) : null,
          !n ? [also].flat().filter(Boolean).map((a) => ui.listRow({ icon: a.icon || 'box', tone: a.tone || 'gray', title: a.title, subtitle: a.subtitle || null, onClick: () => done(a.id), accessory: check(a.id), chevron: false, dataset: { pick: a.id } })) : null,
          rows.map((j) => row(j)),
          !rows.length && n ? ui.listRow({ title: 'No open job matches', subtitle: 'Try a job number, name or street' }) : null));
    };
    paint();
    const long = jobs.length > 6;
    const sheet = ui.openSheet({
      title, subtitle, detent: long ? 'large' : undefined,
      body: h('div', { class: 'stack' }, long ? ui.searchField({ placeholder: 'Find a job', onInput: paint }) : null, list),
      initialFocus: long ? 'input[type=search]' : null,
      onClose: () => resolve(picked),
    });
  });
}

/** Draw the timeline into `host` (cleared first). On Today (no `onDate`) an empty day hides the host. */
export function renderDayTimeline(ctx, host, { date, employeeId, onDate } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const emp = employeeId || auth.current().id;
  const day = date || ui.today();
  const mgr = auth.isManager?.() || false;
  const zone = zoneFor(store.settings()?.company?.province);
  const locks = locksFrom(store.settings(), store.list('payrollRuns'));
  const mine = () => store.list('timeEntries', (t) => t.employeeId === emp && t.clockIn && !isCorrection(t));
  const rows = dayRows(mine(), day);
  const entries = rows.filter((r) => r.type === 'entry').map((r) => r.entry);
  const totals = dayTotals(entries);
  const job = (id) => (id ? store.get('jobs', id) : null);
  const jobName = (id) => { const j = job(id); return j ? `${j.number} · ${j.title}` : null; };
  const suppliers = new Map(supplierSites(store).map((s) => [s.id, s.name]));
  const supplierName = (id) => suppliers.get(id) || store.get('vendors', id)?.name || 'Supplier';
  const editable = (e) => (e.employeeId === auth.current().id || mgr) && !e.approved && !isLocked(locks, 'timeEntries', e, { zone });
  const jobs = store.list('jobs', (j) => ['lead', 'scheduled', 'in-progress', 'on-hold'].includes(j.status) || entries.some((e) => e.jobId === j.id))
    .sort((a, b) => String(a.number).localeCompare(String(b.number)));
  const edited = (e) => (e.source === 'auto' ? { autoEdited: true } : {});
  const dayLabel = day === ui.today() ? 'Today' : ui.fmtDate(day, { weekday: 'short', month: 'short', day: 'numeric' });

  const setJob = (e, jobId) => {
    store.update('timeEntries', e.id, { jobId: jobId || null, costCodeId: costCodeFor(store, jobId || null), autoPending: false, ...edited(e) }, { summary: 'changed the job in Your day' });
    ui.toast(jobId ? `Now on ${jobName(jobId)}` : 'No job', 'success');
  };
  const timesSheet = (e) => ui.formSheet({
    title: e.autoCheck === 'no-end' ? 'When did you finish?' : 'Change the times', submitLabel: 'Save',
    fields: [
      { label: 'Start', name: 'clockIn', type: 'datetime-local', value: toLocalInput(e.clockIn), required: true },
      e.clockOut ? { label: 'End', name: 'clockOut', type: 'datetime-local', value: toLocalInput(e.clockOut), required: true } : null,
    ].filter(Boolean),
    extra: h('p', { class: 'muted loc-small', style: { margin: 0 } }, 'The part before or after moves with it, so nothing overlaps and no time goes missing.'),
    onSubmit(v) {
      const r = retime(mine(), e.id, { clockIn: new Date(v.clockIn).toISOString(), clockOut: v.clockOut ? new Date(v.clockOut).toISOString() : null });
      if (r.error) { ui.toast(r.error, 'error', 4000); return false; }
      for (const [id, patch] of r.patches) {
        const cur = store.get('timeEntries', id);
        store.update('timeEntries', id, { ...patch, ...edited(cur), ...(id === e.id ? { autoCheck: null } : {}) }, { summary: 'changed times in Your day' });
      }
      ui.toast('Times changed', 'success');
    },
  });
  const merge = (e) => {
    const r = mergeIntoPrevious(mine(), e.id);
    if (r.error) { ui.toast(r.error, 'error'); return; }
    store.remove('timeEntries', r.remove);
    store.update('timeEntries', r.keep, r.patch, { summary: 'merged parts in Your day' });
    ui.toast('Merged', 'success');
  };
  const remove = async (e) => {
    const ok = await ui.confirmDialog(`Delete ${ui.fmtTime(e.clockIn)} – ${ui.fmtTime(e.clockOut)}? That time will not be paid.`, { title: 'Delete this part?', okLabel: 'Delete' });
    if (!ok) return;
    store.remove('timeEntries', e.id);
    ui.toast('Deleted', 'success');
  };

  // What a part is, in words and as a coloured node on the line.
  const what = (e) => (e.supplierId ? `At ${supplierName(e.supplierId)}` : kindOf(e) === 'travel' ? 'Drive' : 'Work');
  const look = (e) => (e.supplierId ? { icon: 'box', tone: 'purple' } : kindOf(e) === 'travel' ? { icon: 'truck', tone: 'blue' } : { icon: 'wrench', tone: 'green' });
  const span = (e) => `${ui.fmtTime(e.clockIn)} – ${e.clockOut ? ui.fmtTime(e.clockOut) : 'now'}`;
  const forJob = (e) => {
    const j = job(e.jobId);
    if (j) return e.supplierId ? `For ${j.number} · ${j.title}` : j.title;
    return e.autoPending ? 'Goes to your next job' : 'No job';
  };
  const title = (e) => {
    const j = job(e.jobId);
    if (e.supplierId) return what(e);
    if (kindOf(e) === 'travel') return j ? `Drive to ${j.number}` : e.autoPending ? 'Drive to your next job' : 'Drive';
    return j ? `Work at ${j.number}` : 'Work';
  };
  const tags = (e) => [
    Number.isFinite(e.distanceM) ? h('span', { class: 'day-km num' }, fmtKm(e.distanceM)) : null,
    e.source === 'auto' ? ui.badge('auto', 'info') : null,
    e.autoEdited ? ui.badge('edited', 'neutral') : null,
    e.approved ? ui.badge('approved', 'success') : null,
    e.autoCheck === 'no-end' ? ui.badge('check the end', 'warning') : null,
  ].filter(Boolean);

  /** One part, in a sheet: its facts and, when it can change, the ways to fix it. */
  const partSheet = (e, i) => {
    const can = editable(e);
    const prev = entries[i - 1];
    const canMerge = can && prev && prev.clockOut === e.clockIn && editable(prev);
    const j = job(e.jobId);
    const recorded = e.source === 'auto' ? (e.autoEdited ? 'Your phone · you changed it' : 'Your phone (Automatic day)') : 'Clocked by hand';
    const why = e.approved ? 'Approved: ask the office if something is wrong.' : can ? null : 'Locked for payroll: ask the office to add a correction.';
    const s = ui.openSheet({
      title: what(e), subtitle: `${dayLabel} · ${span(e)} · ${fmtDuration(entryMinutes(e))}`,
      body: h('div', { class: 'stack day-sheet' },
        e.autoCheck === 'no-end' ? h('p', { class: 'day-warn' }, ui.icon('alert', 16), h('span', null, 'The phone never saw you get home. Check when this part ended.')) : null,
        ui.listGroup({ footer: why },
          ui.listRow({ icon: 'briefcase', tone: 'orange', title: e.supplierId ? 'Billed to' : 'Job', value: j ? j.number : e.autoPending ? 'Next job' : 'None', subtitle: j ? j.title : e.autoPending ? 'Goes to the next job you reach' : null,
            onClick: can ? async () => {
              s.close();
              const id = await pickJobSheet(ctx, { title: e.supplierId ? 'Bill this stop to' : kindOf(e) === 'travel' ? 'Bill this drive to' : 'Which job?', jobs, current: e.jobId || '', noneLabel: e.autoPending ? 'Goes to your next job' : 'No job' });
              if (id != null && id !== (e.jobId || '')) setJob(e, id);
            } : null, dataset: { partAction: 'job' } }),
          ui.listRow({ icon: 'clock', tone: 'blue', title: 'Times', subtitle: `${span(e)} · ${fmtDuration(entryMinutes(e))}`, value: can ? 'Change' : null, onClick: can ? () => { s.close(); timesSheet(e); } : null, dataset: { partAction: 'times' } }),
          Number.isFinite(e.distanceM) ? ui.listRow({ icon: 'navigation', tone: 'teal', title: 'Distance', value: fmtKm(e.distanceM) }) : null,
          Number(e.breakMins) ? ui.listRow({ icon: 'coffee', tone: 'gray', title: 'Break', value: fmtDuration(e.breakMins) }) : null,
          ui.listRow({ icon: e.source === 'auto' ? 'zap' : 'user', tone: e.source === 'auto' ? 'amber' : 'gray', title: 'Recorded by', subtitle: recorded }),
          e.approved ? ui.listRow({ icon: 'check', tone: 'green', title: 'Approved', value: e.approvedAt ? ui.fmtDate(e.approvedAt, { month: 'short', day: 'numeric' }) : null }) : null),
        canMerge || (can && e.clockOut) ? ui.listGroup({ footer: canMerge ? `Merging joins it to the ${what(prev).toLowerCase()} from ${ui.fmtTime(prev.clockIn)}, as one part.` : null },
          canMerge ? ui.listRow({ icon: 'chevron-up', tone: 'gray', title: 'Merge with the part before', onClick: () => { s.close(); merge(e); }, chevron: false, dataset: { partAction: 'merge' } }) : null,
          can && e.clockOut ? ui.listRow({ title: 'Delete this part', danger: true, onClick: () => { s.close(); remove(e); }, dataset: { partAction: 'delete' } }) : null) : null),
    });
  };

  const part = (e, i) => {
    const { icon, tone } = look(e);
    const t = tags(e);
    return h('li', { class: ['day-row', kindOf(e) === 'travel' ? 'travel' : 'work', e.supplierId ? 'supplier' : null, e.clockOut ? null : 'open', e.autoCheck ? 'check' : null], dataset: { entry: e.id } },
      h('button', { type: 'button', class: 'day-part', onClick: () => partSheet(e, i) },
        h('span', { class: ['day-node', `tone-${tone}`], 'aria-hidden': 'true' }, ui.icon(icon, 16)),
        h('span', { class: 'day-main' },
          h('span', { class: 'day-title' }, title(e)),
          h('span', { class: 'day-sub num' }, span(e)),
          h('span', { class: 'day-job' }, forJob(e)),
          t.length ? h('span', { class: 'day-tags' }, t) : null),
        h('span', { class: 'day-value num' }, e.clockOut ? fmtDuration(entryMinutes(e)) : h('span', { class: 'day-now' }, 'now')),
        h('span', { class: 'day-chev', 'aria-hidden': 'true' }, ui.icon('chevron-right', 16))));
  };
  const gap = (g) => h('li', { class: 'day-row gap' },
    h('div', { class: 'day-part' },
      h('span', { class: 'day-node', 'aria-hidden': 'true' }, ui.icon('home', 14)),
      h('span', { class: 'day-main' },
        h('span', { class: 'day-title' }, 'Off the clock'),
        h('span', { class: 'day-sub' }, `${ui.fmtTime(g.start)} – ${ui.fmtTime(g.end)} · unpaid`)),
      h('span', { class: 'day-value num' }, fmtDuration((Date.parse(g.end) - Date.parse(g.start)) / MIN))));
  const last = entries.at(-1);
  const end = last ? h('li', { class: 'day-end', 'aria-hidden': 'true' },
    h('span', { class: 'day-end-dot' }), h('span', null, last.clockOut ? `Clocked out ${ui.fmtTime(last.clockOut)}` : 'Still on the clock')) : null;

  const nav = onDate ? h('div', { class: 'day-nav' },
    ui.button('', { size: 'sm', variant: 'ghost', icon: 'chevron-left', title: 'Day before', onClick: () => onDate(shiftDay(day, -1)) }),
    h('span', { class: 'day-date' }, dayLabel),
    ui.button('', { size: 'sm', variant: 'ghost', icon: 'chevron-right', title: 'Day after', disabled: day >= ui.today(), onClick: () => onDate(shiftDay(day, 1)) })) : null;
  const stat = (label, value, cls) => h('div', { class: ['day-stat', cls] }, h('span', { class: 'day-stat-label' }, label), h('span', { class: 'day-stat-value num' }, value));

  if (!entries.length && !onDate) { ui.clear(host).hidden = true; return host; }
  let n = 0;
  host.hidden = false;
  ui.clear(host).append(h('section', { class: 'ios-group prominent day-timeline', 'aria-label': 'Your day' },
    h('div', { class: 'ios-group-header day-top' }, h('h2', null, 'Your day'), nav),
    h('div', { class: 'ios-list day-card' },
      entries.length ? h('div', { class: 'day-totals', role: 'group', 'aria-label': 'Totals for the day' },
        stat('Work', fmtDuration(totals.work), 'work'),
        stat('Travel', fmtDuration(totals.travel), 'travel'),
        stat('Driven', totals.distanceM ? fmtKm(totals.distanceM) : '—', 'km')) : null,
      entries.length
        ? h('ol', { class: 'day-list' }, rows.map((r) => (r.type === 'gap' ? gap(r) : part(r.entry, n++))), end)
        : h('p', { class: 'day-empty' }, day === ui.today() ? 'Nothing recorded today. Your drives, stops and work show here as the day goes.' : `Nothing recorded on ${dayLabel}.`)),
    entries.some(editable) ? h('p', { class: 'ios-group-footer' }, 'Tap a part to change its job or times, merge it with the part before, or delete it.') : null));
  return host;
}
