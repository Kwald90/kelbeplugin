// Automatic day: the worker's phone clocks them in when they leave home on a work day, switches
// between travel and work as they reach and leave job sites and suppliers, and clocks them out when
// they get home. This file is the rules engine (pure: no DOM, no network, no clock of its own) and
// the code that writes its result to the store. lib/shift-tracker.js runs it; lib/auto-day-device.js
// keeps the device-only settings (home, work days); docs/compliance/privacy.md ("Location while
// clocked in") says what is and is not recorded.
//
// Events (from the iOS FishtapeGeofence plugin in "armed" mode, or made from foreground fixes in a
// browser by eventsFromFix), oldest first or in any order:
//   { at, type: 'homeExit'|'homeEnter' }                          never with coordinates
//   { at, type: 'siteEnter'|'siteExit', siteId }                  a job site (siteId = job id)
//   { at, type: 'supplierEnter'|'supplierExit', siteId }          a supplier (siteId = vendor id)
//   { at, type: 'capped' }                                        the phone stopped the day at 18 h
//   odoM (optional, any event): the phone's odometer for the day so far in metres. Only the total
//   is kept; the route never is.
// The older shift-mode events ({ type: 'enter'|'exit', siteId }) count as job-site events.
//
// The rules (decided by the owner, 2026-11):
// - Leaving home inside the work window (default Mon-Fri 05:00-15:00) while off the clock starts
//   paid travel. Outside the window leaving home does nothing.
// - Arriving at a job site (staying at least DWELL minutes) ends the travel and starts work there.
//   The travel is billed to that job. Leaving the site starts travel again.
// - A supplier stop (and the drive to it, and the drive on from it) is billed to the next job
//   arrived at. If the worker gets home first, to the last job they were at today; if there was
//   none yet today, to the next job they reach today; failing that, no job.
//   Except: when the supplier's invoice for that purchase is emailed in and names a job by its PO,
//   the server bills the stop (and its drives) to that job instead (services/supplier-mail.js
//   linkStops, poBillId on the entries), and nothing here moves it again.
// - Arriving home clocks out at the arrival time. The drive home is billed to the last job of the day.
// - A crossing undone within REJOIN minutes (a GPS blip at the edge of a circle) is ignored, and so
//   is a circle entered and left within DWELL minutes (driving past without stopping).
// - A day still open CAP hours after it started is closed at the last thing the phone saw, and
//   marked for the worker to check.

import { clockIn, applySegments, openEntry, costCodeFor } from './clock.js';
import { distanceM, insideSite, leftSite, validLatLng } from './geo.js';

export const AUTO_DEFAULTS = Object.freeze({
  days: [1, 2, 3, 4, 5], // Sunday = 0
  start: '05:00',
  end: '15:00',
  dwellMin: 4,
  rejoinMin: 5,
  capHours: 18,
});

const ms = (iso) => Date.parse(iso);
const iso = (t) => new Date(t).toISOString();
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm, fallback) => { const m = HHMM.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : fallback; };
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** The rule settings with defaults and limits. */
export function autoRules(p = {}) {
  const days = Array.isArray(p.days) ? [...new Set(p.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [...AUTO_DEFAULTS.days];
  return {
    days,
    start: HHMM.test(p.start || '') ? p.start : AUTO_DEFAULTS.start,
    end: HHMM.test(p.end || '') ? p.end : AUTO_DEFAULTS.end,
    dwellMin: num(p.dwellMin, AUTO_DEFAULTS.dwellMin, 0, 60),
    rejoinMin: num(p.rejoinMin, AUTO_DEFAULTS.rejoinMin, 0, 60),
    capHours: num(p.capHours, AUTO_DEFAULTS.capHours, 1, 24),
  };
}

/** Is this moment on a work day, inside the window for starting the day (device local time)? */
export function inWindow(at, p) {
  const r = autoRules(p);
  const d = new Date(at);
  if (Number.isNaN(d.getTime()) || !r.days.includes(d.getDay())) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  const a = minutesOf(r.start, 300);
  const b = minutesOf(r.end, 900);
  return a <= b ? m >= a && m < b : m >= a || m < b; // a window may run past midnight
}

/** Local YYYY-MM-DD of a moment. */
const dayOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---- events ----------------------------------------------------------------------------------

const TYPES = {
  homeExit: ['home', 'exit'], homeEnter: ['home', 'enter'],
  siteEnter: ['job', 'enter'], siteExit: ['job', 'exit'], enter: ['job', 'enter'], exit: ['job', 'exit'],
  supplierEnter: ['supplier', 'enter'], supplierExit: ['supplier', 'exit'],
  capped: [null, 'capped'],
};

/** One event in the engine's shape, or null (unknown type, no time, a site event without a site). */
export function normalizeEvent(e) {
  if (!e || !e.at || !Number.isFinite(ms(e.at)) || !TYPES[e.type]) return null;
  const [place, dir] = TYPES[e.type];
  const siteId = place === 'home' || !place ? null : String(e.siteId || '');
  if (place && place !== 'home' && !siteId) return null;
  const out = { at: iso(ms(e.at)), type: e.type, place, dir, siteId };
  if (Number.isFinite(Number(e.odoM)) && e.odoM !== null && e.odoM !== '') out.odoM = Math.max(0, Number(e.odoM));
  return out;
}

const key = (e) => `${e.place}:${e.siteId || ''}`;

/**
 * Sort, drop blips and drive-bys, and stop at the first event whose meaning is not settled yet.
 * Returns { final, rest }: `final` events are decided; `rest` (from the first undecided one) waits
 * for more events or more time and is passed in again next time.
 *   - an exit undone by an enter of the same place within rejoinMin: both dropped (GPS blip)
 *   - an enter undone by an exit of the same place within dwellMin: both dropped (drove past)
 *   - an exit with no re-enter yet and less than rejoinMin old: undecided
 *   - an enter with no exit yet and less than dwellMin old: undecided
 */
export function settleEvents(events, { now, dwellMin = AUTO_DEFAULTS.dwellMin, rejoinMin = AUTO_DEFAULTS.rejoinMin } = {}) {
  const seen = new Set();
  const ev = (events || []).map(normalizeEvent).filter(Boolean)
    .filter((e) => { const k = `${e.at}|${e.type}|${e.siteId || ''}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => ms(a.at) - ms(b.at));
  const dwell = dwellMin * 60_000;
  const rejoin = rejoinMin * 60_000;
  const t = ms(now);
  const drop = new Set();
  const final = [];
  const next = (i, dir, k) => { for (let j = i + 1; j < ev.length; j++) if (!drop.has(j) && ev[j].dir === dir && key(ev[j]) === k) return j; return -1; };
  for (let i = 0; i < ev.length; i++) {
    if (drop.has(i)) continue;
    const e = ev[i];
    if (e.dir === 'enter' || e.dir === 'exit') {
      const other = e.dir === 'enter' ? 'exit' : 'enter';
      const limit = e.dir === 'enter' ? dwell : rejoin;
      const j = next(i, other, key(e));
      if (j >= 0 && ms(ev[j].at) - ms(e.at) < limit) {
        // The pair cancels out. Its odometer reading is not lost: the next event carries a later one.
        drop.add(j);
        continue;
      }
      if (j < 0 && t - ms(e.at) < limit) return { final, rest: ev.slice(i).filter((_, k) => !drop.has(i + k)) };
    }
    final.push(e);
  }
  return { final, rest: [] };
}

// ---- the plan ----------------------------------------------------------------------------------

/**
 * The engine's view of where the worker's day stands, from the store and the device:
 *   on          clocked in
 *   kind        'work' | 'travel' (the open part)
 *   jobId       the open part's job (null when not known yet, or no job)
 *   supplierId  the open part is a stop at this supplier
 *   pending     the open part's job is decided later (travel or a supplier stop)
 *   fromJobId   travel: the job it left
 *   since       when the open part began
 *   odoSince    the phone's odometer when it began (km for travel)
 *   shiftStart  when this clock-in began (for the cap)
 *   dayStart    the first clock-in of the work day
 *   lastJobId   the last job worked at today
 *   lastSeen    the last moment the phone saw anything today
 *   carry       parts from an earlier clock-in today still wait for a job (no job yet at home time)
 */
export const OFF = Object.freeze({ on: false, kind: null, jobId: null, supplierId: null, pending: false, fromJobId: null, since: null, odoSince: null, shiftStart: null, dayStart: null, lastJobId: null, lastSeen: null, carry: false });

/**
 * Turn events into time segments under the rules above.
 *
 * @param {object[]} events   native or browser events (see the top of this file), any order
 * @param {{ state?: object, now: string|number, rules?: object, odoNow?: number|null }} o
 * @returns {{
 *   segments: { kind: 'work'|'travel', jobId: string|null, supplierId: string|null, pending: boolean, fromJobId: string|null,
 *               start: string, end: string|null, distanceM?: number, startsShift?: boolean, endsShift?: 'home'|'capped', check?: string }[],
 *   resolve: { at: string, jobId: string|null, final?: boolean }[],
 *   state: object, rest: object[], events: object[] }}
 *
 * `segments` start with the open part (when `state.on`): the caller closes or continues its open
 * time entry with it. A segment with `startsShift` begins a new clock-in; one with `endsShift`
 * ends one; the last segment has `end: null` while it is still running. `resolve` says which
 * earlier saved parts waiting for a job (autoPending) now get one: every one that began before
 * `at`, in order; `final` ones keep no job.
 */
export function planAutoDay(events, { state = OFF, now = Date.now(), rules, odoNow = null } = {}) {
  const r = autoRules(rules);
  const nowIso = iso(typeof now === 'number' ? now : ms(now));
  const { final, rest } = settleEvents(events, { now: nowIso, dwellMin: r.dwellMin, rejoinMin: r.rejoinMin });
  const st = { ...OFF, ...state };
  const cap = r.capHours * 3_600_000;
  const segments = [];
  const resolve = [];
  let waiting = []; // segments of this run still waiting for a job
  let cur = st.on && st.since
    ? { kind: st.kind === 'travel' ? 'travel' : 'work', jobId: st.jobId ?? null, supplierId: st.supplierId ?? null, pending: !!st.pending, fromJobId: st.fromJobId ?? null, start: st.since, odo: Number.isFinite(st.odoSince) ? st.odoSince : null, continues: true }
    : null;

  const dist = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round(b - a) : null);
  // A part that would last no time at all is not kept: its place in the store (the saved open
  // entry, or the start of a clock-in) passes to the next part.
  let inherit = null;
  const close = (at, odo, patch = {}) => {
    if (!cur) return null;
    const c = cur;
    cur = null;
    const seg = { kind: c.kind, jobId: c.jobId, supplierId: c.supplierId, pending: c.pending, fromJobId: c.fromJobId, start: c.start, end: at, ...patch };
    if (c.startsShift) seg.startsShift = true;
    if (c.continues) seg.continues = true;
    if (ms(seg.end) <= ms(seg.start)) { inherit = { continues: c.continues, startsShift: c.startsShift, seg }; return null; }
    if (seg.kind === 'travel') { const d = dist(c.odo, odo); if (d != null) seg.distanceM = d; }
    segments.push(seg);
    if (seg.pending) waiting.push(seg);
    return seg;
  };
  const open = (at, odo, fields) => {
    cur = { jobId: null, supplierId: null, pending: false, fromJobId: null, ...fields, start: at, odo: Number.isFinite(odo) ? odo : null };
    if (inherit?.continues) cur.continues = true;
    if (inherit?.startsShift) cur.startsShift = true;
    inherit = null;
  };
  const resolveTo = (jobId, at) => {
    for (const s of waiting) { s.jobId = jobId; s.pending = false; }
    waiting = [];
    resolve.push({ at, jobId });
    st.carry = false;
  };
  const endShift = (at, odo, why) => {
    const last = st.lastJobId;
    let seg = why === 'home' && cur && cur.kind === 'travel' && !cur.supplierId ? close(at, odo, last ? { jobId: last, pending: false } : {}) : close(at, odo);
    // The saved open entry must still be closed, even with no time on it.
    if (!seg && inherit?.continues) { seg = { ...inherit.seg }; segments.push(seg); if (seg.pending) waiting.push(seg); }
    inherit = null;
    if (!seg) {
      // Nothing of this clock-in survives on its own: the part before it ends the shift.
      const prev = segments[segments.length - 1];
      if (prev && !prev.endsShift && st.shiftStart && ms(prev.start) >= ms(st.shiftStart)) seg = prev;
    }
    if (seg) { seg.endsShift = why; if (why === 'capped') seg.check = 'no-end'; }
    // Parts still waiting for a job: the last job of the day, or (none yet) the next one today.
    if (last) resolveTo(last, at);
    else if (waiting.length) st.carry = true;
    Object.assign(st, { on: false, kind: null, jobId: null, supplierId: null, pending: false, fromJobId: null, since: null, odoSince: null, shiftStart: null });
  };
  const arrive = (at, odo, jobId) => {
    if (cur && cur.kind === 'work' && cur.jobId === jobId && !cur.supplierId) return; // already here
    if (cur && cur.kind === 'travel' && !cur.supplierId) close(at, odo, { jobId, pending: false });
    else close(at, odo);
    resolveTo(jobId, at);
    open(at, odo, { kind: 'work', jobId });
    st.lastJobId = jobId;
  };

  for (const e of final) {
    // The cap: a day still open this long after it began ends at the last thing the phone saw.
    if (cur && st.shiftStart && ms(e.at) - ms(st.shiftStart) > cap && e.type !== 'capped') {
      endShift(lastSeenOf(st, cur), null, 'capped');
    }
    if (e.dir === 'capped') {
      if (cur) endShift(ms(e.at) > ms(cur.start) ? e.at : lastSeenOf(st, cur), e.odoM, 'capped');
      continue;
    }
    const odo = e.odoM;
    if (!cur) {
      // Off the clock: only leaving home inside the window means anything.
      if (e.place === 'home' && e.dir === 'exit' && inWindow(e.at, r)) {
        if (!st.dayStart || dayOf(st.dayStart) !== dayOf(e.at)) {
          // A new work day: whatever waited all yesterday for a job keeps none.
          for (const s of waiting) s.pending = false;
          waiting = [];
          if (st.carry) resolve.push({ at: e.at, jobId: null, final: true });
          Object.assign(st, { dayStart: e.at, lastJobId: null, carry: false });
        }
        open(e.at, odo ?? 0, { kind: 'travel', pending: true, startsShift: true });
        Object.assign(st, { on: true, shiftStart: e.at });
        st.lastSeen = e.at;
      }
      continue;
    }
    st.lastSeen = e.at;
    if (e.place === 'home') {
      if (e.dir === 'enter') endShift(e.at, odo, 'home');
      continue; // leaving home while on the clock (a drive past home, a manual clock-in at home): nothing changes
    }
    if (e.place === 'job') {
      if (e.dir === 'enter') arrive(e.at, odo, e.siteId);
      else if (cur.kind === 'work' && cur.jobId === e.siteId && !cur.supplierId) {
        const from = cur.jobId;
        close(e.at, odo);
        open(e.at, odo, { kind: 'travel', pending: true, fromJobId: from });
      }
      continue;
    }
    if (e.place === 'supplier') {
      if (e.dir === 'enter') {
        if (cur.supplierId === e.siteId) continue;
        close(e.at, odo);
        open(e.at, odo, { kind: 'travel', supplierId: e.siteId, pending: true });
      } else if (cur.supplierId === e.siteId) {
        close(e.at, odo);
        open(e.at, odo, { kind: 'travel', pending: true });
      }
    }
  }
  // Still open past the cap with nothing more to come.
  if (cur && st.shiftStart && ms(nowIso) - ms(st.shiftStart) > cap) endShift(lastSeenOf(st, cur), null, 'capped');

  if (cur) {
    const seg = { kind: cur.kind, jobId: cur.jobId, supplierId: cur.supplierId, pending: cur.pending, fromJobId: cur.fromJobId, start: cur.start, end: null };
    if (cur.startsShift) seg.startsShift = true;
    if (cur.continues) seg.continues = true;
    if (cur.kind === 'travel') { const d = dist(cur.odo, odoNow); if (d != null) seg.distanceM = d; }
    segments.push(seg);
    Object.assign(st, { on: true, kind: cur.kind, jobId: cur.jobId, supplierId: cur.supplierId, pending: cur.pending, fromJobId: cur.fromJobId, since: cur.start, odoSince: cur.odo });
  }
  return { segments, resolve, state: st, rest, events: final };
}

function lastSeenOf(st, cur) {
  const a = st.lastSeen && ms(st.lastSeen) > ms(cur.start) ? st.lastSeen : cur.start;
  return a;
}

// ---- applying a plan to the store ------------------------------------------------------------

/** Fields an automatic part carries on its time entry. */
const autoFields = (s) => ({
  autoPending: !!s.pending,
  supplierId: s.supplierId || null,
  ...(Number.isFinite(s.distanceM) ? { distanceM: s.distanceM } : {}),
  ...(s.check ? { autoCheck: s.check } : {}),
});

/**
 * Write a plan to the store for one person: closes or continues their open entry, clocks in and
 * out, makes one entry per part (source 'auto'), and gives waiting parts their job. Returns
 * { open, changed } (the open entry afterwards, and the entries made or changed).
 */
export function applyAutoPlan(store, employeeId, plan, { now = Date.now() } = {}) {
  const changed = [];
  let open = openEntry(store, employeeId);
  const nowIso = iso(typeof now === 'number' ? now : ms(now));
  // Split the segments into clock-ins.
  const shifts = [];
  for (const s of plan.segments || []) {
    if (s.startsShift || !shifts.length) shifts.push([]);
    shifts[shifts.length - 1].push(s);
  }
  for (const segs of shifts) {
    const first = segs[0];
    let base;
    if (first.startsShift) {
      if (open) continue; // clocked in by hand meanwhile: the hand wins
      base = clockIn(store, { employeeId, kind: first.kind, jobId: first.jobId, at: first.start, source: 'auto', locStatus: 'auto' });
      if (!base) continue;
      store.update('timeEntries', base.id, autoFields(first), { silent: true });
    } else {
      if (!open) continue; // clocked out by hand meanwhile
      base = open;
    }
    const last = segs[segs.length - 1];
    const keepOpen = last.end == null;
    const withEnds = segs.map((s) => ({ ...s, end: s.end || nowIso, fields: autoFields(s), source: 'auto' }));
    // Nothing but the open entry still running: just keep its fields current (km so far, the job once known).
    if (withEnds.length === 1 && keepOpen && !first.startsShift) {
      const patch = { ...autoFields(first) };
      if (first.jobId !== (base.jobId ?? null)) { patch.jobId = first.jobId; patch.costCodeId = costCodeFor(store, first.jobId); }
      if (!sameFields(store.get('timeEntries', base.id), patch)) { store.update('timeEntries', base.id, patch, { silent: true }); changed.push(base.id); }
      open = store.get('timeEntries', base.id);
      continue;
    }
    const before = new Set(store.list('timeEntries', (t) => t.employeeId === employeeId).map((t) => t.id));
    const res = applySegments(store, store.get('timeEntries', base.id), withEnds, { keepOpen });
    changed.push(base.id, ...store.list('timeEntries', (t) => t.employeeId === employeeId && !before.has(t.id)).map((t) => t.id));
    open = keepOpen ? res : null;
  }
  // Earlier parts that were waiting for a job. A stop a supplier's emailed invoice already billed to
  // its PO's job (poBillId, set by the server) keeps that job.
  for (const r of plan.resolve || []) {
    const waiting = store.list('timeEntries', (t) => t.employeeId === employeeId && t.autoPending && !t.poBillId && t.clockIn && ms(t.clockIn) < ms(r.at));
    for (const t of waiting) {
      const patch = r.final || !r.jobId ? { autoPending: false } : { autoPending: false, jobId: r.jobId, costCodeId: costCodeFor(store, r.jobId) };
      store.update('timeEntries', t.id, patch, { silent: true });
      changed.push(t.id);
    }
  }
  return { open: open ? store.get('timeEntries', open.id) : null, changed: [...new Set(changed)] };
}

const sameFields = (e, patch) => !!e && Object.entries(patch).every(([k, v]) => (e[k] ?? null) === (v ?? null));

/**
 * The engine's state from the store (the open entry, today's entries) and what the device keeps
 * between runs (`local`: dayStart, lastJobId, lastSeen, carry, odo { entryId, odoSince }).
 */
export function stateFromStore(store, employeeId, local = {}, { now = Date.now() } = {}) {
  const open = openEntry(store, employeeId);
  const today = dayOf(typeof now === 'number' ? now : ms(now));
  const sameDay = local.dayStart && dayOf(local.dayStart) === today;
  const mine = store.list('timeEntries', (t) => t.employeeId === employeeId && t.clockIn && t.kind !== 'correction' && dayOf(t.clockIn) === today)
    .sort((a, b) => ms(a.clockIn) - ms(b.clockIn));
  const lastWork = [...mine].reverse().find((t) => t.kind !== 'travel' && t.jobId);
  const st = {
    ...OFF,
    dayStart: sameDay ? local.dayStart : (mine[0]?.clockIn || null),
    lastJobId: lastWork?.jobId || (sameDay ? local.lastJobId || null : null),
    lastSeen: sameDay ? local.lastSeen || null : null,
    carry: mine.some((t) => t.autoPending && t.clockOut),
  };
  if (!open) return st;
  // The start of this clock-in: back through entries that run on from each other.
  let shiftStart = open.clockIn;
  for (let i = mine.length - 1; i >= 0; i--) { const t = mine[i]; if (t.id !== open.id && t.clockOut && t.clockOut === shiftStart) shiftStart = t.clockIn; }
  return {
    ...st, on: true, kind: open.kind === 'travel' ? 'travel' : 'work', jobId: open.jobId || null, supplierId: open.supplierId || null,
    pending: !!open.autoPending, fromJobId: open.travelFromJobId || null, since: open.clockIn,
    odoSince: local.odo?.entryId === open.id && Number.isFinite(local.odo.odoSince) ? local.odo.odoSince : null,
    shiftStart: local.shiftStart && local.odo?.entryId === open.id ? local.shiftStart : shiftStart,
  };
}

/** What the device keeps between runs, from the engine's state after a run. */
export function localFromState(st, openId) {
  return {
    dayStart: st.dayStart || null, lastJobId: st.lastJobId || null, lastSeen: st.lastSeen || null, carry: !!st.carry,
    shiftStart: st.on ? st.shiftStart || null : null,
    odo: st.on && openId && Number.isFinite(st.odoSince) ? { entryId: openId, odoSince: st.odoSince } : null,
  };
}

// ---- the browser: events from foreground fixes ---------------------------------------------------

/**
 * Places for the browser and the phone: home (device only), job sites and suppliers, each
 * { key, place: 'home'|'job'|'supplier', id, lat, lng, radiusM }.
 */
export function placesFor({ home, sites = [], suppliers = [] } = {}) {
  const out = [];
  if (validLatLng(home)) out.push({ key: 'home', place: 'home', id: null, lat: home.lat, lng: home.lng, radiusM: Number(home.radiusM) || 150 });
  for (const s of sites) if (validLatLng(s)) out.push({ key: `job:${s.id}`, place: 'job', id: s.id, lat: s.lat, lng: s.lng, radiusM: s.radiusM });
  for (const s of suppliers) if (validLatLng(s)) out.push({ key: `supplier:${s.id}`, place: 'supplier', id: s.id, lat: s.lat, lng: s.lng, radiusM: s.radiusM });
  return out;
}

const EVENT_TYPE = { home: ['homeEnter', 'homeExit'], job: ['siteEnter', 'siteExit'], supplier: ['supplierEnter', 'supplierExit'] };

/**
 * A browser fix as crossing events, given where the last fix was (`where`: a place key, null for
 * "outside every place", or undefined when not known yet). Returns { events, where }. The first
 * look (where undefined) only says where they are: being inside home when the app opens is not an
 * arrival home (it would cancel the departure a minute later as a drive-by). The fix itself is not
 * returned or kept: only that a circle was crossed, and never the coordinates of home.
 */
export function eventsFromFix(fix, where, places, { homeOnly = false } = {}) {
  if (!validLatLng(fix) || Number(fix.accuracyM) > 500) return { events: [], where };
  const list = homeOnly ? places.filter((p) => p.place === 'home') : places;
  if (where === undefined) {
    const inside = list.filter((p) => insideSite(fix, p)).sort((a, b) => distanceM(fix, a) - distanceM(fix, b))[0];
    return { events: [], where: inside ? inside.key : null };
  }
  const at = fix.at || new Date().toISOString();
  const events = [];
  const prev = where ? list.find((p) => p.key === where) : null;
  let nowWhere = where;
  if (prev && leftSite(fix, prev)) {
    events.push(ev(prev, 'exit', at));
    nowWhere = null;
  }
  if (!nowWhere || !prev) {
    const inside = list.filter((p) => insideSite(fix, p)).sort((a, b) => distanceM(fix, a) - distanceM(fix, b))[0];
    if (inside && inside.key !== where) { events.push(ev(inside, 'enter', at)); nowWhere = inside.key; }
    else if (!inside) nowWhere = prev && !leftSite(fix, prev) ? where : null;
  }
  return { events, where: nowWhere };
}
const ev = (p, dir, at) => {
  const [enter, exit] = EVENT_TYPE[p.place];
  return p.place === 'home' ? { at, type: dir === 'enter' ? enter : exit } : { at, type: dir === 'enter' ? enter : exit, siteId: p.id };
};

/** Is a fix close enough to home that it must not be kept anywhere? */
export function nearHome(fix, home) {
  if (!validLatLng(fix) || !validLatLng(home)) return false;
  return distanceM(fix, home) <= Math.max(300, 2 * (Number(home.radiusM) || 150)) + Math.min(Number(fix.accuracyM) || 0, 500);
}

// ---- words ---------------------------------------------------------------------------------------

/** "Left home 7:12 · travelling, clocked in" and the like, for the latest change in a plan. */
export function describeChange(seg, { jobLabel = (id) => id || 'no job', supplierName = (id) => id || 'a supplier', fmtTime = (t) => t } = {}) {
  if (!seg) return '';
  if (seg.endsShift === 'home') return `Home ${fmtTime(seg.end)} · clocked out`;
  if (seg.endsShift === 'capped') return `Day closed after ${AUTO_DEFAULTS.capHours} hours · check the end of your day`;
  if (seg.startsShift && seg.kind === 'travel' && !seg.supplierId) return `Left home ${fmtTime(seg.start)} · travelling, clocked in`;
  if (seg.supplierId) return `At ${supplierName(seg.supplierId)} ${fmtTime(seg.start)} · the time goes to your next job`;
  if (seg.kind === 'work') return `Arrived at ${jobLabel(seg.jobId)} ${fmtTime(seg.start)} · working`;
  return `Left ${seg.fromJobId ? jobLabel(seg.fromJobId) : 'there'} ${fmtTime(seg.start)} · travelling`;
}
