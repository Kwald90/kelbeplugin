// The shift tracker: everything location does for the time clock.
//
// Without Automatic day (the default), only while someone is clocked in:
// - Clock in / out, start travel, arrive (the time clock's buttons and the suggestion bar both use
//   these flows). Each flow opens or changes the shift first and only then takes a fix, so a fix is
//   never taken off the clock.
// - In the browser (foreground only): while a shift is open and the app is visible, a fix every few
//   minutes and whenever the app comes back to the front. Leaving the job site's circle suggests
//   "Start travel"; arriving inside another site suggests "Start work here".
// - In the iOS app: the FishtapeGeofence plugin watches the job sites while the shift is open
//   (region monitoring and significant location changes, low power) and is stopped at clock-out.
//   What it saw while the app was closed is turned into work and travel parts (lib/geo.js
//   buildTravelSegments) and offered as one "Update my time" suggestion.
// Suggestions are never applied without a tap.
//
// With Automatic day (the worker turned it on for this device: lib/auto-day-device.js), nothing is
// suggested; changes are made with their true times (lib/auto-day.js has the rules):
// - iOS: the plugin is "armed": off the clock it watches only the home circle, and acts on it only
//   on work days; leaving it in the work window clocks in, and from then on it watches the nearest
//   job sites and suppliers and adds up the km while driving, until the worker gets home. It keeps
//   the crossings while the app is closed; they are applied the next time the app is open (and
//   right away when it is).
// - Browser: the same rules from foreground fixes while the app is open (no km, nothing in the
//   background): every few minutes, and off the clock only inside the work window, against home only.
// - A button tapped by hand always wins: crossings from before it are dropped.
// - A fix near the worker's home is never kept, as a point or on a time entry.
import { openEntry, clockIn, attachFix, closeEntry, switchTo, recordPoint, applySegments, setEntryJob } from './clock.js';
import { sitesOf, suggestJob, travelSuggestion, buildTravelSegments, fmtDistance } from './geo.js';
import { getFix, fixProblem, isNative, startGeofence, stopGeofence, drainGeofenceEvents, pickRegions, nativeGeofence } from './location.js';
import { locationSettings, locationState, expiredPoints } from './location-policy.js';
import { ensureConsent } from './location-ui.js';
import { moduleOn } from './modules.js';
import * as AD from './auto-day.js';
import * as DEV from './auto-day-device.js';

export const CHECK_EVERY_MS = 3 * 60_000;
/** Automatic day re-checks this often while the app is open (settling arrivals, km so far). */
export const AUTO_TICK_MS = 60_000;
/** Off the clock, where the last look found them is trusted this long. */
const WHERE_FRESH_MS = 15 * 60_000;

let ctx = null;
let timer = null;
let bar = null;
let geofenceShift = null;
// The iOS monitor outlives the page (a relaunch, a sign-out, the next person on a shared iPad):
// until this page has matched it to the clock once, it may still be running for an old shift.
let geofenceMatched = false;
let busy = false;
const clockingOut = new Set();
// A clock-out fix this long after the tap is not where they clocked out (the app was put away).
const CLOCK_OUT_FIX_MS = 60_000;
const dismissed = new Set();
const listeners = new Set();
const autoListeners = new Set();

// Automatic day
let autoTimer = null;
let autoTicks = 0;
let armedKey = null; // what the plugin was last armed with (to re-arm only on a change)
let nativeArmed = false;
let autoChain = Promise.resolve();
let autoFirstRun = false;
let suppliersAt = 0;
let geofenceListener = null;
let lastAutoText = '';
let mismatchRuns = 0; // runs in a row where the phone and the clock disagreed

const me = () => ctx?.auth.current().id || null;
const sites = () => sitesOf(ctx.store.list('jobs'), locationSettings(ctx.store.settings()).defaultRadiusM);
const job = (id) => (id ? ctx.store.get('jobs', id) : null);
const jobLabel = (id) => { const j = job(id); return j ? `${j.number} · ${j.title}` : 'no job'; };
// Off when the company switched the time clock off (Settings > Modules), whatever the consent.
const granted = () => moduleOn(ctx.store.settings(), 'time') && locationState(ctx.store.list('locationConsents'), me(), ctx.store.settings()) === 'granted';
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
const prefs = () => DEV.loadPrefs(me());
/** Automatic day is on for the person using this device (their switch, a home, the company, consent). */
const autoOn = () => !!ctx && !!me() && granted() && DEV.autoReady(prefs(), ctx.store.settings());
/** The armed-mode plugin does the watching (iOS build with Automatic day). */
const nativeAutoMode = () => isNative() && !!DEV.nativeAuto();

/** A fix for the open shift, or null (consent, permission and the open shift are all checked). */
async function shiftFix(entry) {
  if (!entry || !granted()) return { fix: null, reason: 'declined' };
  // A fresh fix every time: a cached one from minutes ago would hide a departure or an arrival.
  const r = await getFix({ maximumAgeMs: 0 });
  const still = ctx.store.get('timeEntries', entry.id);
  if (!still || still.clockOut) return { fix: null, reason: 'closed' }; // clocked out meanwhile: drop it
  // Never kept anywhere near the worker's home (set for Automatic day on this device).
  if (r.ok && AD.nearHome(r.fix, prefs().home)) return { fix: null, reason: 'home' };
  return r.ok ? { fix: r.fix } : { fix: null, reason: r.reason };
}

// ---- flows -------------------------------------------------------------------------------

/** Before a button tapped by hand: apply what the phone saw first, so the tap comes after it. */
async function beforeManual() {
  if (autoOn()) { try { await autoNow(); } catch (e) { console.error(e); } }
}
/** After it: crossings from before the tap are dropped, and the phone is told. */
function afterManual() {
  if (!autoOn()) return;
  const emp = me();
  const local = DEV.loadLocal(emp);
  const open = openEntry(ctx.store, emp);
  const st = AD.stateFromStore(ctx.store, emp, local);
  DEV.saveLocal(emp, { ...local, ...AD.localFromState(st, open?.id), rest: [], cutoff: new Date().toISOString() });
  if (nativeArmed) DEV.setNativeClock(!!open, open?.kind || null);
}

/**
 * Clock in, then (with consent) take one fix, suggest the job and flag an off-site clock-in. The cost
 * code (the job's phase) and the truck (the person's default) come with the clock-in without asking
 * (lib/clock.js clockCoding); the time clock passes costCodeId only when the person picked one.
 */
export async function clockInFlow(c, { jobId = null, kind = 'work', note = '', costCodeId, equipmentId } = {}) {
  ctx = ctx || c;
  const { store, ui } = c;
  const emp = c.auth.current().id;
  await beforeManual();
  if (!emp || openEntry(store, emp)) return null;
  const state = locationSettings(store.settings()).enabled ? await ensureConsent(c, emp) : 'off';
  let entry = clockIn(store, { employeeId: emp, jobId, kind, note, costCodeId, equipmentId, locStatus: state === 'granted' ? 'pending' : state === 'later' ? 'declined' : state });
  if (!entry) return null;
  afterManual();
  ui.toast(kind === 'travel' ? `Clocked in · travelling${jobId ? ` to ${job(jobId)?.number || 'the job'}` : ''}` : 'Clocked in', 'success');
  refresh();
  if (state !== 'granted') return entry;
  const { fix, reason } = await shiftFix(entry);
  if (!fix) {
    if (reason !== 'closed') { store.update('timeEntries', entry.id, { locStatus: reason }, { silent: true }); if (reason !== 'home') ui.toast(fixProblem(reason), 'info', 4000); }
    return store.get('timeEntries', entry.id);
  }
  const s = sites();
  if (kind !== 'travel') {
    const sug = suggestJob(fix, s);
    if (!entry.jobId && sug?.inside) {
      entry = setEntryJob(store, entry.id, sug.jobId, { silent: true });
      ui.toast(`You're at ${jobLabel(sug.jobId)}: clocked in to it`, 'success', 3500);
    } else if (entry.jobId && sug?.inside && sug.jobId !== entry.jobId) {
      offer({ key: `switch:${entry.id}:${sug.jobId}`, text: `You're at ${jobLabel(sug.jobId)}, not ${job(entry.jobId)?.number || 'the job you picked'}.`, primary: 'Switch to this job',
        run: () => { const cur = ctx.store.get('timeEntries', entry.id); setEntryJob(ctx.store, cur.id, sug.jobId); attachFix(ctx.store, cur.id, fix, 'in', sites(), { source: 'arrive' }); } });
    }
  }
  entry = attachFix(store, entry.id, fix, 'in', kind === 'travel' ? [] : s);
  if (entry.flag) ui.toast(`Clocked in ${entry.flag.text}. Your foreman will see this on your timesheet.`, 'error', 5000);
  refresh();
  return entry;
}

/**
 * Take the clock-out fix while the shift is still open, then close it at the moment Clock out
 * was tapped (not when the fix arrived: that can be 15 s later, or hours if the app was put away).
 */
export async function clockOutFlow(c, { note } = {}) {
  ctx = ctx || c;
  const { store } = c;
  const at = new Date().toISOString();
  const first = openEntry(store, c.auth.current().id);
  if (!first || clockingOut.has(first.id)) return null; // a second tap while the fix is coming
  clockingOut.add(first.id);
  try {
    await beforeManual();
    const open = openEntry(store, c.auth.current().id);
    if (!open) { hideBar(); refresh(); return null; } // the phone had already clocked them out (arrived home)
    const { fix } = await shiftFix(open);
    if (fix && Math.abs(Date.parse(fix.at) - Date.parse(at)) <= CLOCK_OUT_FIX_MS) attachFix(store, open.id, fix, 'out', open.kind === 'travel' ? [] : sites());
    const done = closeEntry(store, open.id, { note, at });
    afterManual();
    hideBar();
    refresh();
    return done;
  } finally { clockingOut.delete(first.id); }
}

/** Start travel now (or at `at`, when a suggestion saw them leave). */
export async function startTravelFlow(c, { toJobId = null, at, fix: given } = {}) {
  ctx = ctx || c;
  await beforeManual();
  const open = openEntry(c.store, c.auth.current().id);
  if (!open) return null;
  const next = switchTo(c.store, open, { kind: 'travel', jobId: toJobId, at });
  afterManual();
  hideBar();
  c.ui.toast(`Travelling${toJobId ? ` to ${job(toJobId)?.number}` : ''}. Tap Arrived when you get there.`, 'success', 3500);
  const fix = given || (await shiftFix(next)).fix;
  if (fix && next) attachFix(c.store, next.id, fix, 'in', [], { source: 'travel' });
  refresh();
  return next;
}

/** Arrived at a job: travel ends (and is billed to this job), work starts. */
export async function arriveFlow(c, { jobId, at, fix: given } = {}) {
  ctx = ctx || c;
  await beforeManual();
  const open = openEntry(c.store, c.auth.current().id);
  if (!open) return null;
  const next = switchTo(c.store, open, { kind: 'work', jobId, at });
  afterManual();
  hideBar();
  c.ui.toast(`Working at ${jobLabel(jobId)}`, 'success');
  const fix = given || (await shiftFix(next)).fix;
  if (fix && next) {
    const e = attachFix(c.store, next.id, fix, 'in', sites(), { source: 'arrive' });
    if (e?.flag) c.ui.toast(`Started work ${e.flag.text}. Your foreman will see this.`, 'error', 5000);
  }
  refresh();
  return next;
}

/** One fix now, for the Arrived sheet's job suggestion (open shift only). */
export async function suggestArrival(c) {
  ctx = ctx || c;
  const open = openEntry(c.store, c.auth.current().id);
  const { fix } = await shiftFix(open);
  return fix ? { fix, suggestion: suggestJob(fix, sites()) } : { fix: null, suggestion: null };
}

// ---- Automatic day -----------------------------------------------------------------------------

/** The places the browser compares fixes with: home (this device only), job sites, suppliers. */
const places = () => AD.placesFor({ home: prefs().home, sites: DEV.jobSites(ctx.store), suppliers: DEV.supplierSites(ctx.store) });
const supplierName = (id) => DEV.supplierSites(ctx.store).find((s) => s.id === id)?.name || ctx.store.get('vendors', id)?.name || 'a supplier';

/**
 * Apply crossings (new ones plus any still settling) to the store with the rules in lib/auto-day.js.
 * Runs one at a time. Resolves the plan, or null when Automatic day is off.
 */
export function runAuto(events = [], { now = Date.now() } = {}) {
  const run = autoChain.then(() => runAutoOnce(events, { now }));
  autoChain = run.catch((e) => { console.error(e); });
  return run;
}

async function runAutoOnce(events, { now }) {
  if (!autoOn()) return null;
  const { store } = ctx;
  const emp = me();
  const p = prefs();
  const local = DEV.loadLocal(emp);
  const cutoff = local.cutoff || null;
  const list = [...(local.rest || []), ...events].filter((e) => e && e.at && (!cutoff || e.at > cutoff));
  const status = nativeArmed ? await DEV.nativeStatus() : null;
  const odoNow = status?.armed && status.onClock && Number.isFinite(status.odoM) ? status.odoM : null;
  const state = AD.stateFromStore(store, emp, local, { now });
  const plan = AD.planAutoDay(list, { state, now, rules: p, odoNow });
  const res = AD.applyAutoPlan(store, emp, plan, { now });
  // Parts still waiting for a job from an earlier day keep none.
  const today = new Date(now).toDateString();
  for (const t of store.list('timeEntries', (x) => x.employeeId === emp && x.autoPending && x.clockOut && new Date(x.clockIn).toDateString() !== today)) {
    store.update('timeEntries', t.id, { autoPending: false }, { silent: true });
  }
  DEV.saveLocal(emp, { ...AD.localFromState(plan.state, res.open?.id), rest: plan.rest, cutoff, where: local.where, whereAt: local.whereAt });
  announce(plan);
  // The phone and the clock agree again once nothing is settling (a change by hand it missed, a
  // crossing the rules did not take). Only when they disagree twice in a row: a crossing that came
  // in between reading the events and the phone's state is not a disagreement.
  const disagree = nativeArmed && status?.armed && !plan.rest.length && !!status.onClock !== !!res.open;
  mismatchRuns = disagree ? mismatchRuns + 1 : 0;
  if (mismatchRuns >= 2) { mismatchRuns = 0; DEV.setNativeClock(!!res.open, res.open?.kind || null); }
  for (const fn of autoListeners) { try { fn(plan); } catch (e) { console.error(e); } }
  return plan;
}

/** A toast for what just changed (the phone posts its own notification while the app is closed). */
function announce(plan) {
  const changes = plan.segments.filter((s) => !s.continues || s.endsShift);
  if (!changes.length || !ctx.ui?.toast) return;
  const words = (s) => AD.describeChange(s, { jobLabel, supplierName, fmtTime: ctx.ui.fmtTime });
  const last = changes[changes.length - 1];
  const text = changes.length > 2 ? `Your day was filled in from ${ctx.ui.fmtTime(changes[0].start)}. ${words(last)}` : words(last);
  if (text && text !== lastAutoText) { lastAutoText = text; ctx.ui.toast(text, 'success', 4000); }
}

/** Read what the phone saw and apply it now (also called before a button tapped by hand). */
export async function autoNow() {
  if (!autoOn()) return null;
  const events = isNative() ? await drainGeofenceEvents() : [];
  return runAuto(events);
}

/** Browser (and an iOS build without armed mode): one fix, as crossings. Never stored off the clock. */
async function autoFixCheck() {
  if (!autoOn() || !visible() || nativeAutoMode()) return null;
  const emp = me();
  const open = openEntry(ctx.store, emp);
  const p = prefs();
  if (!open && !AD.inWindow(Date.now(), p)) return null; // off the clock outside the work window: nothing at all
  const r = await getFix({ maximumAgeMs: 0 });
  if (!r.ok) return null;
  const local = DEV.loadLocal(emp);
  // Off the clock, where the last look found them is forgotten after a while (the app was closed):
  // the next look only says where they are, it is not a crossing at the time of that look.
  const stale = !open && !(Date.now() - Date.parse(local.whereAt || 0) < WHERE_FRESH_MS);
  const { events, where } = AD.eventsFromFix(r.fix, stale ? undefined : local.where, places(), { homeOnly: !open });
  DEV.saveLocal(emp, { ...local, where, whereAt: new Date().toISOString() });
  // While clocked in the fix is kept as it is today (My location), except near home.
  const cur = openEntry(ctx.store, emp);
  if (cur && !AD.nearHome(r.fix, p.home)) recordPoint(ctx.store, { entry: cur, fix: r.fix, source: 'check' });
  return runAuto(events);
}

/** Hand the phone what to watch (only when it changed). */
async function armNative() {
  const emp = me();
  const p = prefs();
  const list = DEV.candidates(ctx.store);
  const key = JSON.stringify([emp, p.home, p.days, p.start, p.end, p.dwellMin, p.rejoinMin, p.notify, list.map((c) => [c.id, c.lat, c.lng, c.radiusM, c.name])]);
  if (key === armedKey) return;
  armedKey = key;
  // The shift-mode watcher is not needed with armed mode.
  if (geofenceShift || !geofenceMatched) { geofenceShift = null; geofenceMatched = true; await stopGeofence(); }
  const r = await DEV.armNative({ employeeId: emp, prefs: p, candidates: list });
  nativeArmed = !!r?.armed;
  if (!autoFirstRun) {
    autoFirstRun = true;
    await autoNow();
  }
}

async function disarm() {
  armedKey = null;
  nativeArmed = false;
  autoFirstRun = false;
  await DEV.disarmNative();
}

function startAutoTimer() {
  if (autoTimer) return;
  autoTicks = 0;
  autoTimer = setInterval(() => {
    if (!visible() || !autoOn()) return;
    autoTicks++;
    if (nativeAutoMode()) { autoNow().catch(() => {}); return; }
    // Browser: a fix every few minutes; in between, settle what is waiting (an arrival's dwell).
    if (autoTicks % Math.round(CHECK_EVERY_MS / AUTO_TICK_MS) === 0) autoFixCheck().catch(() => {});
    else if (DEV.loadLocal(me()).rest?.length) runAuto([]).catch(() => {});
  }, AUTO_TICK_MS);
}

/** What the time clock shows about Automatic day. */
export async function autoStatus() {
  if (!ctx || !me()) return { on: false };
  const status = nativeArmed ? await DEV.nativeStatus() : null;
  return { on: autoOn(), prefs: prefs(), native: nativeAutoMode(), armed: !!status?.armed, moving: !!status?.moving, odoM: status?.odoM ?? null, authorization: status?.authorization || null, notifications: status?.notifications ?? null };
}

// ---- background checks --------------------------------------------------------------------

/** Take a fix now and look for a departure or an arrival (browser, foreground). */
export async function checkNow() {
  if (!ctx || busy) return null;
  if (autoOn()) {
    busy = true;
    try { return await autoFixCheck(); } finally { busy = false; }
  }
  const open = openEntry(ctx.store, me());
  if (!open || !granted() || !visible()) return null;
  busy = true;
  try {
    const { fix } = await shiftFix(open);
    if (!fix) return null;
    const cur = ctx.store.get('timeEntries', open.id);
    recordPoint(ctx.store, { entry: cur, fix, source: 'check' });
    const sug = travelSuggestion(cur, fix, sites());
    if (sug) suggest(cur, sug, fix);
    return sug;
  } finally { busy = false; }
}

function suggest(open, sug, fix) {
  if (sug.type === 'left') {
    offer({ key: `left:${open.id}`, text: `You left ${job(sug.jobId)?.number || 'the job site'} (${fmtDistance(sug.distanceM)} away) at ${ctx.ui.fmtTime(sug.at)}. Travelling?`,
      primary: 'Start travel', icon: 'truck', run: () => startTravelFlow(ctx, { at: sug.at, fix }) });
  } else if (sug.type === 'arrived') {
    offer({ key: `arr:${open.id}:${sug.jobId}`, text: `You're at ${jobLabel(sug.jobId)}. Start work here?`,
      primary: 'Start work here', icon: 'play', run: () => arriveFlow(ctx, { jobId: sug.jobId, at: sug.at, fix }) });
  }
}

/** iOS: turn what the geofence saw while the app was closed into one suggestion (with Automatic day: apply it). */
async function catchUp() {
  if (!ctx || !isNative()) return;
  if (autoOn()) { await autoNow(); return; }
  const open = openEntry(ctx.store, me());
  const events = await drainGeofenceEvents();
  if (!open || !events.length) return;
  for (const e of events) {
    if (Number.isFinite(e.lat) && Number.isFinite(e.lng) && e.at >= open.clockIn) {
      recordPoint(ctx.store, { entry: ctx.store.get('timeEntries', open.id), fix: { at: e.at, lat: e.lat, lng: e.lng, accuracyM: e.accuracyM ?? null, source: 'native' }, source: e.type === 'enter' || e.type === 'exit' ? e.type : 'significant', siteId: e.siteId || null });
    }
  }
  const segs = buildTravelSegments(events, sites(), {
    start: { at: open.clockIn, kind: open.kind === 'travel' ? 'travel' : 'work', jobId: open.jobId, fromJobId: open.travelFromJobId || null }, end: new Date().toISOString(),
  });
  if (segs.length < 2) return;
  const words = segs.map((s) => (s.kind === 'travel' ? `travel ${Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60000)} min` : `${job(s.jobId)?.number || 'work'} from ${ctx.ui.fmtTime(s.start)}`));
  offer({ key: `bg:${open.id}:${segs.length}:${segs.at(-1).start}`, text: `While the app was closed: ${words.join(', then ')}.`, primary: 'Update my time', icon: 'check',
    run: () => { applySegments(ctx.store, ctx.store.get('timeEntries', open.id), segs); ctx.ui.toast('Time updated from your arrivals and departures', 'success'); refresh(); } });
}

// ---- suggestion bar ------------------------------------------------------------------------

function offer(s) {
  if (dismissed.has(s.key)) return;
  const { h } = ctx.ui;
  hideBar();
  bar = h('div', { class: 'loc-suggest no-print', role: 'status', 'aria-live': 'polite', dataset: { key: s.key } },
    ctx.ui.icon('map-pin', 18), h('span', { class: 'grow' }, s.text),
    h('div', { class: 'row loc-suggest-actions' },
      ctx.ui.button('Not now', { variant: 'ghost', size: 'sm', onClick: () => { dismissed.add(s.key); hideBar(); } }),
      ctx.ui.button(s.primary, { variant: 'primary', size: 'sm', icon: s.icon, onClick: async () => { dismissed.add(s.key); hideBar(); await s.run(); } })));
  document.body.append(bar);
  for (const fn of listeners) { try { fn(s); } catch (e) { console.error(e); } }
}
function hideBar() { bar?.remove(); bar = null; }

// ---- lifecycle -----------------------------------------------------------------------------

/** Start or stop watching to match the clock and Automatic day. */
export function refresh() {
  if (!ctx) return;
  if (autoOn()) {
    hideBar();
    if (timer) { clearInterval(timer); timer = null; }
    if (nativeAutoMode()) armNative().catch((e) => console.error(e));
    else if (isNative()) legacyNative(); // an older app build: shift-mode watching, applied by the rules
    startAutoTimer();
    if (Date.now() - suppliersAt > 6 * 3_600_000) {
      suppliersAt = Date.now();
      DEV.refreshSupplierSites(ctx).then(() => { if (nativeAutoMode()) armNative().catch(() => {}); }).catch(() => {});
    }
    return;
  }
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (armedKey || nativeArmed) disarm().catch(() => {});
  const open = openEntry(ctx.store, me());
  const on = !!open && granted();
  if (!on) {
    if (timer) { clearInterval(timer); timer = null; }
    if (geofenceShift || (isNative() && !geofenceMatched)) { geofenceShift = null; geofenceMatched = true; stopGeofence(); }
    if (!open) hideBar();
    return;
  }
  if (isNative()) legacyNative();
  else if (!timer) {
    timer = setInterval(() => { checkNow().catch(() => {}); }, CHECK_EVERY_MS);
  }
}

/** Shift-mode watching in the iOS app: the job sites while a shift is open. */
function legacyNative() {
  const open = openEntry(ctx.store, me());
  geofenceMatched = true;
  if (!open) { if (geofenceShift) { geofenceShift = null; stopGeofence(); } return; }
  if (geofenceShift !== open.id) {
    geofenceShift = open.id;
    const last = ctx.store.list('locationPoints', (p) => p.timeEntryId === open.id).sort((a, b) => b.at.localeCompare(a.at))[0];
    startGeofence(open.id, pickRegions(sites(), last));
  }
}

/** Drop this device's copies of points past the company's retention (not synced: the server does its own). */
function pruneLocal() {
  const old = expiredPoints(ctx.store.list('locationPoints'), ctx.store.settings());
  for (const p of old) ctx.store.applyRemote('locationPoints', p.id, null, ctx.store.version('locationPoints', p.id));
}

/** Called once by the app shell. */
export function startShiftTracker(c) {
  ctx = c;
  c.store.on('timeEntries', () => refresh());
  c.store.on('locationConsents', () => refresh());
  c.store.on('settings', () => refresh());
  c.store.on('jobs', () => { if (autoOn()) refresh(); });
  document.addEventListener('visibilitychange', () => {
    if (!visible()) return;
    catchUp().catch(() => {});
    checkNow().catch(() => {});
  });
  // iOS: crossings while the app is open arrive at once; apply them.
  const g = nativeGeofence();
  if (g?.addListener && !geofenceListener) {
    try { geofenceListener = g.addListener('geofence', () => { if (autoOn()) setTimeout(() => autoNow().catch(() => {}), 500); }); } catch { /* older build */ }
  }
  try { pruneLocal(); } catch (e) { console.error(e); }
  refresh();
  catchUp().catch(() => {});
  if (autoOn() && !isNative()) autoFixCheck().catch(() => {});
  // The phone may still be armed from before (Automatic day since turned off, consent withdrawn,
  // the company turned it off, someone else signed in): it stops here.
  if (!autoOn()) DEV.nativeStatus().then((st) => { if (st?.armed && !autoOn()) DEV.disarmNative(); }).catch(() => {});
  return api;
}

/**
 * Sign-out, crew hand-back, company switch: stop watching before the page goes. The next page
 * may belong to someone else (or no one), and this person's shift is no longer on this screen.
 */
export async function stopShiftTracker() {
  if (timer) { clearInterval(timer); timer = null; }
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  hideBar();
  geofenceShift = null;
  await stopGeofence();
  await disarm();
}

/** Automatic day was turned on or off, or its settings changed, on this device. */
export function autoChanged() {
  armedKey = armedKey ? 'changed' : null; // re-armed (or disarmed) on the refresh below
  refresh();
  if (autoOn()) {
    if (!isNative()) autoFixCheck().catch(() => {});
    else autoNow().catch(() => {});
  }
}

export const api = {
  checkNow, refresh, clockInFlow, clockOutFlow, startTravelFlow, arriveFlow, suggestArrival, stop: stopShiftTracker,
  runAuto, autoNow, autoStatus, autoChanged,
  onSuggestion(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  onAuto(fn) { autoListeners.add(fn); return () => autoListeners.delete(fn); },
  get watching() { return !!timer || !!geofenceShift || !!autoTimer || nativeArmed; },
};
