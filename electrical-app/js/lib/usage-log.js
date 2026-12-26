// Notices how the app is being used and tells the API, so Fishtape can help when somebody is stuck
// (docs/modules/activity.md): screens opened, buttons pressed, error messages, faults, taps that do nothing and
// searches that find nothing. Never what is typed. Each person is told once and can turn it off here or in
// Account; then nothing is sent and what was kept is deleted. Signed-in people only: not the demo, not a crew PIN.
import { cleanText, MAX_EVENTS, screenKey } from './usage.js';
import { api, apiFetch, session } from '../session.js';
import { isNativeApp } from './native.js';

const SEND_MS = 20_000, HOLD = 300, BATCH = 100;
const PRESSED = 'button.btn, a.btn, .segment, [role="tab"]';

const uuid = () => (globalThis.crypto?.randomUUID?.() || '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (globalThis.crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
const device = () => { const w = Math.min(globalThis.screen?.width || 1440, globalThis.screen?.height || 900); return w < 600 ? 'phone' : matchMedia('(pointer: coarse)').matches ? 'tablet' : 'computer'; };

export const usageChoice = () => session.me?.prefs?.usage || null; // 'on' | 'off' | null: told, nothing picked
export const usageAllowed = () => Boolean(session.me?.tenant) && session.me.session?.kind !== 'crew';

/** Save the person's choice. Off also deletes what the server kept (routes/v1/me.js). */
export async function chooseUsage(value) {
  const r = await api.patch('/api/v1/me/prefs', { usage: value });
  session.me.prefs = r.prefs;
  dispatchEvent(new CustomEvent('ft:usage-choice', { detail: value }));
}

/**
 * @param {{ ui, screens: () => string[] }} deps  screens: the ids this person can open right now
 * @returns {{ open: Function, blocked: Function, crash: Function }}
 */
export function startUsage({ ui, screens }) {
  const { h } = ui;
  const visit = { id: uuid(), n: 0 };
  let queue = [], timer = null, here = null, busy = false, taps = [], searchWait = null, told = false;
  const on = () => usageAllowed() && (usageChoice() === 'on' || (told && usageChoice() !== 'off')); // nothing before the notice was on screen

  function note(k, d = null, s = here) {
    if (!on() || visit.n >= MAX_EVENTS) return;
    queue.push({ n: visit.n++, t: Date.now(), k, ...(s ? { s } : {}), ...(d ? { d } : {}) });
    if (queue.length > HOLD) queue.shift(); // offline for a long time: the newest are worth more
    timer ||= setTimeout(send, SEND_MS);
  }

  async function send({ leaving = false } = {}) {
    clearTimeout(timer); timer = null;
    if (!queue.length || (busy && !leaving) || !on()) return;
    const batch = queue.slice(0, BATCH), now = Date.now();
    busy = true;
    try {
      const res = await apiFetch('/api/v1/usage', {
        method: 'POST', keepalive: leaving, headers: { 'Content-Type': 'application/json', 'X-Fishtape': '1' },
        body: JSON.stringify({ visit: visit.id, device: device(), native: isNativeApp(), can: screens(), events: batch.map(({ t, ...e }) => ({ ...e, ago: Math.max(now - t, 0) })) }),
      });
      // Refused for good (signed out, not a valid batch): drop it. Busy or down: keep it for later.
      if (res.ok || (res.status < 500 && res.status !== 429)) queue = queue.filter((e) => !batch.includes(e));
    } catch { /* offline: next time */ } finally { busy = false; }
    if (queue.length) timer ||= setTimeout(send, SEND_MS);
  }

  function pressed(e) {
    const el = e.target.closest?.(PRESSED);
    const label = el ? cleanText(el.getAttribute('aria-label') || el.textContent, 60) : null;
    if (el && label) note('press', label);
    // The same spot four times in a second and a half, and it isn't a stepper, a field or a drawing.
    if (e.target.closest?.('input, select, textarea, canvas, [class*="step"], .full-bleed, [role="spinbutton"]')) { taps = []; return; }
    const now = Date.now();
    taps = [...taps.filter((t) => now - t.at < 1500 && Math.hypot(t.x - e.clientX, t.y - e.clientY) < 24), { at: now, x: e.clientX, y: e.clientY }];
    if (e.isTrusted && taps.length === 4) note('rage', label);
  }

  function searched(e) {
    if (e.target?.type !== 'search') return;
    clearTimeout(searchWait);
    if (!e.target.value.trim()) return;
    const at = here;
    searchWait = setTimeout(() => { if (here === at && document.querySelector('#main .empty')) note('nothing'); }, 1500);
  }

  const fault = (err) => note('crash', cleanText(`${err?.name || 'Error'} ${err?.message || err || ''}`));
  document.addEventListener('click', pressed, true);
  document.addEventListener('input', searched, true);
  addEventListener('ft:problem', (e) => note('error', cleanText(e.detail)));
  addEventListener('error', (e) => { if (e.error) fault(e.error); });
  addEventListener('unhandledrejection', (e) => { if (e.reason?.name !== 'AbortError' && e.reason?.code !== 'offline') fault(e.reason); });
  document.addEventListener('visibilitychange', () => { note(document.hidden ? 'away' : 'back'); if (document.hidden) send({ leaving: true }); });
  addEventListener('pagehide', () => send({ leaving: true }));
  addEventListener('ft:usage-choice', (e) => { if (e.detail === 'off') queue = []; });

  // The notice: on top of every screen until the person picks, with the off switch right there. Screens redraw
  // themselves and the shell clears #main on every route, so it is put back whenever it is dropped.
  const pick = (value, done) => async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await chooseUsage(value); bar.remove(); if (done) ui.toast(done, 'success'); } catch (err) { btn.disabled = false; ui.toast(err.message, 'error'); }
  };
  const bar = h('div', { class: 'ann-host no-print', role: 'region', 'aria-label': 'Help from Fishtape' }, h('div', { class: 'ann-bar', dataset: { usageNotice: '1' } },
    ui.icon('info', 18),
    h('div', { class: 'grow' }, h('strong', null, 'So we can help when you get stuck'),
      h('div', { class: 'ann-text' }, 'Fishtape’s support team can see which screens you open, which buttons you press and the errors you run into. This never includes what you type. You can change it in Account.'),
      h('div', { class: 'usage-pick' }, ui.button('OK', { size: 'sm', variant: 'primary', onClick: pick('on') }), ui.button('Turn it off', { size: 'sm', onClick: pick('off', 'Turned off') })))));
  function place() {
    const main = document.getElementById('main');
    if (!main) return;
    if (!usageAllowed() || usageChoice() || main.classList.contains('full-bleed')) { bar.remove(); return; }
    if (bar.parentElement !== main) main.prepend(bar);
    if (!told) { told = true; if (here) note('open'); }
  }
  addEventListener('hashchange', () => setTimeout(place, 0));
  addEventListener('ft:usage-choice', place);
  new MutationObserver(() => { if (!bar.isConnected && !usageChoice()) place(); }).observe(document.body, { childList: true, subtree: true });

  return {
    open(id, params, query) { const s = screenKey(id, params, query); if (s && s !== here) { here = s; note('open'); } },
    blocked: (why) => note('blocked', why),
    crash: fault,
  };
}
