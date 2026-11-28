// Automatic day (js/lib/auto-day.js): the rules engine that turns the phone's crossings (home, job
// sites, suppliers) and its odometer into work and travel, and the code that writes them to the
// store. Times are device-local (the engine's work window is local time), on Monday 2026-11-30.
// Run: node --test electrical-app/tests/*.test.mjs
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/lib/auto-day.js';
import { store } from '../js/store.js';
import * as C from '../js/lib/clock.js';

/** Monday 30 Nov 2026 (+ d days) at h:m, local time, as ISO. */
const T = (h, m = 0, d = 0) => new Date(2026, 10, 30 + d, h, m).toISOString();
const hm = (iso) => { const x = new Date(iso); return `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
const ev = (type, h, m, extra = {}) => ({ type, at: T(h, m, extra.d || 0), ...extra });
const home = (dir, h, m, odoM, d) => ev(dir === 'out' ? 'homeExit' : 'homeEnter', h, m, { odoM, d });
const site = (dir, id, h, m, odoM, d) => ev(dir === 'in' ? 'siteEnter' : 'siteExit', h, m, { siteId: id, odoM, d });
const supp = (dir, id, h, m, odoM, d) => ev(dir === 'in' ? 'supplierEnter' : 'supplierExit', h, m, { siteId: id, odoM, d });
/** "travel J1 07:00-07:30 20000m" per segment. */
const shape = (segs) => segs.map((s) => [
  s.supplierId ? `stop:${s.supplierId}` : s.kind, s.jobId || '-', `${hm(s.start)}-${s.end ? hm(s.end) : 'open'}`,
  Number.isFinite(s.distanceM) ? `${s.distanceM}m` : null, s.pending ? 'pending' : null, s.startsShift ? 'IN' : null, s.endsShift ? `OUT:${s.endsShift}` : null,
].filter(Boolean).join(' '));
const plan = (events, o = {}) => A.planAutoDay(events, { now: T(20), ...o });

describe('the work window', () => {
  test('work days and hours in local time, default Monday to Friday 05:00-15:00', () => {
    assert.equal(A.inWindow(T(7), {}), true);
    assert.equal(A.inWindow(T(5, 0), {}), true);
    assert.equal(A.inWindow(T(4, 59), {}), false);
    assert.equal(A.inWindow(T(15, 0), {}), false, 'the end is not inside');
    assert.equal(A.inWindow(T(7, 0, -2), {}), false, 'Saturday');
    assert.equal(A.inWindow(T(7, 0, -1), {}), false, 'Sunday');
    assert.equal(A.inWindow(T(7, 0, 4), {}), true, 'Friday');
    assert.equal(A.inWindow(T(7, 0, -2), { days: [6] }), true, 'Saturday when it is a work day');
    assert.equal(A.inWindow(T(23, 30), { start: '22:00', end: '06:00' }), true, 'a night window runs past midnight');
    assert.equal(A.inWindow(T(12), { start: '22:00', end: '06:00' }), false);
  });

  test('rules are clamped and defaulted', () => {
    const r = A.autoRules({ days: [9, 1, 1, 'x'], start: '7am', dwellMin: -3, capHours: 99 });
    assert.deepEqual(r.days, [1]);
    assert.equal(r.start, '05:00');
    assert.equal(r.dwellMin, 0);
    assert.equal(r.capHours, 24);
  });
});

describe('settling events: blips and drive-bys', () => {
  test('a GPS blip at a site boundary (out and back in within minutes) is dropped', () => {
    const { final, rest } = A.settleEvents([site('in', 'J1', 7, 30), site('out', 'J1', 9, 0), site('in', 'J1', 9, 2), site('out', 'J1', 12, 0)], { now: T(20) });
    assert.deepEqual(final.map((e) => `${e.type} ${hm(e.at)}`), ['siteEnter 07:30', 'siteExit 12:00']);
    assert.equal(rest.length, 0);
  });

  test('driving past a site (in and out within the dwell) is dropped', () => {
    const { final } = A.settleEvents([site('in', 'J3', 7, 10), site('out', 'J3', 7, 12)], { now: T(20) });
    assert.equal(final.length, 0);
  });

  test('an arrival younger than the dwell, or a departure younger than the rejoin time, waits', () => {
    const a = A.settleEvents([home('out', 7, 0), site('in', 'J1', 7, 30)], { now: T(7, 32) });
    assert.deepEqual(a.final.map((e) => e.type), ['homeExit']);
    assert.deepEqual(a.rest.map((e) => e.type), ['siteEnter']);
    const b = A.settleEvents([home('out', 7, 0)], { now: T(7, 3) });
    assert.equal(b.final.length, 0);
    assert.equal(b.rest.length, 1);
  });

  test('duplicates and unknown events are ignored; home events never carry coordinates', () => {
    const { final } = A.settleEvents([home('out', 7, 0), home('out', 7, 0), { type: 'significant', at: T(7, 5), lat: 1, lng: 2 }, { type: 'siteEnter', at: T(7, 6) },
      { type: 'homeEnter', at: T(16), lat: 49.9, lng: -97.1 }], { now: T(20) });
    assert.deepEqual(final.map((e) => e.type), ['homeExit', 'homeEnter']);
    for (const e of final) { assert.equal(e.lat, undefined); assert.equal(e.lng, undefined); }
  });
});

describe('the rules: a day from home to home', () => {
  test('home, two jobs, home: travel billed to the job driven to, the drive home to the last job, km on travel', () => {
    const r = plan([home('out', 7, 0, 0), site('in', 'J1', 7, 30, 20000), site('out', 'J1', 12, 0, 20100), site('in', 'J2', 12, 20, 28100),
      site('out', 'J2', 15, 30, 28200), home('in', 16, 0, 42200)]);
    assert.deepEqual(shape(r.segments), [
      'travel J1 07:00-07:30 20000m IN', 'work J1 07:30-12:00', 'travel J2 12:00-12:20 8000m', 'work J2 12:20-15:30', 'travel J2 15:30-16:00 14000m OUT:home',
    ]);
    assert.equal(r.segments[2].fromJobId, 'J1');
    assert.equal(r.state.on, false);
    assert.equal(r.state.lastJobId, 'J2');
  });

  test('leaving home outside the window, or on a day off, does nothing', () => {
    assert.equal(plan([home('out', 16, 0), site('in', 'J1', 16, 30)]).segments.length, 0);
    assert.equal(plan([home('out', 7, 0, 0, -2), site('in', 'J1', 7, 30, 0, -2)], { now: T(20, 0, -2) }).segments.length, 0, 'Saturday');
    assert.equal(plan([home('out', 4, 30)]).segments.length, 0);
  });

  test('a GPS blip at the site does not split the work', () => {
    const r = plan([home('out', 7, 0), site('in', 'J1', 7, 30), site('out', 'J1', 10, 0), site('in', 'J1', 10, 1), site('out', 'J1', 15, 0), home('in', 15, 30)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-15:00', 'travel J1 15:00-15:30 OUT:home']);
  });

  test('driving past a site without stopping does not count as an arrival', () => {
    const r = plan([home('out', 7, 0), site('in', 'J3', 7, 10), site('out', 'J3', 7, 12), site('in', 'J1', 7, 30)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-open']);
  });

  test('a supplier first thing, then two in a row: all of it to the job driven to next', () => {
    const r = plan([home('out', 7, 0, 0), supp('in', 'EECOL', 7, 20, 9000), supp('out', 'EECOL', 7, 40, 9050), supp('in', 'GESCAN', 7, 50, 12000),
      supp('out', 'GESCAN', 8, 5, 12000), site('in', 'J1', 8, 30, 30000)]);
    assert.deepEqual(shape(r.segments), [
      'travel J1 07:00-07:20 9000m IN', 'stop:EECOL J1 07:20-07:40 50m', 'travel J1 07:40-07:50 2950m', 'stop:GESCAN J1 07:50-08:05 0m', 'travel J1 08:05-08:30 18000m', 'work J1 08:30-open',
    ]);
    assert.deepEqual(r.resolve.map((x) => x.jobId), ['J1']);
  });

  test('a supplier after the last job, then home: the job they were last at', () => {
    const r = plan([home('out', 7, 0), site('in', 'J1', 7, 30), site('out', 'J1', 14, 0), supp('in', 'EECOL', 14, 15), supp('out', 'EECOL', 14, 30), home('in', 15, 0)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-14:00', 'travel J1 14:00-14:15', 'stop:EECOL J1 14:15-14:30', 'travel J1 14:30-15:00 OUT:home']);
  });

  test('no job all day: everything is paid with no job and waits (carry) for a job later today', () => {
    const r = plan([home('out', 7, 0), supp('in', 'EECOL', 7, 30), supp('out', 'EECOL', 8, 0), home('in', 8, 30)]);
    assert.deepEqual(shape(r.segments), ['travel - 07:00-07:30 pending IN', 'stop:EECOL - 07:30-08:00 pending', 'travel - 08:00-08:30 pending OUT:home']);
    assert.equal(r.state.carry, true);
    // Later the same day they leave again and reach a job: the morning goes to it.
    const r2 = plan([home('out', 9, 0), site('in', 'J1', 9, 30)], { state: r.state });
    assert.deepEqual(shape(r2.segments), ['travel J1 09:00-09:30 IN', 'work J1 09:30-open']);
    assert.deepEqual(r2.resolve, [{ at: T(9, 30), jobId: 'J1' }], 'the saved morning parts get J1');
    // The next morning, whatever still waits keeps no job.
    const r3 = plan([home('out', 7, 0, 0, 1)], { state: r.state, now: T(9, 0, 1) });
    assert.deepEqual(r3.resolve, [{ at: T(7, 0, 1), jobId: null, final: true }]);
  });

  test('home for an unpaid lunch: clocked out at home, paid travel again when they leave', () => {
    const r = plan([home('out', 7, 0), site('in', 'J1', 7, 30), site('out', 'J1', 12, 0), home('in', 12, 15), home('out', 12, 50), site('in', 'J1', 13, 5)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-12:00', 'travel J1 12:00-12:15 OUT:home', 'travel J1 12:50-13:05 IN', 'work J1 13:05-open']);
  });

  test('passing home (in and out within the dwell) does not clock out', () => {
    const r = plan([home('out', 7, 0), site('in', 'J1', 7, 30), site('out', 'J1', 12, 0), home('in', 12, 10), home('out', 12, 12), site('in', 'J2', 12, 30)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-12:00', 'travel J2 12:00-12:30', 'work J2 12:30-open']);
  });

  test('a missed site exit: arriving at the next site switches the job', () => {
    const r = plan([home('out', 7, 0), site('in', 'J1', 7, 30), site('in', 'J2', 11, 0)]);
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 IN', 'work J1 07:30-11:00', 'work J2 11:00-open']);
  });

  test('a day crossing midnight closes when they get home; the next morning is a new day', () => {
    const r = plan([home('out', 14, 30, 0), site('in', 'J1', 15, 0, 5000), site('out', 'J1', 0, 30, 5000, 1), home('in', 0, 55, 0, 1)].map((e, i) => (i === 3 ? { ...e, odoM: 11000 } : e)), { now: T(1, 0, 1) });
    assert.deepEqual(shape(r.segments), ['travel J1 14:30-15:00 5000m IN', 'work J1 15:00-00:30', 'travel J1 00:30-00:55 6000m OUT:home']);
    const r2 = plan([home('out', 6, 30, undefined, 1), site('in', 'J2', 7, 0, undefined, 1)], { state: r.state, now: T(8, 0, 1) });
    assert.deepEqual(shape(r2.segments), ['travel J2 06:30-07:00 IN', 'work J2 07:00-open']);
    assert.equal(r2.state.dayStart, T(6, 30, 1));
  });

  test('the app not opened until evening: the whole day at once, with the true times', () => {
    const events = [home('out', 6, 45, 0), supp('in', 'EECOL', 7, 5, 8000), supp('out', 'EECOL', 7, 25, 8000), site('in', 'J1', 7, 50, 21000),
      site('out', 'J1', 15, 10, 21000), home('in', 15, 40, 36000)];
    const r = plan(events, { now: T(19, 30) });
    assert.deepEqual(shape(r.segments), ['travel J1 06:45-07:05 8000m IN', 'stop:EECOL J1 07:05-07:25 0m', 'travel J1 07:25-07:50 13000m', 'work J1 07:50-15:10', 'travel J1 15:10-15:40 15000m OUT:home']);
  });

  test('the 18-hour cap: a day never closed ends at the last thing the phone saw, marked to check', () => {
    // Left home at 6:00, left J1 at 15:00 and never got home.
    const r = plan([home('out', 6, 0), site('in', 'J1', 6, 30), site('out', 'J1', 15, 0)], { now: T(1, 0, 1) });
    assert.deepEqual(shape(r.segments), ['travel J1 06:00-06:30 IN', 'work J1 06:30-15:00 OUT:capped'], 'travel with no time seen is dropped');
    const last = r.segments.at(-1);
    assert.equal(last.endsShift, 'capped');
    assert.equal(last.check, 'no-end');
    assert.equal(r.state.on, false);
    // The phone's own cap event closes it the same way.
    const r2 = plan([home('out', 6, 0), site('in', 'J1', 6, 30), site('out', 'J1', 15, 0), { type: 'capped', at: T(15, 40) }], { now: T(1, 0, 1) });
    assert.deepEqual(shape(r2.segments), ['travel J1 06:00-06:30 IN', 'work J1 06:30-15:00', 'travel J1 15:00-15:40 OUT:capped']);
    // Under 18 hours nothing is capped.
    assert.equal(plan([home('out', 6, 0), site('in', 'J1', 6, 30)], { now: T(23, 0) }).state.on, true);
    // Still open from yesterday when the next morning starts: yesterday is capped first.
    const r3 = plan([home('out', 6, 0), site('in', 'J1', 6, 30), home('out', 6, 10, 0, 1)], { now: T(7, 0, 1) });
    assert.deepEqual(shape(r3.segments), ['travel J1 06:00-06:30 IN OUT:capped', 'travel - 06:10-open pending IN']);
  });

  test('carrying on from a saved open part: the open entry closes and the arrival is billed', () => {
    const state = { ...A.OFF, on: true, kind: 'travel', pending: true, since: T(7, 0), odoSince: 0, shiftStart: T(7, 0), dayStart: T(7, 0) };
    const r = plan([site('in', 'J1', 7, 30, 20000)], { state, now: T(8) });
    assert.deepEqual(shape(r.segments), ['travel J1 07:00-07:30 20000m', 'work J1 07:30-open']);
    assert.equal(r.segments[0].continues, true);
    assert.deepEqual(r.resolve, [{ at: T(7, 30), jobId: 'J1' }]);
    // Still driving: km so far on the open travel.
    const r2 = plan([], { state, now: T(7, 20), odoNow: 12000 });
    assert.deepEqual(shape(r2.segments), ['travel - 07:00-open 12000m pending']);
  });
});

describe('writing a day to the store', () => {
  before(async () => { await store.open({ kind: 'demo' }); });
  const rows = (emp) => store.list('timeEntries', (t) => t.employeeId === emp).sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  const run = (emp, events, now, local = {}) => {
    const state = A.stateFromStore(store, emp, local, { now: Date.parse(now) });
    const p = A.planAutoDay(events, { state, now });
    const out = A.applyAutoPlan(store, emp, p, { now });
    return { ...out, plan: p, local: { ...A.localFromState(p.state, out.open?.id), rest: p.rest } };
  };
  const DAY = [home('out', 7, 0, 0), supp('in', 'EECOL', 7, 20, 9000), supp('out', 'EECOL', 7, 40, 9000), site('in', 'J1', 8, 0, 20000),
    site('out', 'J1', 15, 0, 20000), home('in', 15, 30, 35000)];

  test('a whole day at once: back-to-back entries, source auto, km on travel, clocked out at home', () => {
    run('emp-ad1', DAY, T(19));
    const r = rows('emp-ad1');
    assert.deepEqual(r.map((t) => [t.kind, t.jobId, t.supplierId || null, hm(t.clockIn), hm(t.clockOut), t.distanceM ?? null, t.source, !!t.autoPending]), [
      ['travel', 'J1', null, '07:00', '07:20', 9000, 'auto', false],
      ['travel', 'J1', 'EECOL', '07:20', '07:40', 0, 'auto', false],
      ['travel', 'J1', null, '07:40', '08:00', 11000, 'auto', false],
      ['work', 'J1', null, '08:00', '15:00', null, 'auto', false],
      ['travel', 'J1', null, '15:00', '15:30', 15000, 'auto', false],
    ]);
    assert.equal(C.openEntry(store, 'emp-ad1'), null);
    for (let i = 1; i < r.length; i++) assert.equal(r[i].clockIn, r[i - 1].clockOut, 'no gaps or overlaps');
  });

  test('the same day in pieces, as the app is opened now and then, gives the same entries', () => {
    let local = {};
    const at = [[0, 1, T(7, 10)], [1, 3, T(7, 50)], [3, 4, T(12)], [4, 6, T(19)]];
    let pend = [];
    for (const [a, b, now] of at) {
      const x = run('emp-ad2', [...pend, ...DAY.slice(a, b)], now, local);
      local = x.local; pend = x.local.rest;
    }
    const want = rows('emp-ad1').map((t) => [t.kind, t.jobId, t.supplierId || null, t.clockIn, t.clockOut, t.distanceM ?? null, !!t.autoPending]);
    assert.deepEqual(rows('emp-ad2').map((t) => [t.kind, t.jobId, t.supplierId || null, t.clockIn, t.clockOut, t.distanceM ?? null, !!t.autoPending]), want);
  });

  test('while the job is not known yet the parts wait, and get it on arrival', () => {
    let x = run('emp-ad3', DAY.slice(0, 3), T(7, 50));
    let r = rows('emp-ad3');
    assert.deepEqual(r.map((t) => [t.kind, t.jobId, !!t.autoPending, t.clockOut ? hm(t.clockOut) : 'open']), [
      ['travel', null, true, '07:20'], ['travel', null, true, '07:40'], ['travel', null, true, 'open'],
    ]);
    x = run('emp-ad3', [...x.local.rest, DAY[3]], T(8, 30), x.local);
    r = rows('emp-ad3');
    assert.ok(r.every((t) => t.jobId === 'J1' && !t.autoPending), JSON.stringify(r.map((t) => [t.jobId, t.autoPending])));
  });

  test('clocked in by hand meanwhile: the hand wins over a day start', () => {
    C.clockIn(store, { employeeId: 'emp-ad4', jobId: 'J9', at: T(6, 50) });
    const st = A.stateFromStore(store, 'emp-ad4', {}, { now: Date.parse(T(8)) });
    assert.equal(st.on, true);
    // The phone's home exit (after the manual clock-in) is not a second clock-in; the arrival switches the job.
    run('emp-ad4', [home('out', 7, 0), site('in', 'J1', 7, 30)], T(8));
    assert.deepEqual(rows('emp-ad4').map((t) => [t.kind, t.jobId, hm(t.clockIn), t.clockOut ? hm(t.clockOut) : 'open', t.source]), [
      ['work', 'J9', '06:50', '07:30', 'clock'], ['work', 'J1', '07:30', 'open', 'auto'],
    ]);
  });

  test('stateFromStore and localFromState round-trip the open part and its odometer', () => {
    const x = run('emp-ad5', [home('out', 7, 0, 0)], T(7, 20));
    const open = C.openEntry(store, 'emp-ad5');
    assert.equal(open.source, 'auto');
    assert.equal(open.locStatus, 'auto');
    const st = A.stateFromStore(store, 'emp-ad5', x.local, { now: Date.parse(T(7, 30)) });
    assert.equal(st.on, true);
    assert.equal(st.pending, true);
    assert.equal(st.odoSince, 0);
    assert.equal(st.shiftStart, T(7, 0));
    run('emp-ad5', [site('in', 'J1', 7, 40, 25000)], T(8), x.local);
    assert.equal(rows('emp-ad5')[0].distanceM, 25000);
  });
});

describe('the browser: crossings from foreground fixes', () => {
  const H = { lat: 49.85, lng: -97.2, radiusM: 120 };
  const J = { id: 'J1', lat: 49.8951, lng: -97.1384, radiusM: 150 };
  const S = { id: 'EECOL', lat: 49.9, lng: -97.1, radiusM: 100 };
  const places = A.placesFor({ home: H, sites: [J], suppliers: [S] });
  const fix = (p, northM = 0, h = 7, m = 0) => ({ lat: p.lat + northM / 111_195, lng: p.lng, accuracyM: 10, at: T(h, m) });

  test('leaving home, arriving at a supplier and a job, getting home: events with no coordinates', () => {
    let w = A.eventsFromFix(fix(H), null, places);
    assert.deepEqual(w.events.map((e) => e.type), ['homeEnter']);
    w = A.eventsFromFix(fix(H, 1500), w.where, places);
    assert.deepEqual(w.events, [{ at: T(7), type: 'homeExit' }]);
    w = A.eventsFromFix(fix(S, 20), w.where, places);
    assert.deepEqual(w.events, [{ at: T(7), type: 'supplierEnter', siteId: 'EECOL' }]);
    w = A.eventsFromFix(fix(J), w.where, places);
    assert.deepEqual(w.events.map((e) => e.type), ['supplierExit', 'siteEnter']);
    w = A.eventsFromFix(fix(J, 60), w.where, places);
    assert.equal(w.events.length, 0, 'still inside');
    w = A.eventsFromFix(fix(H, 30), w.where, places);
    assert.deepEqual(w.events.map((e) => e.type), ['siteExit', 'homeEnter']);
    for (const e of w.events) assert.equal(e.lat, undefined);
  });

  test('the first look is where they are, not a crossing (opening the app at home is no arrival)', () => {
    assert.deepEqual(A.eventsFromFix(fix(H), undefined, places), { events: [], where: 'home' });
    assert.deepEqual(A.eventsFromFix(fix(J), undefined, places), { events: [], where: 'job:J1' });
    assert.deepEqual(A.eventsFromFix(fix(H, 5000), undefined, places), { events: [], where: null });
    // Then leaving home a minute later is a real departure.
    assert.deepEqual(A.eventsFromFix(fix(H, 1500, 7, 1), 'home', places, { homeOnly: true }).events, [{ at: T(7, 1), type: 'homeExit' }]);
  });

  test('off the clock only the home circle is looked at', () => {
    const w = A.eventsFromFix(fix(J), 'home', places, { homeOnly: true });
    assert.deepEqual(w.events.map((e) => e.type), ['homeExit']);
    assert.equal(w.where, null);
  });

  test('a fix near home is never kept', () => {
    assert.equal(A.nearHome(fix(H, 250), H), true);
    assert.equal(A.nearHome(fix(H, 2000), H), false);
    assert.equal(A.nearHome(fix(H), null), false);
  });
});

describe('words for each change', () => {
  test('notification and toast text', () => {
    const o = { jobLabel: (id) => `${id} Smith reno`, supplierName: (id) => id, fmtTime: hm };
    assert.equal(A.describeChange({ kind: 'travel', startsShift: true, start: T(7, 12) }, o), 'Left home 07:12 · travelling, clocked in');
    assert.equal(A.describeChange({ kind: 'work', jobId: 'J1', start: T(7, 40) }, o), 'Arrived at J1 Smith reno 07:40 · working');
    assert.equal(A.describeChange({ kind: 'travel', supplierId: 'EECOL', start: T(7, 20) }, o), 'At EECOL 07:20 · the time goes to your next job');
    assert.equal(A.describeChange({ kind: 'travel', endsShift: 'home', start: T(15), end: T(15, 30) }, o), 'Home 15:30 · clocked out');
  });
});
