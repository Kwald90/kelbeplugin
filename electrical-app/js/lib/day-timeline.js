// "Your day": one worker's day as a timeline of work, drives and supplier stops, with the km of
// each drive and the gaps off the clock (an unpaid lunch at home). Automatic day fills it in by
// itself (lib/auto-day.js); here the worker fixes anything: the job of a part, its times, merging
// it into the part before, or deleting it. Entries made by the phone are marked "auto", and the
// ones the worker changed "edited", for the foreman. Approved or locked entries are not changed here.
//
//   renderDayTimeline(ctx, host, { date: 'YYYY-MM-DD', employeeId?, onDate?(date) })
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

/** Draw the timeline into `host` (cleared first). */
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
  const jobName = (id) => { const j = id ? store.get('jobs', id) : null; return j ? `${j.number} · ${j.title}` : null; };
  const suppliers = new Map(supplierSites(store).map((s) => [s.id, s.name]));
  const supplierName = (id) => suppliers.get(id) || store.get('vendors', id)?.name || 'Supplier';
  const editable = (e) => (e.employeeId === auth.current().id || mgr) && !e.approved && !isLocked(locks, 'timeEntries', e, { zone });
  const jobs = store.list('jobs', (j) => ['lead', 'scheduled', 'in-progress', 'on-hold'].includes(j.status) || entries.some((e) => e.jobId === j.id))
    .sort((a, b) => String(a.number).localeCompare(String(b.number)));
  const edited = (e) => (e.source === 'auto' ? { autoEdited: true } : {});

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

  const what = (e) => (e.supplierId ? `At ${supplierName(e.supplierId)}` : kindOf(e) === 'travel' ? 'Drive' : 'Work');
  const icon = (e) => (e.supplierId ? 'box' : kindOf(e) === 'travel' ? 'truck' : 'wrench');
  const row = (e, i) => {
    const can = editable(e);
    const prev = entries[i - 1];
    const label = `${what(e)} ${ui.fmtTime(e.clockIn)}`;
    const jobSel = can ? h('select', { class: 'input day-job', 'aria-label': `Job for ${label}`, onChange: (ev) => setJob(e, ev.target.value) },
      h('option', { value: '', selected: !e.jobId }, e.autoPending ? 'Goes to your next job' : 'No job'),
      jobs.map((j) => h('option', { value: j.id, selected: j.id === e.jobId }, `${j.number} · ${j.title}`))) : null;
    return h('li', { class: ['day-row', kindOf(e) === 'travel' ? 'travel' : 'work', e.clockOut ? null : 'open', e.autoCheck ? 'check' : null], dataset: { entry: e.id } },
      h('span', { class: 'day-icon', 'aria-hidden': 'true' }, ui.icon(icon(e), 18)),
      h('div', { class: 'day-main' },
        h('div', { class: 'day-head' },
          h('strong', null, what(e)),
          h('span', { class: 'num muted' }, `${ui.fmtTime(e.clockIn)} – ${e.clockOut ? ui.fmtTime(e.clockOut) : 'now'} · ${fmtDuration(entryMinutes(e))}`),
          Number.isFinite(e.distanceM) ? h('span', { class: 'num day-km' }, fmtKm(e.distanceM)) : null,
          e.source === 'auto' ? ui.badge('auto', 'info') : null,
          e.autoEdited ? ui.badge('edited', 'neutral') : null,
          e.approved ? ui.badge('approved', 'success') : null),
        can ? jobSel : h('div', { class: 'muted' }, jobName(e.jobId) || (e.autoPending ? 'Goes to your next job' : 'No job')),
        e.autoCheck === 'no-end' ? h('p', { class: 'day-warn' }, ui.icon('alert', 14), ' The phone never saw you get home. Check when this ended.') : null,
        can ? h('div', { class: 'row day-actions' },
          ui.button('Times', { size: 'sm', variant: 'ghost', icon: 'clock', onClick: () => timesSheet(e) }),
          prev && prev.clockOut === e.clockIn && editable(prev) ? ui.button('Merge with the part before', { size: 'sm', variant: 'ghost', icon: 'chevron-up', onClick: () => merge(e) }) : null,
          e.clockOut ? ui.button('Delete', { size: 'sm', variant: 'ghost danger', icon: 'trash', onClick: () => remove(e) }) : null) : null));
  };
  const gap = (g) => h('li', { class: 'day-row gap' },
    h('span', { class: 'day-icon', 'aria-hidden': 'true' }, ui.icon('home', 18)),
    h('div', { class: 'day-main' }, h('div', { class: 'day-head' }, h('span', { class: 'muted' }, 'Off the clock'),
      h('span', { class: 'num muted' }, `${ui.fmtTime(g.start)} – ${ui.fmtTime(g.end)} · ${fmtDuration((Date.parse(g.end) - Date.parse(g.start)) / MIN)}`))));

  let n = 0;
  ui.clear(host).append(h('section', { class: 'card day-timeline', 'aria-label': 'Your day' },
    h('div', { class: 'row day-top' },
      h('h2', { class: 'grow', style: { margin: 0 } }, 'Your day'),
      onDate ? ui.button('', { size: 'sm', variant: 'ghost', icon: 'chevron-left', title: 'Day before', onClick: () => onDate(shiftDay(day, -1)) }) : null,
      h('span', { class: 'day-date' }, day === ui.today() ? 'Today' : ui.fmtDate(day, { weekday: 'short', month: 'short', day: 'numeric' })),
      onDate && day < ui.today() ? ui.button('', { size: 'sm', variant: 'ghost', icon: 'chevron-right', title: 'Day after', onClick: () => onDate(shiftDay(day, 1)) }) : null),
    entries.length ? h('p', { class: 'muted day-totals', style: { margin: 0 } },
      `Work ${fmtDuration(totals.work)} · Travel ${fmtDuration(totals.travel)}${totals.distanceM ? ` · ${fmtKm(totals.distanceM)}` : ''}`) : null,
    entries.length
      ? h('ol', { class: 'day-list' }, rows.map((r) => (r.type === 'gap' ? gap(r) : row(r.entry, n++))))
      : h('p', { class: 'muted', style: { margin: 0 } }, 'Nothing recorded on this day.')));
  return host;
}
