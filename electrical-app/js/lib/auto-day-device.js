// Automatic day on this device: the worker's own settings (on or off, home, work days and hours),
// what the engine keeps between runs, the places it watches (job sites and suppliers), and the
// iOS plugin's "armed" mode. lib/auto-day.js has the rules; lib/shift-tracker.js runs them.
//
// Home never leaves the device. It is kept in this browser's localStorage (and, in the iOS app,
// handed to the FishtapeGeofence plugin, which keeps it in UserDefaults so it works with the app
// closed). It is not a store collection, so it is never synced, backed up to the server or
// exported, and no location point is ever made from it (docs/compliance/privacy.md).
//
// FishtapeGeofence armed mode (mobile/ios/App/App/Plugins/FishtapeGeofencePlugin.swift):
//   arm({ employeeId, home: { lat, lng, radiusM }, days: [0-6], start: 'HH:MM', end: 'HH:MM', dwellMin,
//         candidates: [{ id, kind: 'job'|'supplier', name, lat, lng, radiusM }], notify })
//                                -> { armed, authorization, notifications }
//   disarm() -> {}                stops everything Automatic day watches and drops its events
//   setClock({ onClock, kind })   the worker clocked in or out by hand
//   status() -> { ..., armed, onClock, moving, odoM, employeeId }
//   events() -> { events }         also returns the armed-mode events (homeExit, siteEnter, ...)
//   requestNotifications() -> { granted }
import { autoRules, AUTO_DEFAULTS } from './auto-day.js';
import { clampRadius, validLatLng, sitesOf } from './geo.js';
import { locationSettings } from './location-policy.js';
import { isNative, nativeGeofence } from './location.js';

const PREFS = (emp) => `ft.autoday.v1.${emp}`;
const LOCAL = (emp) => `ft.autoday.state.v1.${emp}`;
export const SUPPLIERS_META = 'autoday.suppliers';
const ls = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const readJson = (k) => { try { const v = ls()?.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } };
const writeJson = (k, v) => { try { if (v == null) ls()?.removeItem(k); else ls()?.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

// ---- the worker's settings ---------------------------------------------------------------

/** This worker's Automatic day settings on this device, with defaults. */
export function loadPrefs(employeeId) {
  const raw = (employeeId && readJson(PREFS(employeeId))) || {};
  const r = autoRules(raw);
  const home = validLatLng(raw.home) ? { lat: Number(raw.home.lat), lng: Number(raw.home.lng), radiusM: clampRadius(raw.home.radiusM, 120), label: String(raw.home.label || '').slice(0, 200), setAt: raw.home.setAt || null } : null;
  return { on: raw.on === true, home, days: r.days, start: r.start, end: r.end, notify: raw.notify !== false, dwellMin: r.dwellMin, rejoinMin: r.rejoinMin, capHours: r.capHours };
}

/** Save (merge) this worker's settings. Returns the saved settings. */
export function savePrefs(employeeId, patch) {
  if (!employeeId) return null;
  const next = { ...(readJson(PREFS(employeeId)) || {}), ...patch };
  if (next.home) {
    // 5 decimals (about 1 m) is more than a home circle needs.
    const round = (n) => Math.round(Number(n) * 1e5) / 1e5;
    next.home = { lat: round(next.home.lat), lng: round(next.home.lng), radiusM: clampRadius(next.home.radiusM, 120), label: String(next.home.label || '').slice(0, 200), setAt: next.home.setAt || new Date().toISOString() };
  }
  writeJson(PREFS(employeeId), next);
  return loadPrefs(employeeId);
}

/** Forget everything Automatic day keeps on this device for this worker. */
export function forgetDevice(employeeId) {
  writeJson(PREFS(employeeId), null);
  writeJson(LOCAL(employeeId), null);
}

/** The engine's memory between runs (no coordinates: times, ids and the odometer). */
export const loadLocal = (employeeId) => (employeeId && readJson(LOCAL(employeeId))) || {};
export const saveLocal = (employeeId, v) => { if (employeeId) writeJson(LOCAL(employeeId), v); };

/** Is the company letting workers use it (Time clock settings, on unless the owner turned it off)? */
export const companyAllows = (settings) => { const s = locationSettings(settings); return s.enabled && s.autoDay !== false; };

/** On for this worker: their switch, a home set, and the company allows it. Consent is checked by the caller. */
export const autoReady = (prefs, settings) => !!prefs?.on && !!prefs.home && companyAllows(settings);

/** "Mon–Fri 05:00–15:00" */
export function windowText(prefs) {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const d = [...(prefs?.days || AUTO_DEFAULTS.days)].sort();
  const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  const days = !d.length ? 'no days' : d.length === 7 ? 'Every day' : run ? `${names[d[0]]}–${names[d.at(-1)]}` : d.map((x) => names[x]).join(', ');
  return `${days} ${prefs?.start || AUTO_DEFAULTS.start}–${prefs?.end || AUTO_DEFAULTS.end}`;
}

// ---- the places watched ----------------------------------------------------------------------

/** A supplier's stop as a site: { id, name, lat, lng, radiusM }, or null without coordinates. */
export function vendorSite(v, defaultRadiusM = 150) {
  if (!v?.id || v.active === false || !validLatLng(v.site)) return null;
  return { id: v.id, name: v.name || v.companyName || 'Supplier', lat: v.site.lat, lng: v.site.lng, radiusM: clampRadius(v.site.radiusM, clampRadius(defaultRadiusM)) };
}

/** Supplier stops: the suppliers on this device (office roles), else the list the server gave the crew. */
export function supplierSites(store) {
  const r = locationSettings(store.settings()).defaultRadiusM;
  const local = store.list('vendors').map((v) => vendorSite(v, r)).filter(Boolean);
  if (local.length) return local;
  return (store.meta(SUPPLIERS_META)?.suppliers || []).map((v) => vendorSite({ ...v, site: { lat: v.lat, lng: v.lng, radiusM: v.radiusM } }, r)).filter(Boolean);
}

/** Ask the server for the supplier stops (crew can't read suppliers themselves). Keeps the last answer. */
export async function refreshSupplierSites(ctx) {
  const { store, app } = ctx;
  if (!store.synced || !app?.api?.get) return supplierSites(store);
  try {
    const r = await app.api.get('/api/v1/location/stops');
    store.setMeta(SUPPLIERS_META, { at: new Date().toISOString(), suppliers: (r?.suppliers || []).slice(0, 500) });
  } catch { /* offline: keep the last list */ }
  return supplierSites(store);
}

const LIVE_JOB = new Set(['lead', 'scheduled', 'in-progress', 'on-hold']);

/** Job sites worth watching: jobs still running (or not set), with a site. */
export function jobSites(store) {
  const r = locationSettings(store.settings()).defaultRadiusM;
  return sitesOf(store.list('jobs', (j) => !j.status || LIVE_JOB.has(j.status)), r);
}

/** Everything the phone may watch while on the clock (it picks the nearest itself). */
export function candidates(store) {
  const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
  return [
    ...jobSites(store).map((s) => ({ id: s.id, kind: 'job', name: [jobs.get(s.id)?.number, jobs.get(s.id)?.title].filter(Boolean).join(' ').slice(0, 80) || 'Job site', lat: s.lat, lng: s.lng, radiusM: s.radiusM })),
    ...supplierSites(store).map((s) => ({ id: s.id, kind: 'supplier', name: String(s.name).slice(0, 80), lat: s.lat, lng: s.lng, radiusM: s.radiusM })),
  ].slice(0, 400);
}

// ---- the iOS plugin, armed mode --------------------------------------------------------------

/** The plugin when this app build has armed mode (an older build has only shift mode). */
export const nativeAuto = () => { const g = nativeGeofence(); return g && typeof g.arm === 'function' ? g : null; };

export async function armNative({ employeeId, prefs, candidates: list }) {
  const g = nativeAuto();
  if (!g || !prefs?.home) return null;
  try {
    return await g.arm({
      employeeId, home: { lat: prefs.home.lat, lng: prefs.home.lng, radiusM: prefs.home.radiusM }, days: prefs.days, start: prefs.start, end: prefs.end,
      dwellMin: prefs.dwellMin, rejoinMin: prefs.rejoinMin, capHours: prefs.capHours, candidates: list || [], notify: prefs.notify !== false,
    });
  } catch (e) { console.warn('auto day arm', e?.message || e); return null; }
}

export async function disarmNative() {
  const g = nativeAuto();
  if (!g) return;
  try { await g.disarm(); } catch { /* not armed */ }
}

export async function setNativeClock(onClock, kind = null) {
  const g = nativeAuto();
  if (!g) return;
  try { await g.setClock({ onClock: !!onClock, kind }); } catch { /* not armed */ }
}

export async function nativeStatus() {
  const g = nativeAuto();
  if (!g) return null;
  try { return await g.status(); } catch { return null; }
}

/** Ask once for notifications (at opt-in): "Left home 7:12 · travelling, clocked in". */
export async function requestNotifications() {
  const g = nativeAuto();
  if (!g?.requestNotifications) return false;
  try { return !!(await g.requestNotifications())?.granted; } catch { return false; }
}

export const nativeArmedMode = () => isNative() && !!nativeAuto();
