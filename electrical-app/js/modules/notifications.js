// Notifications: the bell (top of the rail, and in the title bar of Today and the dashboard on phones:
// unread count, a panel of recent items) and #/notifications
// (everything, the daily email setting). Items come from the server (GET /api/v1/notifications:
// payments, AI suggestions, Facebook leads...) and from this device's records (jobs I'm on, time
// to approve, expiring permits and licences; lib/notify.js). Derived items' read state is kept per
// person and company in the store's meta. Announcements plug in with addNotificationSource().
import { store } from '../store.js';
import { auth } from '../auth.js';
import { api } from '../session.js';
import { deriveNotifications, mergeNotifications, unreadCount, pruneReadKeys, timeAgo, KIND_ICON, KIND_LABEL } from '../lib/notify.js';
import { linkOn } from '../lib/modules.js';
import { switchRow } from '../lib/admin-ui.js';

export { addNotificationSource } from '../lib/notify.js';

export const BELL = '<path d="M6 9a6 6 0 0112 0c0 5 2 6.5 2 6.5H4S6 14 6 9z"/><path d="M10 19a2 2 0 004 0"/>';
const POLL_MS = 60_000;
const READ_META = 'notify.read';

// ---- shared state (one per page load) ----------------------------------------------

const state = { server: [], serverUnread: 0, online: false, loaded: false, error: null };
const listeners = new Set();
let pollTimer = null, recalcTimer = null, started = false;

const synced = () => auth.synced && store.synced;
const me = () => ({ employeeId: auth.current()?.id || null, can: (p) => auth.can(p), manager: auth.isManager() });
const readKeys = () => new Set(store.meta(READ_META) || []);

/** The merged list, newest first, with unread flags. Items about a turned-off module are left out. */
export function items() {
  const derived = deriveNotifications(store, me());
  const switches = { modules: store.settings()?.modules ?? null };
  return mergeNotifications(state.server, derived, readKeys()).filter((i) => !i.link || linkOn(switches, i.link));
}
export function unread() { return unreadCount(items()) + Math.max(0, state.serverUnread - state.server.filter((n) => !n.readAt).length); }

function changed() { for (const fn of [...listeners]) { try { fn(); } catch (e) { console.error(e); } } }
export function onNotifications(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Fetch the latest server notifications (signed in only). */
export async function refresh() {
  if (!synced()) { state.loaded = true; changed(); return; }
  try {
    const r = await api.get('/api/v1/notifications?limit=50');
    state.server = r.data || [];
    state.serverUnread = r.unread || 0;
    state.online = true;
    state.error = null;
  } catch (e) {
    state.online = false;
    state.error = e;
  }
  state.loaded = true;
  changed();
}

/** Mark items read (server ids and derived keys). */
export async function markRead(list) {
  const ids = list.filter((i) => i.server && !i.read).map((i) => i.id);
  const keys = list.filter((i) => !i.server).map((i) => i.key);
  if (keys.length) {
    const next = new Set([...readKeys(), ...keys]);
    store.setMeta(READ_META, pruneReadKeys(next, deriveNotifications(store, me())));
  }
  if (ids.length) {
    for (const n of state.server) if (ids.includes(n.id)) n.readAt = new Date().toISOString();
    state.serverUnread = Math.max(0, state.serverUnread - ids.length);
    try { const r = await api.patch('/api/v1/notifications', { ids, read: true }); state.serverUnread = r.unread; } catch { /* offline: it shows read here; the server catches up next time */ }
  }
  changed();
}

export async function markAllRead() {
  store.setMeta(READ_META, deriveNotifications(store, me()).map((d) => d.key).slice(-500));
  for (const n of state.server) n.readAt ||= new Date().toISOString();
  state.serverUnread = 0;
  changed();
  if (synced()) { try { await api.patch('/api/v1/notifications', { all: true, read: true }); } catch { /* next refresh */ } }
}

function start() {
  if (started) return;
  started = true;
  refresh();
  pollTimer = setInterval(() => { if (document.visibilityState !== 'hidden') refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  // Records change in bursts (a sync pull, an import): work the derived items out once it settles.
  store.on('*', (e) => {
    if (e.coll === 'auditLog') return;
    clearTimeout(recalcTimer);
    recalcTimer = setTimeout(changed, 600);
  });
}

// ---- the bell in the rail ----------------------------------------------------------

/** The rail button. `ui` is ui.js; `nav` the router's nav. */
export function notifyBell(ui) {
  const { h } = ui;
  const btn = h('button', { class: 'rail-btn notify-bell', 'aria-label': 'Notifications', 'aria-haspopup': 'dialog', onClick: () => openPanel(ui) });
  const paint = () => {
    if (!btn.isConnected && started && btn.dataset.painted) return;
    btn.dataset.painted = '1';
    const n = unread();
    h(ui.clear(btn), null, ui.icon(BELL, 22), n ? h('span', { class: 'notify-count', 'aria-hidden': 'true' }, n > 99 ? '99+' : String(n)) : null,
      h('span', { class: 'tip' }, n ? `${n} unread notification${n === 1 ? '' : 's'}` : 'Notifications'));
    btn.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  };
  const off = onNotifications(() => { if (!btn.isConnected && btn.dataset.painted) { off(); return; } paint(); });
  paint();
  start();
  return btn;
}

/** The bell for a page's title bar (phones, where the rail is hidden), with the unread number in red. */
export function notifyNavButton(ui) {
  const btn = ui.navButton({ icon: BELL, label: 'Notifications', onClick: () => openPanel(ui) });
  btn.classList.add('notify-nav');
  btn.setAttribute('aria-haspopup', 'dialog');
  let seen = false;
  const paint = () => {
    const n = unread();
    btn.querySelector('.notify-count')?.remove();
    if (n) btn.append(ui.h('span', { class: 'notify-count', 'aria-hidden': 'true' }, n > 99 ? '99+' : String(n)));
    btn.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  };
  const off = onNotifications(() => { if (!btn.isConnected && seen) { off(); return; } seen = btn.isConnected; paint(); });
  paint();
  return btn;
}

const TONE_TILE = { info: 'blue', warning: 'orange', danger: 'red', success: 'green' };

/** One notification as an inset row: the kind's tile, the title, what and when, a dot while unread. */
function row(ui, it, { onOpen } = {}) {
  const { h } = ui;
  const r = ui.listRow({
    icon: KIND_ICON[it.kind] || 'info', tone: TONE_TILE[it.tone] || 'blue',
    title: it.title, subtitle: [KIND_LABEL[it.kind] || it.kind, it.body, timeAgo(it.at)].filter(Boolean).join(' · '), multiline: true,
    href: it.link || null, chevron: Boolean(it.link),
    onClick: () => { markRead([it]); onOpen?.(); },
    accessory: it.read ? null : h('span', { class: 'notify-dot', role: 'img', 'aria-label': 'unread' }),
  });
  const el = r.querySelector('.ios-row');
  el.classList.add('notify-row', it.read ? 'read' : 'unread');
  return r;
}

export function openPanel(ui) {
  const { h } = ui;
  const body = h('div', { class: 'notify-panel adm-sheet' });
  let sheet;
  const draw = () => {
    ui.clear(body);
    const list = items();
    const n = unreadCount(list);
    h(body, null, // h() skips nulls; Element.append would print "null"
      state.error && synced() ? h('div', { class: 'notify-offline' }, ui.icon('alert', 14), h('span', null, "Couldn't reach the server; showing what's on this device.")) : null,
      list.length
        ? ui.listGroup({ header: n ? `${n} unread` : 'All caught up', action: n ? ui.button('Mark all read', { size: 'sm', variant: 'ghost', icon: 'check', onClick: () => markAllRead() }) : null },
          list.slice(0, 20).map((it) => row(ui, it, { onOpen: () => sheet.close() })))
        : ui.empty({ icon: 'check', title: 'Nothing new', text: 'Payments, leads, jobs you are on and things about to expire show up here.', compact: true }));
  };
  const off = onNotifications(draw);
  sheet = ui.openSheet({
    title: 'Notifications', body,
    actions: [h('span', { class: 'grow' }), ui.button('See all', { variant: 'primary', icon: 'list', onClick: () => { sheet.close(); location.hash = '#/notifications'; } })],
    onClose: off,
  });
  draw();
  refresh();
  return sheet;
}

// ---- #/notifications ------------------------------------------------------------------

export default {
  id: 'notifications',
  title: 'Notifications',
  icon: BELL,
  group: 'home',
  perm: 'dashboard',
  hidden: true, // the bell is the way in
  render(root, ctx) {
    const { ui } = ctx;
    const { h } = ui;
    let filter = ctx.query.filter === 'unread' ? 'unread' : 'all';
    const segHost = h('div', { class: 'notify-seg' });
    const listHost = h('div');
    const prefsHost = h('div');
    const draw = () => {
      const all = items();
      const n = unreadCount(all);
      ui.clear(segHost).append(ui.segmented([{ id: 'all', label: 'All', count: all.length }, { id: 'unread', label: 'Unread', count: n }], filter, (f) => { filter = f; draw(); }, { label: 'Which notifications' }));
      const list = all.filter((i) => filter === 'all' || !i.read);
      ui.clear(listHost);
      if (state.error && synced()) listHost.append(h('div', { class: 'notify-offline adm-note-wrap' }, ui.icon('alert', 14), h('span', null, "Couldn't reach the server; showing what's on this device.")));
      if (!list.length) {
        listHost.append(ui.empty({ icon: 'check', title: filter === 'unread' ? 'No unread notifications' : 'No notifications yet', text: 'Payments, leads, AI suggestions, jobs you are on, time to approve and expiring permits and licences show up here.' }));
        return;
      }
      const unreadRows = list.filter((i) => !i.read);
      const readRows = list.filter((i) => i.read);
      if (unreadRows.length) listHost.append(ui.listGroup({ header: 'New' }, unreadRows.map((it) => row(ui, it))));
      if (readRows.length) listHost.append(ui.listGroup({ header: 'Earlier' }, readRows.map((it) => row(ui, it))));
    };
    const drawPrefs = async () => {
      ui.clear(prefsHost);
      if (!synced()) { prefsHost.append(ui.listGroup({ header: 'Email' }, ui.listRow({ icon: 'mail', tone: 'gray', title: 'Daily summary email', subtitle: 'Sign in to your company to get server notifications and the daily email.', multiline: true }))); return; }
      let prefs;
      try { prefs = await api.get('/api/v1/notifications/prefs'); } catch { prefsHost.append(ui.listGroup({ header: 'Email' }, ui.listRow({ icon: 'mail', tone: 'gray', title: 'Daily summary email', subtitle: 'The email setting needs a connection.' }))); return; }
      const sw = switchRow(ui, { title: 'Daily summary email', subtitle: 'What you haven’t read, sent in the morning, only when there is something new.', checked: prefs.digest, dataset: { digest: '1' },
        onChange: async (on) => {
          sw.input.disabled = true;
          try { await api.put('/api/v1/notifications/prefs', { digest: on }); ui.toast(on ? 'Daily email on' : 'Daily email off', 'success'); } catch (e) { sw.input.checked = !on; ui.toast(e.message, 'error'); }
          sw.input.disabled = false;
        } });
      prefsHost.append(ui.listGroup({ header: 'Email' }, sw));
    };
    root.append(ui.page({
      title: 'Notifications', subtitle: 'What needs you, from the office, the field and online', className: 'is-reading notify-page',
      trailing: [ui.navButton({ text: 'Mark all read', label: 'Mark all read', onClick: () => markAllRead() })],
    }, segHost, listHost, prefsHost));
    draw(); drawPrefs(); refresh();
    return onNotifications(draw);
  },
};
