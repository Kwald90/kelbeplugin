// Automatic day settings, under Time clock > My location: the worker's own switch, their home
// (kept only on this device), their work days and hours. And, for the office under Time clock >
// Settings, the supplier stops: each supplier's address found on the map so the phone can tell a
// stop at EECOL from a stop anywhere else. lib/auto-day-device.js stores the device settings.
import { loadPrefs, savePrefs, forgetDevice, companyAllows, windowText, disarmNative, requestNotifications, nativeArmedMode, vendorSite } from './auto-day-device.js';
import { locationState, locationSettings } from './location-policy.js';
import { ensureConsent } from './location-ui.js';
import { getFix, fixProblem, isNative } from './location.js';
import { geocodeAddress } from './geocode.js';
import { clampRadius } from './geo.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOME_RADII = [80, 120, 200, 300];

/**
 * The worker's Automatic day card. `tracker` is lib/shift-tracker.js's api (autoChanged, autoStatus).
 * @param {{ store, ui, auth, app }} ctx
 */
export function autoDayCard(ctx, employeeId, { tracker } = {}) {
  const { store, ui } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'card stack auto-day', 'aria-label': 'Automatic day' });
  const changed = () => { tracker?.autoChanged?.(); draw(); };

  function draw() {
    const settings = store.settings();
    const p = loadPrefs(employeeId);
    const state = locationState(store.list('locationConsents'), employeeId, settings);
    const allowed = companyAllows(settings);
    const head = h('div', { class: 'row' }, h('h3', { class: 'grow', style: { margin: 0 } }, 'Automatic day'),
      ui.badge(p.on && p.home && allowed && state === 'granted' ? 'on' : 'off', p.on && p.home && allowed && state === 'granted' ? 'success' : 'neutral'));
    const intro = h('p', { style: { margin: 0 } }, 'No tapping: leaving home on a work day clocks you in as paid travel, arriving at a job site or a supplier switches you between work and travel, and getting home clocks you out. Fix anything in Your day on the Clock tab.');
    if (!employeeId) { ui.clear(host).append(head, intro, h('p', { class: 'muted' }, 'Pick who is using this device first.')); return; }
    if (!locationSettings(settings).enabled || !allowed) {
      ui.clear(host).append(head, intro, h('p', { class: 'muted', style: { margin: 0 } }, !allowed && locationSettings(settings).enabled ? 'Your company has turned Automatic day off.' : 'Your company has location turned off.'));
      return;
    }
    const homeLine = p.home
      ? h('p', { class: 'auto-home', style: { margin: 0 } }, ui.icon('home', 16), ` Home is set (${p.home.label || 'from your location'}), ${p.home.radiusM} m circle. It is kept only on this ${isNative() ? 'phone' : 'browser'} and never sent to the company.`)
      : h('p', { class: 'muted', style: { margin: 0 } }, 'Set your home first. It is kept only on this device and never sent to the company.');
    const radius = h('select', { class: 'input', name: 'homeRadius', 'aria-label': 'Home circle', onChange: (e) => { if (p.home) { savePrefs(employeeId, { home: { ...p.home, radiusM: clampRadius(e.target.value, 120) } }); changed(); } } },
      HOME_RADII.map((r) => h('option', { value: String(r), selected: (p.home?.radiusM || 120) === r }, `${r} m`)));
    const homeActions = h('div', { class: 'row auto-actions' },
      ui.button("I'm at home now", { size: 'sm', icon: 'map-pin', onClick: atHome }),
      ui.button('Type my address', { size: 'sm', variant: 'ghost', icon: 'search', onClick: typeAddress }),
      p.home ? h('label', { class: 'row auto-radius' }, h('span', { class: 'muted' }, 'Circle'), radius) : null,
      p.home ? ui.button('Forget my home', { size: 'sm', variant: 'ghost danger', onClick: forget }) : null);
    const days = h('div', { class: 'row auto-days', role: 'group', 'aria-label': 'Work days' },
      DAY_NAMES.map((n, i) => h('label', { class: 'auto-day-box' }, h('input', { type: 'checkbox', name: `day${i}`, checked: p.days.includes(i) }), h('span', null, n))));
    const start = h('input', { class: 'input', type: 'time', name: 'autoStart', value: p.start, 'aria-label': 'Earliest start' });
    const end = h('input', { class: 'input', type: 'time', name: 'autoEnd', value: p.end, 'aria-label': 'Latest start' });
    const notify = isNative() ? h('label', { class: 'field check' }, h('input', { type: 'checkbox', name: 'autoNotify', checked: p.notify }), h('span', null, 'Tell me with a notification at each change')) : null;
    const saveDays = () => {
      const picked = DAY_NAMES.map((_, i) => i).filter((i) => days.querySelector(`input[name=day${i}]`).checked);
      if (!picked.length) { ui.toast('Pick at least one work day.', 'error'); return; }
      if (!start.value || !end.value) { ui.toast('Set both times.', 'error'); return; }
      savePrefs(employeeId, { days: picked, start: start.value, end: end.value, ...(notify ? { notify: notify.querySelector('input').checked } : {}) });
      ui.toast(`Work days saved: ${windowText(loadPrefs(employeeId))}`, 'success');
      changed();
    };
    const on = p.on && p.home && state === 'granted';
    const toggle = on
      ? ui.button('Turn off Automatic day', { variant: 'ghost', onClick: turnOff })
      : ui.button('Turn on Automatic day', { variant: 'primary', icon: 'check', onClick: turnOn });
    const status = h('div', { class: 'muted loc-small auto-status', role: 'status' });
    ui.clear(host).append(head, intro, homeLine, homeActions,
      h('div', { class: 'stack auto-window' },
        h('strong', null, 'Work days'),
        days,
        h('div', { class: 'row auto-times' }, h('label', { class: 'row' }, h('span', { class: 'muted' }, 'Leaving home between'), start), h('label', { class: 'row' }, h('span', { class: 'muted' }, 'and'), end)),
        h('p', { class: 'muted loc-small', style: { margin: 0 } }, 'Leaving home inside these hours on a work day starts your day. Going home (for lunch, or at the end of the day) clocks you out whatever the time. On other days and hours nothing happens.'),
        notify,
        h('div', null, ui.button('Save work days', { size: 'sm', onClick: saveDays }))),
      h('div', { class: 'row' }, toggle),
      status,
      h('p', { class: 'muted loc-small', style: { margin: 0 } }, isNative()
        ? 'Needs Location set to "Always" for Fishtape, so the phone can see you leave home with the app closed. Off the clock it watches only your home circle, on your work days; while you drive on the clock it adds up the kilometres and keeps only the total.'
        : 'In a web browser this only works while Fishtape is open on your screen. Use the Fishtape iPhone app for a fully automatic day.'));
    if (on && tracker?.autoStatus) {
      tracker.autoStatus().then((s) => {
        if (!s?.native) { status.textContent = `On: ${windowText(p)}.`; return; }
        const always = s.authorization === 'always';
        status.textContent = `On: ${windowText(p)}. ${always ? 'Location permission: Always.' : 'Location permission is not "Always": open iPhone Settings > Fishtape > Location and choose Always, or the app cannot see you leave home with it closed.'}${s.moving ? ` Driving: ${(Number(s.odoM || 0) / 1000).toFixed(1)} km so far.` : ''}`;
      }).catch(() => {});
    }
  }

  async function atHome() {
    const r = await getFix({ maximumAgeMs: 0 });
    if (!r.ok) { ui.toast(fixProblem(r.reason), 'error', 4000); return; }
    if (Number(r.fix.accuracyM) > 150) { ui.toast(`That fix is only good to ${r.fix.accuracyM} m. Step outside or try again in a minute.`, 'error', 4000); return; }
    // Straight to this device's settings: never a location point, never sent anywhere.
    savePrefs(employeeId, { home: { lat: r.fix.lat, lng: r.fix.lng, radiusM: loadPrefs(employeeId).home?.radiusM || 120, label: `set ${ui.fmtDate(new Date(), { month: 'short', day: 'numeric' })} from your location`, setAt: new Date().toISOString() } });
    ui.toast('Home set on this device', 'success');
    changed();
  }

  async function typeAddress() {
    const addr = await ui.promptDialog('Your home address. It is looked up once with Natural Resources Canada\'s address service; the result stays on this device.', { title: 'Home address', okLabel: 'Find it' });
    if (!addr) return;
    try {
      const [best] = await geocodeAddress(addr, { province: store.settings().company?.province });
      savePrefs(employeeId, { home: { lat: best.lat, lng: best.lng, radiusM: loadPrefs(employeeId).home?.radiusM || (best.approximate ? 200 : 120), label: best.label, setAt: new Date().toISOString() } });
      ui.toast(best.approximate ? `Found (approximate): ${best.label}. Use "I'm at home now" when you are home for a better circle.` : `Home set: ${best.label}`, best.approximate ? 'info' : 'success', 5000);
      changed();
    } catch (e) { ui.toast(e.message, 'error', 4000); }
  }

  async function forget() {
    if (!(await ui.confirmDialog('Forget your home and turn Automatic day off on this device?', { title: 'Forget my home', okLabel: 'Forget' }))) return;
    await disarmNative();
    forgetDevice(employeeId);
    ui.toast('Home forgotten. Automatic day is off.', 'success');
    changed();
  }

  async function turnOn() {
    const p = loadPrefs(employeeId);
    if (!p.home) { ui.toast('Set your home first: "I\'m at home now" or type your address.', 'error', 4000); return; }
    const state = await ensureConsent(ctx, employeeId);
    if (state !== 'granted') { ui.toast('Automatic day needs location while you are clocked in. Allow it first.', 'error', 4000); draw(); return; }
    savePrefs(employeeId, { on: true });
    if (nativeArmedMode() && p.notify) await requestNotifications();
    ui.toast(`Automatic day is on: ${windowText(p)}`, 'success', 3500);
    changed();
  }

  async function turnOff() {
    savePrefs(employeeId, { on: false });
    await disarmNative();
    ui.toast('Automatic day is off. Clock in and out yourself.', 'success');
    changed();
  }

  draw();
  return host;
}

/**
 * Office: suppliers' addresses on the map, for Automatic day supplier stops. Writing suppliers
 * needs the invoices permission (the same as editing them under Purchasing).
 */
export function supplierStopsCard(ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'card stack supplier-stops' });
  const canEdit = auth.can('invoices');
  const radius = () => locationSettings(store.settings()).defaultRadiusM;
  const subtrade = (v) => v.t5018 === true || v.meSubtrade === true;

  async function locate(v, { quiet = false } = {}) {
    try {
      const [best] = await geocodeAddress(v.address, { province: store.settings().company?.province });
      store.update('vendors', v.id, { site: { lat: best.lat, lng: best.lng, radiusM: clampRadius(v.site?.radiusM, radius()), source: 'geocode', label: best.label, setAt: new Date().toISOString(), setBy: auth.current().id || null } }, { summary: `supplier stop for ${v.name}` });
      if (!quiet) ui.toast(`${v.name}: ${best.label}${best.approximate ? ' (approximate)' : ''}`, 'success');
      return true;
    } catch (e) { if (!quiet) ui.toast(`${v.name}: ${e.message}`, 'error', 4000); return false; }
  }

  function draw() {
    const vendors = store.list('vendors', (v) => v.active !== false).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const todo = vendors.filter((v) => (v.address || '').trim().length >= 4 && !vendorSite(v) && !subtrade(v));
    const rows = vendors.map((v) => {
      const site = vendorSite(v, radius());
      return h('div', { class: 'list-row', dataset: { vendor: v.id } },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, v.name || 'Supplier'),
          h('div', { class: 'meta' }, site ? `${v.site.label || `${site.lat.toFixed(4)}, ${site.lng.toFixed(4)}`} · ${site.radiusM} m` : (v.address || 'No address'))),
        site ? ui.badge('stop', 'success') : ui.badge(v.address ? 'not found yet' : 'no address', 'neutral'),
        canEdit && v.address && !site ? ui.button('Find', { size: 'sm', icon: 'search', onClick: async () => { await locate(v); draw(); } }) : null,
        canEdit && site ? ui.button('Remove', { size: 'sm', variant: 'ghost', onClick: () => { store.update('vendors', v.id, { site: null }); draw(); } }) : null);
    });
    ui.clear(host).append(
      h('div', { class: 'row' }, h('h3', { class: 'grow', style: { margin: 0 } }, 'Supplier stops for Automatic day'),
        canEdit && todo.length ? ui.button(`Find all (${todo.length})`, { size: 'sm', icon: 'search', onClick: async () => {
          let n = 0;
          for (const v of todo) if (await locate(v, { quiet: true })) n++;
          ui.toast(`Found ${n} of ${todo.length}`, n ? 'success' : 'error');
          draw();
        } }) : null),
      h('p', { class: 'muted loc-small', style: { margin: 0 } }, 'A stop at one of these suppliers (EECOL, Gescan, Nedco, Home Depot...) is billed to the job the worker drives to next. Each address is looked up once with Natural Resources Canada\'s address service. Workers\' phones get only the name and the circle.'),
      vendors.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'muted', style: { margin: 0 } }, canEdit ? 'No suppliers yet. Add them under Purchasing with their address.' : 'No suppliers yet.'),
      canEdit ? null : h('p', { class: 'muted loc-small', style: { margin: 0 } }, 'Finding supplier addresses needs the purchasing (invoices) permission.'));
  }
  draw();
  return host;
}
