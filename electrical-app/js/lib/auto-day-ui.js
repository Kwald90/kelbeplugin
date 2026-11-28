// Automatic day settings, under Time clock > My location (#/time/location): the worker's own
// switch, set up like an iOS settings screen in four short steps: 1. home ("I'm at home now" or a
// typed address; kept only on this device), 2. work days and hours, 3. notifications (iPhone app),
// 4. a plain-language summary of what is tracked. Then one big "Turn on Automatic day". And, for the
// office under Time clock > Settings, the supplier stops: each supplier's address found on the map so
// the phone can tell a stop at EECOL from a stop anywhere else. lib/auto-day-device.js stores the
// device settings.
import { loadPrefs, savePrefs, forgetDevice, companyAllows, windowText, disarmNative, requestNotifications, nativeArmedMode, vendorSite } from './auto-day-device.js';
import { locationState, locationSettings } from './location-policy.js';
import { ensureConsent } from './location-ui.js';
import { getFix, fixProblem, isNative } from './location.js';
import { geocodeAddress } from './geocode.js';
import { clampRadius } from './geo.js';

const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const HOME_RADII = [80, 120, 200, 300];

/** An iOS switch (role=switch). Shared change wanted: a ui.switch component. */
function toggle(ui, { on, label, onChange, name }) {
  const { h } = ui;
  const b = h('button', { type: 'button', class: ['clk-switch', on ? 'on' : null], role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, name,
    onClick: () => { const next = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(next)); b.classList.toggle('on', next); ui.haptic('selection'); onChange(next); } },
  h('span', { class: 'clk-switch-thumb', 'aria-hidden': 'true' }));
  return b;
}

/**
 * The worker's Automatic day screen. `tracker` is lib/shift-tracker.js's api (autoChanged, autoStatus).
 * @param {{ store, ui, auth, app }} ctx
 */
export function autoDayCard(ctx, employeeId, { tracker } = {}) {
  const { store, ui } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'auto-day', 'aria-label': 'Automatic day' });
  const changed = () => { tracker?.autoChanged?.(); draw(); };
  const device = () => (isNative() ? 'phone' : 'browser');
  const intro = 'No tapping: leaving home on a work day clocks you in as paid travel, arriving at a job site or a supplier switches you between work and travel, and getting home clocks you out. Fix anything in Your day on the clock.';

  function draw() {
    const settings = store.settings();
    const p = loadPrefs(employeeId);
    const state = locationState(store.list('locationConsents'), employeeId, settings);
    const allowed = companyAllows(settings);
    const on = p.on && p.home && allowed && state === 'granted';
    if (!employeeId || !locationSettings(settings).enabled || !allowed) {
      const why = !employeeId ? 'Pick who is using this device first.' : !allowed && locationSettings(settings).enabled ? 'Your company has turned Automatic day off.' : 'Your company has location turned off.';
      ui.clear(host).append(ui.statusCard({ tone: 'neutral', icon: 'zap', eyebrow: 'Automatic day', title: 'Not available', meta: `${why} ${intro}`, dataset: { auto: 'unavailable' } }));
      return;
    }
    const status = h('div', { class: 'auto-status', role: 'status' });
    const card = ui.statusCard({ tone: on ? 'success' : 'neutral', icon: 'zap', eyebrow: on ? 'Automatic day is on' : 'Automatic day is off', label: 'Automatic day',
      title: on ? 'No tapping in and out' : 'Let your phone keep your time',
      meta: on ? `${windowText(p)}. Leaving home starts your day; getting home ends it.` : intro, children: status, dataset: { auto: on ? 'on' : 'off' } });

    // 1. Home
    const home = ui.listGroup({ header: on ? 'Home' : '1. Your home', className: 'auto-home', footer: `Kept only on this ${device()} and never sent to the company.` },
      p.home ? ui.listRow({ icon: 'home', tone: 'green', title: 'Home is set', subtitle: `${p.home.label || 'From your location'} · ${p.home.radiusM} m circle`, multiline: true }) : null,
      ui.listRow({ icon: 'map-pin', tone: 'blue', title: "I'm at home now", onClick: atHome, chevron: false, dataset: { autoAction: 'here' } }),
      ui.listRow({ icon: 'search', tone: 'gray', title: 'Type my address', onClick: typeAddress, chevron: false, dataset: { autoAction: 'address' } }),
      p.home ? ui.listRow({ icon: 'circle', tone: 'teal', title: 'Home circle', value: `${p.home.radiusM} m`, onClick: () => radiusSheet(p), dataset: { autoAction: 'radius' } }) : null,
      p.home ? ui.listRow({ title: 'Forget my home', danger: true, onClick: forget, dataset: { autoAction: 'forget' } }) : null);

    // 2. Work days and hours
    const days = ui.listGroup({ header: on ? 'Work days and hours' : '2. Work days and hours', className: 'auto-window',
      footer: 'Leaving home inside these hours on a work day starts your day. Going home (for lunch, or at the end of the day) clocks you out whatever the time. On other days and hours nothing happens.' },
    ui.listRow({ icon: 'calendar', tone: 'red', title: 'Work days', value: dayText(p.days), onClick: () => daysSheet(p), dataset: { autoAction: 'days' } }),
    ui.listRow({ icon: 'clock', tone: 'orange', title: 'Leaving home between', value: `${p.start} – ${p.end}`, onClick: () => hoursSheet(p), dataset: { autoAction: 'hours' } }));

    // 3. Notifications
    const notify = ui.listGroup({ header: on ? 'Notifications' : '3. Notifications', className: 'auto-notify',
      footer: isNative() ? 'A notification says each change, like “Left home 7:12 · travelling, clocked in”.' : 'Notifications come from the Fishtape iPhone app. In a browser, changes show when you open the app.' },
    isNative()
      ? ui.listRow({ icon: 'bell', tone: 'red', title: 'Tell me at each change', accessory: toggle(ui, { on: p.notify, label: 'Tell me with a notification at each change', name: 'autoNotify', onChange: setNotify }) })
      : ui.listRow({ icon: 'bell', tone: 'gray', title: 'Notifications', value: 'iPhone app only' }));

    // 4. What is tracked, in plain words
    const fact = (icon, tone, title, subtitle) => ui.listRow({ icon, tone, title, subtitle, multiline: true });
    const summary = ui.listGroup({ header: on ? 'What is tracked' : '4. What is tracked', className: 'auto-summary',
      footer: isNative()
        ? 'Needs Location set to "Always" for Fishtape, so the phone can see you leave home with the app closed.'
        : 'In a web browser this only works while Fishtape is open on your screen, without km. Use the Fishtape iPhone app for a fully automatic day.' },
    fact('truck', 'blue', 'Leaving home on a work day starts paid travel', 'The km are counted while you drive. Only the total is kept, never the route.'),
    fact('wrench', 'green', 'Arriving at a job site switches you to work', 'Leaving it switches you back to travel.'),
    fact('box', 'purple', 'Supplier stops go to the next job', 'Time at EECOL, Gescan or Home Depot, and the drives around it, are billed to the job you go to next.'),
    fact('home', 'gray', 'Getting home clocks you out', 'Lunch at home is unpaid. Leaving again in your hours starts paid travel again.'),
    fact('eye-off', 'teal', 'Off the clock, only your home circle is watched', 'On your work days only. Your home never leaves this device.'));

    const off = on ? ui.listGroup({ className: 'auto-off' }, ui.listRow({ title: 'Turn off Automatic day', onClick: turnOff, chevron: false, dataset: { autoAction: 'off' } })) : null;
    const bar = on ? null : ui.actionBar({ label: 'Turn on Automatic day', icon: 'check', onClick: turnOn, dataset: { primary: 'auto-on' } });
    ui.clear(host).append(...[card, home, days, notify, summary, off, bar].filter(Boolean));
    if (on && tracker?.autoStatus) {
      tracker.autoStatus().then((s) => {
        if (!s?.native) { status.textContent = 'In this browser: only while Fishtape is open on screen.'; return; }
        const always = s.authorization === 'always';
        status.textContent = `${always ? 'Location permission: Always.' : 'Location permission is not "Always": open iPhone Settings > Fishtape > Location and choose Always, or the app cannot see you leave home with it closed.'}${s.moving ? ` Driving: ${(Number(s.odoM || 0) / 1000).toFixed(1)} km so far.` : ''}`;
      }).catch(() => {});
    }
  }

  const dayText = (list) => windowText({ ...loadPrefs(employeeId), days: list }).replace(/ \d\d:\d\d–\d\d:\d\d$/, '');

  /** Work days: a list with a check on each day, like the iOS alarm's Repeat. */
  function daysSheet(p) {
    const picked = new Set(p.days);
    const list = h('div');
    const paint = () => ui.clear(list).append(ui.listGroup({ footer: 'Pick at least one day.' }, WEEK_ORDER.map((i) => ui.listRow({
      title: DAY_LONG[i], onClick: () => { if (picked.has(i)) picked.delete(i); else picked.add(i); ui.haptic('selection'); paint(); }, chevron: false,
      accessory: picked.has(i) ? ui.icon('check', 18) : null, label: `${DAY_LONG[i]}${picked.has(i) ? ', work day' : ''}`, dataset: { day: String(i) } }))));
    paint();
    const s = ui.openSheet({ title: 'Work days', body: list, actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Save', { variant: 'primary', onClick: () => {
        if (!picked.size) { ui.toast('Pick at least one work day.', 'error'); return; }
        savePrefs(employeeId, { days: [...picked].sort() });
        s.close();
        ui.toast(`Work days saved: ${windowText(loadPrefs(employeeId))}`, 'success');
        changed();
      } })] });
  }

  function hoursSheet(p) {
    ui.formSheet({
      title: 'Leaving home between', submitLabel: 'Save',
      fields: [
        { label: 'Earliest', name: 'autoStart', type: 'time', value: p.start, required: true },
        { label: 'Latest', name: 'autoEnd', type: 'time', value: p.end, required: true },
      ],
      extra: h('p', { class: 'muted loc-small', style: { margin: 0 } }, 'Leaving home inside these hours on a work day starts your day. Outside them nothing happens.'),
      onSubmit(v) {
        if (!v.autoStart || !v.autoEnd) { ui.toast('Set both times.', 'error'); return false; }
        savePrefs(employeeId, { start: v.autoStart, end: v.autoEnd });
        ui.toast(`Work days saved: ${windowText(loadPrefs(employeeId))}`, 'success');
        changed();
      },
    });
  }

  function radiusSheet(p) {
    const s = ui.openSheet({ title: 'Home circle', subtitle: 'Bigger is steadier; smaller notices you leave sooner.', body: ui.listGroup({},
      HOME_RADII.map((r) => ui.listRow({ title: `${r} m`, chevron: false, accessory: p.home.radiusM === r ? ui.icon('check', 18) : null, onClick: () => {
        savePrefs(employeeId, { home: { ...loadPrefs(employeeId).home, radiusM: clampRadius(r, 120) } });
        s.close();
        changed();
      } }))) });
  }

  async function setNotify(next) {
    savePrefs(employeeId, { notify: next });
    if (next && nativeArmedMode()) await requestNotifications();
    ui.toast(next ? 'You will get a notification at each change' : 'No notifications', 'success');
    changed();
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
 * needs the invoices permission (the same as editing them under Purchasing). Each row opens a sheet
 * with Find / Remove (also a swipe on the row).
 */
export function supplierStopsCard(ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'supplier-stops' });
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
  const find = async (v) => { await locate(v); draw(); };
  const drop = (v) => { store.update('vendors', v.id, { site: null }); ui.toast(`${v.name || 'Supplier'} is no longer a stop`); draw(); };

  function vendorSheet(v) {
    const site = vendorSite(v, radius());
    const s = ui.openSheet({ title: v.name || 'Supplier', subtitle: site ? 'Supplier stop' : 'Not a stop yet', body: h('div', { class: 'stack' },
      ui.listGroup({ footer: canEdit ? null : 'Finding supplier addresses needs the purchasing (invoices) permission.' },
        ui.listRow({ icon: 'map-pin', tone: 'red', title: 'Address', subtitle: v.address || 'No address. Add it under Purchasing.', multiline: true }),
        site ? ui.listRow({ icon: 'circle', tone: 'teal', title: 'Found at', subtitle: `${v.site.label || `${site.lat.toFixed(4)}, ${site.lng.toFixed(4)}`} · ${site.radiusM} m circle`, multiline: true }) : null),
      canEdit && (v.address || site) ? ui.listGroup({},
        v.address ? ui.listRow({ icon: 'search', tone: 'blue', title: site ? 'Find the address again' : 'Find it on the map', chevron: false, onClick: () => { s.close(); find(v); } }) : null,
        site ? ui.listRow({ title: 'Remove this stop', danger: true, onClick: () => { s.close(); drop(v); } }) : null) : null) });
  }

  function draw() {
    const vendors = store.list('vendors', (v) => v.active !== false).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const todo = vendors.filter((v) => (v.address || '').trim().length >= 4 && !vendorSite(v) && !subtrade(v));
    const rows = vendors.map((v) => {
      const site = vendorSite(v, radius());
      return ui.listRow({ icon: 'box', tone: site ? 'purple' : 'gray', title: v.name || 'Supplier', dataset: { vendor: v.id },
        subtitle: site ? `${v.site.label || `${site.lat.toFixed(4)}, ${site.lng.toFixed(4)}`} · ${site.radiusM} m` : (v.address || 'No address'),
        badge: site ? ui.badge('stop', 'success') : ui.badge(v.address ? 'not found yet' : 'no address', 'neutral'),
        onClick: () => vendorSheet(v),
        swipe: canEdit ? [v.address && !site ? { label: 'Find', icon: 'search', tone: 'info', onClick: () => find(v) } : null, site ? { label: 'Remove', icon: 'x', tone: 'danger', onClick: () => drop(v) } : null] : [] });
    });
    const findAll = canEdit && todo.length ? ui.button(`Find all (${todo.length})`, { size: 'sm', variant: 'ghost', icon: 'search', onClick: async () => {
      let n = 0;
      for (const v of todo) if (await locate(v, { quiet: true })) n++;
      ui.toast(`Found ${n} of ${todo.length}`, n ? 'success' : 'error');
      draw();
    } }) : null;
    ui.clear(host).append(ui.listGroup({ header: 'Supplier stops', label: 'Supplier stops for Automatic day', action: findAll,
      footer: `For Automatic day: a stop at one of these suppliers (EECOL, Gescan, Nedco, Home Depot...) is billed to the job the worker drives to next. Each address is looked up once with Natural Resources Canada's address service. Workers' phones get only the name and the circle.${canEdit ? '' : ' Finding supplier addresses needs the purchasing (invoices) permission.'}` },
    vendors.length ? rows : ui.listRow({ icon: 'box', tone: 'gray', title: 'No suppliers yet', subtitle: canEdit ? 'Add them under Purchasing with their address.' : null })));
  }
  draw();
  return host;
}
