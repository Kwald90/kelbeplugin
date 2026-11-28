// Automatic day in the shift tracker (js/lib/shift-tracker.js) with a stand-in iOS plugin in armed
// mode, plus the Your day timeline's pure helpers (js/lib/day-timeline.js): what the phone is armed
// with, crossings applied with their true times and no taps, a button tapped by hand winning, a
// fix near home never kept, turning it off disarming the phone, and editing a day.
// Run: node --test electrical-app/tests/*.test.mjs
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

// localStorage stand-in (Node has none without a flag): the device-only settings live there.
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.document ??= { addEventListener() {}, visibilityState: 'visible' };

const HOME = { lat: 49.85, lng: -97.2 };
const SITE = { lat: 49.8951, lng: -97.1384 };
let position = () => Promise.resolve({ coords: { latitude: SITE.lat, longitude: SITE.lng, accuracy: 8 }, timestamp: Date.now() });
const native = { arm: [], disarm: 0, setClock: [], queue: [], status: { armed: false, onClock: false, odoM: 0, authorization: 'always' } };
globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    FishtapeGeofence: {
      async start() { return { tracking: true }; },
      async stop() { return {}; },
      async events() { const e = native.queue.splice(0); return { events: e }; },
      async status() { return { ...native.status }; },
      async arm(o) { native.arm.push(o); native.status.armed = true; return { armed: true, authorization: 'always', notifications: true }; },
      async disarm() { native.disarm++; native.status.armed = false; return {}; },
      async setClock(o) { native.setClock.push(o); native.status.onClock = o.onClock; return {}; },
      async requestNotifications() { return { granted: true }; },
      addListener() { return { remove() {} }; },
    },
    Geolocation: {
      async checkPermissions() { return { location: 'granted' }; },
      async requestPermissions() { return { location: 'granted' }; },
      getCurrentPosition() { return position(); },
    },
  },
};

const { store } = await import('../js/store.js');
const tracker = await import('../js/lib/shift-tracker.js');
const C = await import('../js/lib/clock.js');
const DEV = await import('../js/lib/auto-day-device.js');
const { consentRecord } = await import('../js/lib/location-policy.js');
const TL = await import('../js/lib/day-timeline.js');

const EMP = 'emp-auto';
const toasts = [];
const ctx = { store, auth: { current: () => ({ id: EMP }) }, ui: { toast: (t) => toasts.push(t), h() { return { remove() {} }; }, icon() {}, button() {}, fmtTime: (x) => new Date(x).toTimeString().slice(0, 5) }, app: null };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const mine = () => store.list('timeEntries', (t) => t.employeeId === EMP).sort((a, b) => a.clockIn.localeCompare(b.clockIn));

describe('Automatic day in the iOS app (stand-in plugin)', () => {
  let JOB;
  before(async () => {
    await store.open({ kind: 'demo' });
    JOB = store.add('jobs', { number: 'J-9001', title: 'Smith reno', status: 'in-progress', site: { ...SITE, radiusM: 150 } });
    store.add('vendors', { name: 'EECOL', address: '1 Supply Rd', site: { lat: 49.9, lng: -97.1, radiusM: 100 } });
    store.add('locationConsents', consentRecord(EMP, store.settings(), 'granted'));
    DEV.savePrefs(EMP, { on: true, home: { ...HOME, radiusM: 120 }, days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' });
  });

  test('the phone is armed with home, the work window and the places to watch, never a shift', async () => {
    tracker.startShiftTracker(ctx);
    await tick(20);
    const a = native.arm.at(-1);
    assert.ok(a, 'armed');
    assert.equal(a.employeeId, EMP);
    assert.deepEqual(a.home, { lat: HOME.lat, lng: HOME.lng, radiusM: 120 });
    assert.equal(a.shiftId, undefined);
    assert.deepEqual(a.candidates.map((c) => c.kind).sort(), ['job', 'supplier']);
    assert.equal(a.candidates.find((c) => c.kind === 'job').name, 'J-9001 Smith reno');
    assert.equal(store.list('locationPoints').filter((p) => Math.abs(p.lat - HOME.lat) < 0.01).length, 0, 'home is no location point');
    // Home lives in this device's storage only, not in any store collection.
    assert.ok([...mem.keys()].some((k) => k.startsWith('ft.autoday.v1.')));
    assert.doesNotMatch(JSON.stringify(store.exportAll()), /49\.85\b/);
  });

  test('what the phone saw with the app closed is applied with its true times, no taps', async () => {
    const left = ago(70);
    native.queue.push({ type: 'homeExit', at: left, odoM: 0 }, { type: 'siteEnter', siteId: JOB.id, at: ago(40), odoM: 23_500 });
    native.status.onClock = true;
    await tracker.autoNow();
    const r = mine();
    assert.deepEqual(r.map((t) => [t.kind, t.jobId, t.source, t.clockOut ? 'closed' : 'open', t.distanceM ?? null]), [
      ['travel', JOB.id, 'auto', 'closed', 23_500], ['work', JOB.id, 'auto', 'open', null],
    ]);
    assert.equal(r[0].clockIn, left, 'clocked in when they left home');
    assert.match(toasts.at(-1), /Arrived at J-9001 · Smith reno/);
  });

  test('a button tapped by hand wins: crossings from before it are dropped and the phone is told', async () => {
    const before = native.setClock.length;
    const done = await tracker.clockOutFlow(ctx, {});
    assert.ok(done?.clockOut);
    assert.deepEqual(native.setClock.slice(before), [{ onClock: false, kind: null }]);
    // A crossing stamped before the tap shows up late: it does not reopen the day.
    native.queue.push({ type: 'siteExit', siteId: JOB.id, at: ago(5) });
    await tracker.autoNow();
    assert.equal(C.openEntry(store, EMP), null);
  });

  test('a fix near home is never kept, on the entry or as a point', async () => {
    position = () => Promise.resolve({ coords: { latitude: HOME.lat + 0.0005, longitude: HOME.lng, accuracy: 10 }, timestamp: Date.now() });
    const e = await tracker.clockInFlow(ctx, { jobId: null });
    assert.ok(e);
    assert.equal(e.clockInLoc, undefined);
    assert.equal(e.locStatus, 'home');
    assert.equal(store.list('locationPoints', (p) => p.timeEntryId === e.id).length, 0);
    await tracker.clockOutFlow(ctx, {});
  });

  test('turning it off disarms the phone', async () => {
    const n = native.disarm;
    DEV.savePrefs(EMP, { on: false });
    tracker.autoChanged();
    await tick(10);
    assert.ok(native.disarm > n);
  });
});

describe('Your day: the timeline helpers', () => {
  const D = '2026-11-30';
  const T = (h, m = 0) => new Date(2026, 10, 30, h, m).toISOString();
  const day = [
    { id: 'a', kind: 'travel', jobId: 'J1', clockIn: T(7), clockOut: T(7, 30), distanceM: 20000, source: 'auto' },
    { id: 'b', kind: 'work', jobId: 'J1', clockIn: T(7, 30), clockOut: T(12), source: 'auto' },
    { id: 'c', kind: 'travel', jobId: 'J1', clockIn: T(12), clockOut: T(12, 15), distanceM: 6000, source: 'auto' },
    { id: 'd', kind: 'travel', jobId: 'J1', clockIn: T(12, 50), clockOut: T(13, 5), distanceM: 6100, source: 'auto' },
    { id: 'e', kind: 'work', jobId: 'J1', clockIn: T(13, 5), clockOut: null, source: 'auto' },
  ];

  test('rows with the unpaid gap at home, and totals with km', () => {
    const rows = TL.dayRows(day, D);
    assert.deepEqual(rows.map((r) => r.type === 'gap' ? 'gap' : r.entry.id), ['a', 'b', 'c', 'gap', 'd', 'e']);
    const t = TL.dayTotals(day.slice(0, 4));
    assert.equal(t.travel, 30 + 15 + 15);
    assert.equal(t.work, 270);
    assert.equal(t.distanceM, 32100);
    assert.equal(TL.fmtKm(32100), '32.1 km');
    assert.equal(TL.fmtDuration(125), '2 h 05 min');
  });

  test('changing times moves the part it touches; overlaps are refused', () => {
    const r = TL.retime(day, 'b', { clockIn: T(7, 40), clockOut: T(11, 50) });
    assert.deepEqual(r.patches, [['b', { clockIn: T(7, 40), clockOut: T(11, 50) }], ['a', { clockOut: T(7, 40) }], ['c', { clockIn: T(11, 50) }]]);
    assert.match(TL.retime(day, 'b', { clockIn: T(6, 50), clockOut: T(12) }).error, /before the part before/);
    assert.match(TL.retime(day, 'c', { clockIn: T(12), clockOut: T(13) }).error, /overlaps the next/);
    assert.match(TL.retime(day, 'b', { clockIn: T(9), clockOut: T(8) }).error, /after the start/);
    assert.match(TL.retime(day, 'e', { clockIn: T(13, 5), clockOut: T(15) }).error, /still running/);
  });

  test('merging into the part before keeps the km and marks it edited', () => {
    const m = TL.mergeIntoPrevious(day, 'b');
    assert.equal(m.keep, 'a');
    assert.equal(m.remove, 'b');
    assert.equal(m.patch.clockOut, T(12));
    assert.equal(m.patch.distanceM, 20000);
    assert.equal(m.patch.autoEdited, true);
    assert.equal(TL.mergeIntoPrevious(day, 'c').patch.distanceM, 6000);
    assert.match(TL.mergeIntoPrevious(day, 'd').error, /run on from each other/);
    assert.equal(TL.mergeIntoPrevious(day, 'e').patch.clockOut, null, 'merging the running part keeps the day running');
  });
});
