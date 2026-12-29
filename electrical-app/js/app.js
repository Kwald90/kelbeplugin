// Boot, labelled navigation shell, quick actions and hash router.
//
// Boot modes:
//   synced   signed in (/api/v1/me answers): the company's own database, synced with the API
//   offline  the API can't be reached but this device was signed in: cached data, quiet banner
//   demo     "Try the demo on this device": local-only sample data, never syncs
//   gate     not signed in: sign-in, two-step sign-in, password reset, crew PIN (modules/account.js)
import { store, userDatabases, deleteDatabase } from './store.js';
import { auth, ROLES } from './auth.js';
import * as ui from './ui.js';
import { MODULES, GROUPS } from './modules/index.js';
import account, { renderGate, holdResetToken, holdWelcomeToken, upgradeCard, readOnlyBanner, openSyncSheet, syncLabel } from './modules/account.js';
import { trialBannerText } from './lib/trial.js';
import { seedIfEmpty } from './seed.js';
import { BRAND } from './brand.js';
import { hasUnitsChoice, setUnits, getUnits } from './lib/units.js';
import { session, api, syncPrefs } from './session.js';
import { createSync } from './sync.js';
import { FEATURE_PLAN, hasFeature } from './plans.js';
import { notifyBell, onNotifications } from './modules/notifications.js';
import { needsYouNow } from './lib/needs-you-ui.js';
import { quickReceipt } from './modules/purchasing.js';
import { moduleOn, linkOn, hrefModule, SWITCHES, switchOn } from './lib/modules.js';
import { searchEntries, rankEntries } from './lib/quickfind.js';
import { navigationLabel, tabNavigation, tabLabel, TAB_ICONS, activeTab, transitionFor } from './lib/navigation.js';
import { WHEEL, wheelPrefs, orderWheelByUse, addedShortcuts } from './lib/wheel.js';
import { noteUse, rankByUse, topUsed, setUsageUser } from './lib/usage-rank.js';
import { usageFromChange, noteJobUse } from './lib/job-focus.js';
import { focusChip } from './lib/job-focus-ui.js';
import { initSwipeBack, swipedJustNow } from './lib/swipe-back.js';
import { startProofUploader } from './lib/photo-proof-ui.js';
import { sellsPlans } from './lib/native.js';
import { startUsage } from './lib/usage-log.js';

const { h, icon } = ui;
const put = (el, ...kids) => h(ui.clear(el), null, ...kids);
// The Account page is part of the shell, not a plan module, so it is not in modules/index.js.
const ALL = [...MODULES, account];
// Records each plan-gated module shows, to offer read-only viewing after a downgrade.
const MODULE_COLLECTIONS = {
  drawings: ['drawings'], panels: ['panels'], inventory: ['items', 'locations', 'stockMoves'],
  compliance: ['permits', 'inspections', 'certifications', 'checklists'], sequences: ['sequences', 'enrolments', 'outbox'],
  security: ['checklists'], wireruns: ['wireRuns'], bending: ['bends', 'benderProfiles'],
  workplan: ['workPlans', 'workTasks', 'taskTemplates', 'huddles'], materials: ['materialRequests'],
  purchasing: ['vendors', 'bills', 'purchaseOrders'],
  parts: ['vendors', 'bills', 'priceHistory'],
  shelf: ['items', 'locations', 'stockMoves', 'shopList'], toolbox: ['tools', 'toolMoves'],
  quickbooks: [], // nothing of QuickBooks is kept on the device (8.7): no read-only view without the plan
};
// Electricians and apprentices land on My day (their task list) instead of the dashboard.
const FIELD_ROLES = ['electrician', 'apprentice'];
let landed = false;

let main, rail, cleanup = null;
let tabbar = null;
let searchSheet = null;
let lastRoute = null; // { id, depth, hash } of the screen on show, for push/pop transitions
let pendingDir = null; // 'pop' when a nav-bar back button was tapped
const scrollMemo = new Map(); // hash -> scrollTop, so Back lands where the list was
let searchKeyBound = false;
let navStatusObserver = null;
let mode = null; // 'synced' | 'demo'
let sync = null;
let syncStatus = null;
const statusListeners = new Set();
const viewingLocked = new Set(); // locked modules opened read-only this run
let banner = null;
let tracker = null;
let usage = null; // screens opened and places people get stuck, for Fishtape support (lib/usage-log.js)
let chip = null; // the "Working on" pill (lib/job-focus-ui.js)
// Screens that already show the "Working on" dropdown don't need the pill too.
const HOME_ROUTES = ['dashboard', 'today'];

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [path, qs = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { id: parts[0] || 'dashboard', params: parts.slice(1), query: Object.fromEntries(new URLSearchParams(qs)) };
}

export function nav(path) {
  const next = path.startsWith('#') ? path : '#/' + path.replace(/^\//, '');
  if (location.hash === next) route(); else location.hash = next;
}

/** Reload the app on a route: after sign-in, sign-out or a company switch nothing stays in memory. */
function restart(hash = 'dashboard') {
  history.replaceState(null, '', `${location.pathname}${location.search}#/${hash}`);
  location.reload();
}

// ---------- module switches (Settings → Modules) ----------

// The switches, cached: store.settings() copies the whole record (logo included) on every call.
let switchCache = null;
const switchesNow = () => (switchCache ||= { modules: store.settings()?.modules ?? null });

/** Has the company turned this screen on? Separate from the plan: a switch hides, a plan locks. */
export function moduleEnabled(id) {
  return moduleOn(switchesNow(), id);
}

/** The switch that hides a module, for the "turned off" page. */
const switchFor = (id) => SWITCHES.find((s) => s.modules.includes(id)) || (id === 'inventory' ? SWITCHES.find((s) => s.id === 'inventory') : null);

/**
 * Links into turned-off modules disappear from every screen and sheet, whoever drew them
 * (dashboard tiles, job tabs, notification rows, help articles). Screens also leave out their
 * own buttons; this catches the rest.
 */
function sweepLinks(root) {
  const settings = switchesNow();
  if (!settings.modules) return;
  const links = root.matches?.('a[href^="#/"]') ? [root] : [];
  for (const a of [...links, ...(root.querySelectorAll?.('a[href^="#/"]') || [])]) {
    if (a.closest('.rail, .tabbar, [data-keep-links]')) continue;
    if (!linkOn(settings, a.getAttribute('href'))) a.remove();
  }
}
let sweeper = null;
function startSweeper() {
  if (sweeper) return;
  sweeper = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) sweepLinks(n);
  });
  sweeper.observe(document.body, { childList: true, subtree: true });
}
let modulesKey = null;
const currentModulesKey = () => JSON.stringify(switchesNow().modules);

// ---------- plans ----------

/** Is the module in the company's plan? Demo mode and unknown modules are always open. */
export function moduleUnlocked(id) {
  const ent = mode === 'synced' ? session.me?.entitlements : null;
  if (!ent || !Object.hasOwn(FEATURE_PLAN, id)) return true;
  // /me sends the unlocked feature keys (plan + HQ overrides); hand them to hasFeature as overrides.
  const overrides = Object.fromEntries(Object.keys(FEATURE_PLAN).map((f) => [f, ent.features.includes(f)]));
  return hasFeature(ent.plan, id, overrides);
}

/**
 * "12 days left in your trial" for the people who can pick a plan (Billing), on every screen
 * but Billing itself and full-screen tools. Hidden for the session once closed, until the
 * text changes the next day.
 */
function trialBanner(mod) {
  if (mode !== 'synced' || mod.fullBleed || mod.id === 'billing' || !auth.can('settings')) return null;
  const text = trialBannerText(session.me?.entitlements);
  if (!text) return null;
  try { if (sessionStorage.getItem('ft.trialBanner') === text) return null; } catch { /* storage blocked */ }
  const bar = h('div', { class: 'trial-banner no-print', role: 'status' },
    icon('clock', 16), h('span', { class: 'grow' }, text),
    sellsPlans() ? h('a', { href: '#/billing' }, 'Billing') : null,
    h('button', {
      type: 'button', class: 'trial-banner-x', 'aria-label': 'Hide for now',
      onClick: () => { try { sessionStorage.setItem('ft.trialBanner', text); } catch { /* storage blocked */ } bar.remove(); },
    }, icon('x', 14)));
  return bar;
}

function hasRecords(id) {
  const colls = MODULE_COLLECTIONS[id];
  return colls ? colls.some((c) => store.count(c) > 0) : true;
}

// ---------- router ----------

/** Phones and iPad portrait: the tab bar is showing (css/app.css breakpoints). */
const compactShell = () => { try { return matchMedia('(max-width: 1023px)').matches; } catch { return false; } };
const homeAvailable = () => auth.can('today') && moduleUnlocked('today') && moduleEnabled('today');
const tabIds = () => [...(tabbar?.querySelectorAll('[data-tab]') || [])].map((a) => a.dataset.tab);

function route() {
  if (!main) return;
  const { id, params, query } = parseHash();
  if (['sign-in', 'reset-password', 'forgot-password', 'welcome'].includes(id)) { nav('dashboard'); return; }
  if (!landed) {
    landed = true;
    // Today is the home on phones and iPads for everyone, and for the field crew everywhere.
    // Office staff at a desk land on the dashboard.
    if (id === 'dashboard' && homeAvailable() && (FIELD_ROLES.includes(auth.role()) || compactShell())) { nav('today'); return; }
  }
  const mod = id === 'more' ? MORE : ALL.find((m) => m.id === id) || MODULES[0];
  if (typeof cleanup === 'function') { try { cleanup(); } catch (e) { console.error(e); } }
  cleanup = null;
  // Push, pop or fade (lib/navigation.js transitionFor); Back lands where the list was scrolled to.
  const depth = params.length + (query.tab && query.tab !== 'overview' ? 1 : 0);
  if (lastRoute) scrollMemo.set(lastRoute.hash, main.scrollTop);
  // After an iOS edge swipe WebKit has already slid the screen in: no second animation, and the
  // sheets that were open on the screen we left go with it.
  const swiped = swipedJustNow();
  if (swiped) ui.closeOverlays();
  const way = pendingDir || transitionFor(lastRoute, { id: mod.id, depth }, tabIds());
  const dir = swiped ? null : way;
  pendingDir = null;
  lastRoute = { id: mod.id, depth, hash: location.hash };
  ui.clear(main);
  main.className = 'main' + (mod.fullBleed ? ' full-bleed' : '') + (dir ? ` nav-${dir}` : '');
  shell?.classList.toggle('canvas-route', Boolean(mod.fullBleed));
  shell?.classList.toggle('home-route', HOME_ROUTES.includes(mod.id));
  main.scrollTop = 0;
  if (way === 'pop' && scrollMemo.has(location.hash)) {
    const y = scrollMemo.get(location.hash);
    requestAnimationFrame(() => { if (lastRoute?.hash === location.hash) main.scrollTop = y; });
  }
  document.title = `${mod.title} · ${BRAND.name}`;
  for (const a of rail.querySelectorAll('[data-mod]')) {
    if (a.dataset.mod === mod.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  paintTabs(mod.id);
  usage?.open(mod.id, params, query);
  if (mod === MORE) { renderMore(main); return; }
  if (!auth.can(mod.perm)) {
    usage?.blocked('role');
    main.append(ui.page({ title: mod.title }, ui.empty({ icon: 'lock', title: 'No access', text: `Your role (${ROLES[auth.role()]?.label}) can't open ${mod.title}. Ask an owner or admin.` })));
    return;
  }
  if (!moduleEnabled(mod.id)) {
    usage?.blocked('off');
    const sw = switchFor(mod.id);
    main.append(ui.page({ title: mod.title }, ui.empty({
      icon: 'eye-off', title: `${sw?.label || mod.title} is turned off`,
      text: auth.isAdmin() ? 'Your company turned this module off. Everything in it is kept; turn it back on to see it again.' : 'Your company turned this module off. Everything in it is kept. An owner or admin can turn it back on.',
      action: auth.isAdmin() && auth.can('settings') ? ui.button('Settings → Modules', { variant: 'primary', icon: 'sliders', href: '#/settings?section=modules' }) : ui.button('Back to the dashboard', { href: '#/dashboard' }),
    })));
    return;
  }
  const locked = !moduleUnlocked(mod.id);
  if (locked && !viewingLocked.has(mod.id)) {
    usage?.blocked('plan');
    main.className = 'main';
    main.append(upgradeCard(mod, { auth, hasData: hasRecords(mod.id), entitlements: session.me?.entitlements, onView: () => { viewingLocked.add(mod.id); route(); } }));
    return;
  }
  // Most-used screens rise in More's "Frequent" row and the empty search; opening a job counts for it.
  noteUse('nav', mod.id);
  if (mod.id === 'jobs' && params[0] && store.get('jobs', params[0])) noteJobUse(params[0]);
  try {
    cleanup = mod.render(main, { params, query, store, ui, auth, nav, route, app: shellApi, on: moduleEnabled, readOnly: locked });
    if (locked) main.prepend(readOnlyBanner(mod));
    const trial = trialBanner(mod);
    if (trial) main.prepend(trial);
  } catch (e) {
    console.error(e);
    usage?.crash(e);
    main.append(ui.page({ title: mod.title }, ui.empty({ icon: 'alert', title: 'Something went wrong', text: e.message })));
  }
}

// ---------- rail ----------

function visibleModules() {
  return MODULES.filter((m) => !m.hidden && auth.can(m.perm) && moduleEnabled(m.id));
}

function navigationLink(m, { onClick } = {}) {
  const locked = !moduleUnlocked(m.id);
  const label = navigationLabel(m);
  return h('a', {
    class: ['rail-btn', locked ? 'locked' : null], href: '#/' + m.id,
    dataset: { mod: m.id }, title: locked ? `${label} (not in your plan)` : label,
    'aria-label': locked ? `${label} (not in your plan)` : label, onClick,
    'aria-current': parseHash().id === m.id ? 'page' : null,
  }, icon(m.icon, 22), h('span', { class: 'nav-label' }, label),
  locked ? h('span', { class: 'rail-lock', 'aria-hidden': 'true' }, icon('lock', 11)) : null);
}

// ---------- More: every destination as an iOS grouped list, with search ----------

// More is a screen of the shell, not a plan module (like Account).
const MORE = { id: 'more', title: 'More', icon: 'more-circle', group: 'home', hidden: true };
// Each group's tile colour on the More screen.
const GROUP_TONE = { home: 'amber', sales: 'blue', work: 'orange', money: 'green', people: 'purple', field: 'teal', admin: 'gray' };

function moreRow(m, { frequent = false } = {}) {
  const locked = !moduleUnlocked(m.id);
  const label = navigationLabel(m);
  return ui.listRow({
    icon: m.icon, tone: GROUP_TONE[m.group] || 'gray', title: label, href: '#/' + m.id,
    label: locked ? `${label} (not in your plan)` : null,
    dataset: frequent ? { frequent: m.id } : { mod: m.id },
    accessory: locked ? h('span', { class: 'ios-row-value', 'aria-hidden': 'true' }, icon('lock', 16)) : null,
  });
}

function renderMore(root) {
  const visible = visibleModules();
  const u = auth.current();
  const search = ui.searchField({ placeholder: 'Search screens and settings', label: 'Search screens and settings', onInput: (q) => paint(q), onSubmit: () => results.querySelector('a, button')?.click() });
  const results = h('div', { class: 'more-results' });
  const groups = h('div', { class: 'more-groups' });
  const body = h('nav', { class: 'more-navigation', 'aria-label': 'All destinations' }, results, groups);
  const entries = searchEntries({
    modules: MODULES, switches: SWITCHES, groups: GROUPS, aliases: SEARCH_ALIASES,
    canAccess: (perm) => auth.can(perm), isEnabled: (id) => moduleEnabled(id),
    isSwitchOn: (id) => switchOn(store.settings(), id), label: navigationLabel,
    includeOptions: auth.can('settings'),
  });
  const paint = (q = '') => {
    ui.clear(results);
    groups.hidden = Boolean(q.trim());
    if (!q.trim()) return;
    const hits = rankEntries(entries, q).slice(0, 30);
    results.append(ui.listGroup({ header: hits.length ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'No matches' },
      hits.length ? hits.map((e) => ui.listRow({
        icon: e.icon || 'file-text', tone: e.kind === 'option' ? 'gray' : 'amber', title: e.label, subtitle: e.hint || null, href: e.target.startsWith('#') ? e.target : '#/' + e.target.replace(/^\//, ''),
        badge: e.kind === 'option' ? ui.badge(e.enabled ? 'On' : 'Off', e.enabled ? 'success' : 'neutral') : (e.enabled ? null : ui.badge('Off', 'neutral')),
      })) : ui.listRow({ title: 'Try another word', subtitle: 'Search finds screens, tools and settings by name.' })));
  };
  // The person, then the screens they open most, then every group in its designed order.
  groups.append(ui.listGroup({ label: 'Account' }, ui.listRow({
    leading: h('span', { class: 'avatar', style: { background: u.color || '#5f5a51' }, 'aria-hidden': 'true' }, ui.initials(u.name)),
    title: u.name, subtitle: [ROLES[auth.role()]?.label, mode === 'synced' ? auth.account?.tenantName : 'Demo on this device'].filter(Boolean).join(' · '),
    href: mode === 'synced' ? '#/account' : null, onClick: mode === 'synced' ? null : () => switchUser(), dataset: { moreAccount: '1' },
  }),
  ui.listRow({ icon: 'bell', tone: 'red', title: 'Notifications', value: rail.querySelector('.notify-bell .notify-count')?.textContent || null, onClick: () => rail.querySelector('.notify-bell')?.click() })));
  const frequent = topUsed('nav', 8).map((id) => visible.find((m) => m.id === id)).filter(Boolean).slice(0, 4);
  if (frequent.length >= 2) groups.append(ui.listGroup({ header: 'Frequent' }, frequent.map((m) => moreRow(m, { frequent: true }))));
  for (const [group, label] of Object.entries(GROUPS)) {
    const items = visible.filter((m) => m.group === group);
    if (items.length) groups.append(ui.listGroup({ header: label }, items.map((m) => moreRow(m))));
  }
  const sync = mode === 'synced' ? syncLabel(syncStatus) : null;
  groups.append(ui.listGroup({ header: 'This device' },
    ui.listRow({ icon: 'activity', tone: 'green', title: mode === 'synced' ? 'Sync' : 'Demo on this device', value: sync?.text || null, onClick: () => (mode === 'synced' ? openSyncSheet(shellApi) : nav('account')) }),
    ui.listRow({ icon: isDark() ? 'sun' : 'moon', tone: 'gray', title: isDark() ? 'Use light appearance' : 'Use dark appearance', onClick: toggleTheme, chevron: false }),
    mode === 'synced' ? null : ui.listRow({ icon: 'user', tone: 'blue', title: 'Switch demo user', onClick: () => switchUser() })));
  root.append(ui.page({ title: 'More', search, className: 'more-screen' }, body));
}

// ---------- tab bar (phones and iPad portrait) ----------

const HOME_TABS = ['today', 'dashboard'];
const homeTab = () => tabbar?.querySelector(HOME_TABS.map((id) => `[data-tab="${id}"]:not(.locked)`).join(',')) || null;

/** The red number on the Today tab: what needs you, as listed at the top of that screen. */
function paintHomeBadge() {
  const tab = homeTab();
  const badge = tab?.querySelector('.tab-badge');
  if (!badge || !compactShell()) return;
  let n = 0;
  try { n = needsYouNow({ store, auth, ui }).count; } catch (e) { console.error(e); }
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : String(n || '');
  tab.setAttribute('aria-label', n ? `Today, ${n} to follow up` : 'Today');
}
// Records change in bursts and this reads several lists, so it waits for a quiet moment.
let homeBadgeTimer = null;
const homeBadgeSoon = (ms = 800) => { clearTimeout(homeBadgeTimer); homeBadgeTimer = setTimeout(paintHomeBadge, ms); };
onNotifications(() => homeBadgeSoon());
try { matchMedia('(max-width: 1023px)').addEventListener('change', () => homeBadgeSoon(0)); } catch { /* old browser: the next change paints it */ }

function buildTabbar() {
  const tabs = tabNavigation(visibleModules(), auth.role());
  tabbar = h('nav', { class: 'tabbar no-print', 'aria-label': 'Tabs' });
  tabbar.style.setProperty('--tabs', String(tabs.length + 1));
  const tab = (id, label, glyph, extra = {}) => h('a', {
    class: ['tab-item', extra.locked ? 'locked' : null, extra.cls], href: '#/' + id, dataset: { tab: id },
    'aria-label': extra.ariaLabel || null,
    // Tapping the tab you are on goes back to its first screen, then scrolls to the top (iOS).
    onClick: (e) => {
      if (tabbar.querySelector('[aria-current="page"]') !== e.currentTarget) return;
      const cur = parseHash();
      if (cur.id !== id) return;
      e.preventDefault();
      if (cur.params.length || cur.query.tab) { pendingDir = 'pop'; nav(id); } else main?.scrollTo?.({ top: 0, behavior: 'smooth' });
    },
  }, icon(glyph, 26), h('span', { class: 'tab-label' }, label), extra.badge || null);
  for (const m of tabs) {
    const locked = !moduleUnlocked(m.id);
    tabbar.append(tab(m.id, tabLabel(m), TAB_ICONS[m.id] || m.icon, { locked, ariaLabel: locked ? `${tabLabel(m)} (not in your plan)` : null,
      badge: HOME_TABS.includes(m.id) ? h('span', { class: 'tab-badge', hidden: true, 'aria-hidden': 'true' }) : null }));
  }
  tabbar.append(tab('more', 'More', 'more-circle', { cls: 'nav-more', badge: h('span', { class: 'tab-badge', hidden: true, 'aria-hidden': 'true' }) }));
  return tabbar;
}

function paintTabs(routeId) {
  if (!tabbar) return;
  const on = activeTab(tabIds(), routeId);
  for (const a of tabbar.querySelectorAll('[data-tab]')) {
    if (a.dataset.tab === on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

// Synonyms so search finds a feature by what people call it, not just its title. id -> extra terms.
const SEARCH_ALIASES = {
  measure: 'tape ruler distance length laser ar camera',
  calcs: 'calculator voltage drop conduit fill box fill ampacity conductor load motor dwelling service',
  bending: 'bend offset saddle kick pipe conduit emt 90',
  wireruns: 'pull wire cable run homerun',
  estimates: 'quote bid proposal takeoff',
  invoices: 'bill billing payment receivable statement overdue',
  getpaid: 'collect pay card checkout close sale deposit',
  memberships: 'service plan subscription recurring maintenance',
  servicerequests: 'booking online request inbox',
  schedule: 'calendar dispatch week',
  clients: 'customer contact',
  leads: 'prospect pipeline crm',
  jobs: 'project work order',
  time: 'clock timesheet hours travel on the way',
  inventory: 'stock parts van warehouse',
  purchasing: 'supplier vendor purchase order bill receipt',
  parts: 'supplier invoice scan price history material cost eecol westburne anixter nedco drop folder',
  shelf: 'inventory stock aisle row bin shop shopping list to buy barcode label take sign out count',
  toolbox: 'tools drill ladder laser serial number warranty sign out borrow who has',
  panels: 'panel schedule circuit directory',
  drawings: 'plans markup sheets',
  walkthroughs: 'video walkthrough site reel transcript',
  compliance: 'certification licence permit inspection',
  assistant: 'ai chat gemini claude helper cec code question',
  integrations: 'stripe payments email sms twilio quickbooks connect keys gemini anthropic',
  settings: 'preferences options modules units company tax provider',
};

// Global quick-find: type to jump to any screen or turn-on/off option. Ctrl/Cmd+K, the rail's
// Search button, or "Search" in More. Reuses the module + switch registries (lib/quickfind.js).
function openSearch() {
  if (searchSheet) { searchSheet.el?.querySelector('.search-input')?.focus(); return; }
  const entries = searchEntries({
    modules: MODULES, switches: SWITCHES, groups: GROUPS, aliases: SEARCH_ALIASES,
    canAccess: (perm) => auth.can(perm), isEnabled: (id) => moduleEnabled(id),
    isSwitchOn: (id) => switchOn(store.settings(), id), label: navigationLabel,
    includeOptions: auth.can('settings'),
  });
  // Before anything is typed, the screens this person opens most come first.
  const ranked = (q) => (q.trim() ? rankEntries(entries, q) : rankByUse('nav', rankEntries(entries, ''), (e) => (e.kind === 'screen' ? e.id : `option:${e.id}`)));
  let results = ranked('');
  let sel = 0;
  const input = h('input', { type: 'search', class: 'input search-input', placeholder: 'Search features and options…', 'aria-label': 'Search features and options', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'go' });
  const list = h('div', { class: 'search-results', role: 'listbox', 'aria-label': 'Results' });
  const closeSearch = () => searchSheet?.close();
  const activate = (i) => { const e = results[i]; if (!e) return; closeSearch(); nav(e.target); };
  const paintSel = () => {
    [...list.children].forEach((c, i) => { if (c.classList) { c.classList.toggle('sel', i === sel); c.setAttribute('aria-selected', String(i === sel)); } });
    list.children[sel]?.scrollIntoView?.({ block: 'nearest' });
  };
  const render = () => {
    ui.clear(list);
    if (!results.length) { list.append(h('div', { class: 'search-empty muted' }, 'No matches. Try another word.')); return; }
    results.forEach((e, i) => {
      list.append(h('button', {
        type: 'button', class: ['search-item', i === sel ? 'sel' : null], role: 'option', 'aria-selected': String(i === sel),
        onMouseenter: () => { sel = i; paintSel(); }, onClick: () => activate(i),
      },
      icon(e.icon || 'file-text', 18),
      h('span', { class: 'search-item-main' },
        h('span', { class: 'search-item-label' }, e.label),
        e.hint ? h('span', { class: 'search-item-hint muted' }, e.hint) : null),
      e.kind === 'option'
        ? ui.badge(e.enabled ? 'On' : 'Off', e.enabled ? 'success' : 'neutral')
        : (e.enabled ? null : ui.badge('Off', 'neutral'))));
    });
  };
  input.addEventListener('input', () => { results = ranked(input.value); sel = 0; render(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); sel = Math.min(sel + 1, results.length - 1); paintSel(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); sel = Math.max(sel - 1, 0); paintSel(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); activate(sel); }
  });
  render();
  searchSheet = ui.openSheet({
    title: 'Search', initialFocus: '.search-input',
    onClose: () => { searchSheet = null; },
    body: h('div', { class: 'search-wrap' }, input, list),
  });
}

function buildRail() {
  rail = h('nav', { class: 'rail', 'aria-label': 'Main' });
  if (!searchKeyBound) {
    searchKeyBound = true;
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); openSearch(); }
    });
  }
  const collapse = h('button', { type: 'button', class: 'rail-btn rail-collapse', title: 'Collapse navigation', 'aria-label': 'Collapse navigation', onClick: () => {
    const compact = !shell.classList.contains('nav-compact');
    shell.classList.toggle('nav-compact', compact);
    try { localStorage.setItem('ft.navCompact', compact ? '1' : '0'); } catch { /* storage unavailable */ }
    collapse.setAttribute('aria-expanded', String(!compact));
    collapse.setAttribute('aria-label', compact ? 'Expand navigation' : 'Collapse navigation');
    collapse.title = compact ? 'Expand navigation' : 'Collapse navigation';
  } }, icon('menu', 20));
  rail.append(h('div', { class: 'rail-head' },
    h('a', { class: 'rail-logo', href: FIELD_ROLES.includes(auth.role()) && homeAvailable() ? '#/today' : '#/dashboard', title: BRAND.name, 'aria-label': BRAND.name }, icon('zap', 22), h('span', { class: 'nav-label' }, BRAND.name)),
    h('button', { type: 'button', class: 'rail-btn rail-search', 'aria-label': 'Search features and options', title: 'Search (Ctrl K)', onClick: openSearch }, icon('search', 20)),
    collapse));
  rail.append(h('div', { class: 'rail-alerts' }, notifyBell(ui)));
  const list = h('div', { class: 'rail-destinations' });
  for (const [group, label] of Object.entries(GROUPS)) {
    const items = visibleModules().filter((m) => m.group === group);
    if (!items.length) continue;
    list.append(h('section', { class: 'nav-section' }, h('h2', { class: 'nav-group-title' }, label), items.map((m) => navigationLink(m))));
  }
  rail.append(list);
  const u = auth.current();
  rail.append(h('div', { class: 'rail-bottom' },
    mode === 'synced' ? syncButton() : demoButton(),
    h('button', { class: 'rail-btn', 'aria-label': 'Toggle dark mode', title: 'Toggle dark mode', onClick: toggleTheme }, icon(isDark() ? 'sun' : 'moon', 20), h('span', { class: 'tip' }, 'Appearance')),
    mode === 'synced'
      ? h('a', { class: 'rail-btn', href: '#/account', dataset: { mod: 'account' }, 'aria-label': 'Account', title: `${u.name}, Account` },
        h('span', { class: 'avatar', style: { background: u.color || '#5f5a51' } }, ui.initials(u.name)), h('span', { class: 'tip' }, u.name))
      : h('button', { class: 'rail-btn', 'aria-label': 'Switch user', title: `${u.name}, Switch demo user`, onClick: switchUser },
        h('span', { class: 'avatar', style: { background: u.color || '#5f5a51' } }, ui.initials(u.name)), h('span', { class: 'tip' }, u.name))));
  return rail;
}

/** Keep sync attention visible on the More tab (the sidebar is hidden on phones); unread notifications too when there is no Today tab. */
function paintMobileStatus() {
  const button = tabbar?.querySelector('.nav-more');
  if (!button) return;
  const notifications = rail?.querySelector('.notify-bell');
  const unread = homeTab() ? '' : notifications?.querySelector('.notify-count')?.textContent;
  const syncText = mode === 'synced' ? syncLabel(syncStatus).text : '';
  const needsSync = mode === 'synced' && (['offline', 'error'].includes(syncStatus?.state) || syncStatus?.waiting > 0 || syncStatus?.rejected > 0);
  const badge = button.querySelector('.tab-badge');
  badge.hidden = !unread && !needsSync;
  badge.textContent = needsSync ? '!' : (unread || '');
  button.setAttribute('aria-label', ['More', unread ? notifications.getAttribute('aria-label') : '', needsSync && syncText ? `Sync: ${syncText}` : ''].filter(Boolean).join('. '));
}

function syncButton() {
  const btn = h('button', { class: 'rail-btn sync-btn', 'aria-label': 'Sync status', onClick: () => openSyncSheet(shellApi) });
  paintSync(btn, syncStatus);
  return btn;
}

function paintSync(btn, s) {
  if (!btn) return;
  const l = syncLabel(s);
  btn.className = ['rail-btn', 'sync-btn', l.tone, s?.state === 'syncing' ? 'spinning' : null].filter(Boolean).join(' ');
  btn.setAttribute('aria-label', `Sync: ${l.text}`);
  const count = (s?.waiting || 0) + (s?.rejected || 0);
  put(btn, icon(l.icon, 22), count ? h('span', { class: 'sync-count' }, count > 99 ? '99+' : String(count)) : null, h('span', { class: 'tip' }, l.text));
}

function demoButton() {
  return h('button', { class: 'rail-btn demo-btn', 'aria-label': 'Demo mode: sign in', onClick: () => nav('account') },
    h('span', { class: 'demo-chip' }, 'Demo'), h('span', { class: 'tip' }, 'Demo on this device · sign in'));
}

function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('kc.theme', next); } catch { /* ignore */ }
  if (mode === 'synced') syncPrefs(session.me, { online: session.online }).catch(() => {});
  rebuild();
}

// Demo only: pick who is using the device (signed-in users get the Account page instead).
function switchUser() {
  const people = store.list('employees', (e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const s = ui.openSheet({
    title: 'Who is using this device?', dialog: true,
    body: h('div', { class: 'stack' },
      h('div', { class: 'list' }, people.length ? people.map((p) => h('div', {
        class: 'list-row click', tabindex: 0,
        onClick: async () => {
          let pin = null;
          if (p.pin) { pin = await ui.promptDialog(`PIN for ${p.name}`, { title: 'Enter PIN' }); if (pin == null) return; }
          if (!auth.signIn(p.id, pin)) return ui.toast('Wrong PIN', 'error');
          s.close(); rebuild(); ui.toast(`Signed in as ${p.name}`, 'success');
        },
      }, h('span', { class: 'avatar', style: { background: p.color || '#5f5a51' } }, ui.initials(p.name)),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, p.name), h('div', { class: 'meta' }, ROLES[p.role]?.label || p.role)),
        p.pin ? icon('lock', 16) : null)) : h('p', { class: 'muted' }, 'Add employees first.')),
      h('p', { class: 'muted', style: { margin: 0 } }, 'Demo mode: data stays on this device and never syncs.')),
    actions: [ui.button('Sign in to your company', { variant: 'primary', icon: 'key', onClick: () => { s.close(); leaveDemo(); } })],
  });
}

async function leaveDemo() {
  session.setDemo(false);
  await stopTracking();
  restart('sign-in');
}

// ---------- the wheel: a radial quick menu, our take on Concepts' tool wheel ----------
// The shortcut list and each person's show/hide/order prefs live in lib/wheel.js; a WHEEL item's
// `run` names a handler here rather than importing one into that module.
const WHEEL_RUN = { quickReceipt };

/** The wheel can be turned off for the whole company in Settings (settings.ui.showWheel). Default on. */
function wheelEnabled() { try { return store.settings()?.ui?.showWheel !== false; } catch { return true; } }

function buildWheel() {
  // the defaults plus any shortcuts this person added (any module they can open), gated like the rail
  const prefs = wheelPrefs(auth.current?.()?.id);
  const pool = [...WHEEL, ...addedShortcuts(prefs)];
  const permitted = pool.filter((w) => auth.can(w.perm) && moduleEnabled(hrefModule('#/' + w.go)));
  // each person picks which of the ones they can use show, and their order (per device)
  const items = orderWheelByUse(permitted, prefs);
  const scrim = h('div', { class: 'wheel-scrim', onClick: () => toggle(false) });
  const wheel = h('div', { class: 'wheel', 'aria-hidden': 'true' }, h('div', { class: 'wheel-disc' }));
  const r = 118;
  // base angle of each item: spread over the upper-left 1.25π so they sit in the corner at rest
  const bases = items.map((_, i) => Math.PI * (0.5 + (1.25 * i) / Math.max(1, items.length - 1)) + Math.PI * 0.12);
  const btns = items.map((w) => h('button', {
    class: 'wheel-item', tabindex: -1,
    // a real drag suppresses the tap so spinning the wheel doesn't fire an action
    onClick: (e) => { if (dragged) { e.preventDefault(); return; } toggle(false); noteUse('quick', w.id); const run = WHEEL_RUN[w.run]; if (run) run({ store, ui, auth, nav }); else nav(w.go); },
  }, icon(w.icon, 20), w.label));
  btns.forEach((b) => wheel.append(b));
  // a gear in the hub opens Settings (where the wheel itself can be turned off)
  const centerBtn = h('button', {
    class: 'wheel-center', tabindex: -1, 'aria-label': 'Settings',
    onClick: (e) => { if (dragged) { e.preventDefault(); return; } toggle(false); nav('settings'); },
  }, icon('settings', 24));
  wheel.append(centerBtn);

  // ---- turn the wheel: drag it round, with a little inertia ----
  let rot = 0;
  const layout = () => btns.forEach((b, i) => { const a = bases[i] + rot; b.style.left = `${150 + r * Math.cos(a)}px`; b.style.top = `${150 - r * Math.sin(a)}px`; });
  layout();
  let dragging = false, dragged = false, startAng = 0, startRot = 0, lastAng = 0, vel = 0, spin = 0;
  const center = () => { const b = wheel.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
  const angOf = (ev, c) => Math.atan2(c.y - ev.clientY, ev.clientX - c.x);
  wheel.addEventListener('pointerdown', (ev) => {
    cancelAnimationFrame(spin); dragging = true; dragged = false; vel = 0;
    const c = center(); startAng = lastAng = angOf(ev, c); startRot = rot;
    wheel.setPointerCapture?.(ev.pointerId);
  });
  wheel.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const c = center(); const a = angOf(ev, c);
    rot = startRot + (a - startAng);
    let step = a - lastAng; if (step > Math.PI) step -= 2 * Math.PI; else if (step < -Math.PI) step += 2 * Math.PI;
    vel = step; lastAng = a;
    if (Math.abs(a - startAng) > 0.06) dragged = true;
    layout();
  });
  const endDrag = (ev) => {
    if (!dragging) return;
    dragging = false; wheel.releasePointerCapture?.(ev.pointerId);
    const decay = () => { if (Math.abs(vel) < 0.002) return; rot += vel; vel *= 0.92; layout(); spin = requestAnimationFrame(decay); };
    if (Math.abs(vel) > 0.01) spin = requestAnimationFrame(decay);
    setTimeout(() => { dragged = false; }, 0);
  };
  wheel.addEventListener('pointerup', endDrag);
  wheel.addEventListener('pointercancel', endDrag);

  const fab = h('button', { class: 'wheel-fab no-print', 'aria-label': 'Quick actions', 'aria-expanded': 'false', onClick: () => toggle() },
    h('span', { class: 'ring' }), icon('plus', 26));
  function toggle(force) {
    const open = force ?? fab.getAttribute('aria-expanded') !== 'true';
    fab.setAttribute('aria-expanded', String(open));
    if (!open) { cancelAnimationFrame(spin); rot = 0; vel = 0; layout(); }
    wheel.classList.toggle('open', open); scrim.classList.toggle('open', open);
    wheel.setAttribute('aria-hidden', String(!open));
    for (const b of wheel.querySelectorAll('button')) b.tabIndex = open ? 0 : -1;
    if (open) wheel.querySelector('button')?.focus();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
  return [scrim, wheel, fab];
}

let shell;
let wheelShown = true;
function rebuild() {
  navStatusObserver?.disconnect();
  shell?.remove();
  for (const el of document.querySelectorAll('.wheel, .wheel-scrim, .wheel-fab')) el.remove();
  main = h('main', { class: 'main', id: 'main' });
  shell = h('div', { class: 'app' }, buildRail(), main, buildTabbar());
  let compact = false;
  try { compact = localStorage.getItem('ft.navCompact') === '1'; } catch { /* storage unavailable */ }
  shell.classList.toggle('nav-compact', compact);
  const collapse = rail.querySelector('.rail-collapse');
  collapse.setAttribute('aria-expanded', String(!compact));
  collapse.setAttribute('aria-label', compact ? 'Expand navigation' : 'Collapse navigation');
  collapse.title = compact ? 'Expand navigation' : 'Collapse navigation';
  modulesKey = currentModulesKey();
  wheelShown = wheelEnabled();
  setUsageUser(auth.current()?.id);
  chip?.destroy();
  chip = focusChip({ store, ui, auth, nav });
  shell.append(chip.el);
  document.body.append(shell);
  if (wheelShown) document.body.append(...buildWheel());
  navStatusObserver = new MutationObserver(paintMobileStatus);
  navStatusObserver.observe(rail.querySelector('.notify-bell'), { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] });
  paintMobileStatus();
  homeBadgeSoon(0);
  route();
}

// Rebuild only the floating + wheel (its shortcut set changed), leaving the current page — and its
// scroll position — untouched. A full rebuild() would re-render the page and jump it to the top,
// which looked like the Settings page "resetting" when you toggled a shortcut.
function refreshWheel() {
  for (const el of document.querySelectorAll('.wheel, .wheel-scrim, .wheel-fab')) el.remove();
  wheelShown = wheelEnabled();
  if (wheelShown) document.body.append(...buildWheel());
}

// ---------- banner (offline / demo) ----------

function paintBanner() {
  const offline = mode === 'synced' && syncStatus?.state === 'offline';
  const text = offline
    ? `Offline: showing what's on this device.${syncStatus.waiting ? ` ${syncStatus.waiting} change${syncStatus.waiting === 1 ? '' : 's'} will sync when you're back.` : ''}`
    : null;
  if (!text) { banner?.remove(); banner = null; return; }
  if (!banner) { banner = h('div', { class: 'net-banner no-print', role: 'status' }); document.body.append(banner); }
  put(banner, icon('alert', 14), h('span', null, text));
}

// ---------- the API the Account page and sheets use ----------

const shellApi = {
  store, session, api,
  get sync() { return sync; },
  onSyncStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
  refreshShell: () => rebuild(),
  signOut, switchCompany, leaveDemo, switchDemoUser: () => switchUser(),
};

/** Empty Cache Storage (threat model TM-WEB-04): nothing from this session stays in the service worker's caches. */
async function clearCacheStorage() {
  try { for (const k of await globalThis.caches?.keys?.() || []) await caches.delete(k); } catch { /* not available */ }
}

async function signOut({ keepData = false } = {}) {
  const shared = keepData || Boolean(session.device());
  if (sync) {
    try { await sync.syncNow(); } catch { /* offline */ }
    const { waiting } = sync.status();
    if (waiting && !shared) {
      const ok = await ui.confirmDialog(`${waiting} change${waiting === 1 ? " hasn't" : "s haven't"} reached the server yet. If you sign out now ${waiting === 1 ? 'it is' : 'they are'} lost.`, { title: 'Sign out anyway?', okLabel: 'Sign out' });
      if (!ok) return;
    }
    sync.stop();
  }
  await stopTracking();
  const userId = session.me?.user?.id;
  await session.logout();
  if (shared) {
    await store.close(); // a registered shared iPad keeps the company's data for the next crew member
  } else {
    // A personal device forgets this person's company data: every company database of theirs.
    await store.destroy();
    if (userId) for (const name of await userDatabases(userId)) await deleteDatabase(name);
    await clearCacheStorage();
  }
  session.forget();
  restart(session.device() ? '' : 'sign-in');
}

async function switchCompany(tenantId) {
  try { await sync?.syncNow(); } catch { /* offline: pending changes stay in this company's database */ }
  try {
    await api.post('/api/v1/auth/switch-tenant', { tenantId });
  } catch (e) { ui.toast(e.message, 'error'); return; }
  sync?.stop();
  await stopTracking();
  await store.close();
  if (!session.device()) await clearCacheStorage();
  restart('dashboard');
}

/** Location stops with the session: the iOS geofence would otherwise outlive the page (lib/shift-tracker.js). */
async function stopTracking() {
  try { await tracker?.stop?.(); } catch { /* not running */ }
}

function onSessionEnded(err) {
  const mfa = err?.code === 'mfa_required' || err?.code === 'mfa_enrolment_required';
  const s = ui.openSheet({
    title: mfa ? 'Two-step sign-in needed' : 'Signed out', dialog: true,
    body: h('p', { style: { margin: 0 } }, mfa ? 'Confirm it is you to keep syncing.' : 'Your session ended. Sign in again to keep syncing. Changes on this device are kept until you do.'),
    actions: [ui.button('Later', { variant: 'ghost', onClick: () => s.close() }), ui.button('Sign in', { variant: 'primary', onClick: () => restart('sign-in') })],
  });
}

/** Refresh /me (role, plan, prefs) when back online; the shell redraws when anything changed. */
let lastMeCheck = 0;
async function refreshMe() {
  if (mode !== 'synced' || Date.now() - lastMeCheck < 60_000) return;
  lastMeCheck = Date.now();
  const res = await session.load();
  if (res.state === 'signed-out') return onSessionEnded(res.error);
  if (res.state !== 'signed-in') return;
  const me = res.me;
  if (!me.tenant || me.tenant.id !== store.scope?.tenantId || me.user.id !== store.scope?.userId) return restart('dashboard');
  const before = JSON.stringify([auth.account?.role, auth.account?.perms, session.me?.entitlements]);
  store.setMeta('me', me);
  auth.setAccount(me);
  const changed = await syncPrefs(me, { online: true });
  if (changed.length || before !== JSON.stringify([auth.account?.role, auth.account?.perms, me.entitlements])) rebuild();
}

// ---------- boot ----------

function applyStoredTheme() {
  try { const t = localStorage.getItem('kc.theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* ignore */ }
}

function showGate(view, opts = {}) {
  document.getElementById('boot')?.remove();
  shell?.remove(); shell = null; main = null;
  const root = h('div', { class: 'gate' });
  document.body.append(root);
  document.title = `Sign in · ${BRAND.name}`;
  renderGate(root, view, {
    opts, restart,
    startDemo: () => { session.setDemo(true); restart('dashboard'); },
  });
  registerSW();
}

async function startShell() {
  // Settings can change the theme too; keep the rail's sun/moon in step.
  new MutationObserver(() => {
    const btn = rail?.querySelector('[aria-label="Toggle dark mode"]');
    btn?.firstChild?.replaceWith(icon(isDark() ? 'sun' : 'moon', 20));
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  store.on('*', (e) => { if (e.type === 'reset') { switchCache = null; ui.setCurrency(store.settings().currency); rebuild(); } });
  // Most-used ordering: every record this person files counts toward its job, client and vendor.
  store.on('*', (e) => { for (const [list, id] of usageFromChange(e)) noteUse(list, id); });
  // A module turned on or off (here or on another device): redraw the rail, wheel and screen.
  // So does another currency.
  store.on('settings', () => { switchCache = null; const money = ui.setCurrency(store.settings().currency); if (money || currentModulesKey() !== modulesKey || wheelEnabled() !== wheelShown) rebuild(); });
  // Settings changed this person's + wheel shortcuts (scope 'wheel'): rebuild so the live wheel follows.
  // The home's Quick actions (scope 'home') are a separate list — ignore those.
  addEventListener('ft:wheel-changed', (e) => { if ((e.detail?.scope || 'wheel') === 'wheel') refreshWheel(); });
  startSweeper();
  // A nav-bar back button pops (slides the other way), whatever the depth arithmetic says.
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-nav="back"]')) pendingDir = 'pop'; }, true);
  addEventListener('hashchange', route);
  initSwipeBack(); // iOS edge swipe back/forward (lib/swipe-back.js)
  startProofUploader(store); // checklist photos taken offline go up when the connection is back
  document.getElementById('boot')?.remove();
  rebuild();
  askUnitsOnce();
  registerSW();
  // The invoice folder picked on this computer (lib/parts-folder.js), looked in from any screen.
  if (mode === 'synced' && localStorage.getItem('ft.folder') && auth.can('invoices') && moduleEnabled('parts')) import('./lib/parts-folder.js').then((m) => m.resumeFolder(session.me?.tenant?.id)).catch((e) => console.error(e));
  // Location while clocked in: on only while this person has an open shift (lib/shift-tracker.js).
  import('./lib/shift-tracker.js').then((m) => { tracker = m.startShiftTracker({ store, auth, ui, nav, app: shellApi }); }).catch((e) => console.error(e));
}

function registerSW() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
}

async function startDemo() {
  mode = 'demo';
  await store.open({ kind: 'demo' });
  auth.setAccount(null);
  seedIfEmpty(store);
  ui.setCurrency(store.settings().currency);
  store.setActor(auth.current().id);
  await startShell();
}

/** Signed in (me from the server) or offline with this device's last company (me from cache). */
async function startSynced(me) {
  mode = 'synced';
  session.setDemo(false);
  const p = me ? { userId: me.user.id, tenantId: me.tenant.id } : session.pointer();
  const company = me?.tenant ? { name: me.tenant.name, ...(me.tenant.province ? { province: me.tenant.province } : {}) } : null;
  await store.open({ kind: 'company', userId: p.userId, tenantId: p.tenantId, company });
  if (me) {
    store.setMeta('me', me);
    session.remember(me);
    lastMeCheck = Date.now();
  } else {
    me = store.meta('me');
    if (!me?.tenant || me.user?.id !== p.userId) { await store.close(); session.forget(); return showGate('sign-in', { unreachable: true }); }
    session.me = me;
    session.online = false;
  }
  auth.setAccount(me);
  ui.setCurrency(store.settings().currency);
  syncPrefs(me, { online: session.online }).then((changed) => { if (changed.length && main) rebuild(); }).catch(() => {});

  sync = createSync({
    store, api,
    onStatus: (s) => {
      syncStatus = s;
      paintSync(rail?.querySelector('.sync-btn'), s);
      paintMobileStatus();
      paintBanner();
      for (const fn of statusListeners) { try { fn(s); } catch (e) { console.error(e); } }
    },
    // Reached the server: after an offline start, check the session, role, plan and prefs.
    onSynced: () => {
      if (session.online) return;
      session.online = true;
      lastMeCheck = 0;
      refreshMe().catch(() => {});
    },
    onConflicts: (list) => ui.toast(list.length === 1 ? 'Updated from another device' : `${list.length} records updated from another device`, 'info', 3500),
    onRejected: (list) => ui.toast(`${list.length} change${list.length === 1 ? " wasn't" : "s weren't"} saved on the server. See Sync.`, 'error', 4500),
    onAuthError: onSessionEnded,
  });
  usage = startUsage({ ui, screens: () => visibleModules().filter((m) => moduleUnlocked(m.id)).map((m) => m.id) });
  await startShell();
  addEventListener('focus', () => { refreshMe().catch(() => {}); });
  sync.start();
  import('./lib/announcements.js').then((m) => m.startAnnouncements({ ui, api })).catch((e) => console.error(e));
}

async function boot() {
  applyStoredTheme();
  const { id, query } = parseHash();
  // A one-time reset (or invite) token: keep it in memory and take it out of the address bar.
  if (id === 'reset-password') {
    if (query.token) holdResetToken(query.token);
    history.replaceState(null, '', `${location.pathname}${location.search}#/reset-password`);
    return showGate('reset');
  }
  // The sign-up welcome email's one-time link: same treatment as a reset token.
  if (id === 'welcome') {
    if (query.token) holdWelcomeToken(query.token);
    history.replaceState(null, '', `${location.pathname}${location.search}#/welcome`);
    return showGate('welcome');
  }
  // A link from the website (app.fishtapehq.com/#/demo) opens the device-only demo straight away,
  // unless this device already belongs to a company (signed in, or a shared crew iPad): then the
  // link is dropped and the app starts as usual. "Try the demo" on the sign-in screen still works.
  if (id === 'demo' && !session.isDemo()) {
    if (session.demoLinkAllowed()) session.setDemo(true);
    else ui.toast('This device is set up for your company, so the demo link was ignored. Sign out to try the demo.', 'info', 5000);
    history.replaceState(null, '', `${location.pathname}${location.search}#/dashboard`);
  }
  if (session.isDemo()) return startDemo();
  const res = await session.load();
  if (res.state === 'signed-in') {
    const me = res.me;
    if (me.session?.mfa) return showGate('mfa', { mfa: me.session.mfa });
    if (!me.tenant) return showGate('no-company', { me });
    if (id === 'sign-in') history.replaceState(null, '', `${location.pathname}${location.search}#/dashboard`);
    return startSynced(me);
  }
  if (res.state === 'offline') {
    if (session.pointer()) return startSynced(null);
    return showGate('sign-in', { unreachable: true });
  }
  // Not signed in. Error codes from Google/Microsoft come back as #/sign-in?error=<code>.
  const err = id === 'sign-in' ? query.error : null;
  if (id === 'sign-in') history.replaceState(null, '', `${location.pathname}${location.search}#/sign-in`);
  if (session.device() && !err && id !== 'sign-in') return showGate('crew');
  return showGate('sign-in', { error: err, expired: Boolean(session.pointer()) && !err });
}

// First launch on this device: ask once whether lengths show in metric or imperial.
// The company default (Settings) is preselected; Settings can switch it later.
function askUnitsOnce() {
  if (hasUnitsChoice()) return;
  const fallback = getUnits(store.settings().units);
  const choose = (u) => {
    setUnits(u); s.close();
    ui.toast(u === 'metric' ? 'Lengths in metres and millimetres' : 'Lengths in feet and inches', 'success');
    if (mode === 'synced') syncPrefs(session.me, { online: session.online }).catch(() => {});
    route();
  };
  const option = (u, title, text) => h('button', { type: 'button', class: ['list-row', 'click'], style: { width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit', background: 'transparent', border: 0, borderBottom: '1px solid var(--border)' }, onClick: () => choose(u) },
    h('div', { class: 'grow' }, h('div', { class: 'title' }, title), h('div', { class: 'meta' }, text)),
    u === fallback ? ui.badge('Company default', 'accent') : null);
  const s = ui.openSheet({
    title: 'How do you measure?', dialog: true,
    body: h('div', { class: 'stack' },
      h('p', { class: 'muted', style: { margin: 0 } }, 'Lengths on drawings, wire runs, bends and calculators show in your choice. You can change it any time in Settings.'),
      h('div', { class: 'list' },
        option('metric', 'Metric', 'Metres and millimetres: 3.25 m, 450 mm'),
        option('imperial', 'Imperial', `Feet and inches: 12' 3 5/8"`))),
    // Closing without a choice keeps the company default until they pick.
    actions: [ui.button('Decide later', { variant: 'ghost', onClick: () => s.close() })],
  });
}

// iOS can pinch a fixed-layout web app IN but then refuses to pinch back OUT (WKWebView raises its
// minimum zoom to the current scale). This gives a reliable way back: a button that shows only while
// zoomed and snaps the page to 100% by briefly clamping the viewport. It rides the visual viewport so
// it stays put and the same size while zoomed.
function setupZoomReset() {
  const vp = window.visualViewport;
  const meta = document.querySelector('meta[name="viewport"]');
  if (!vp || !meta) return;
  const btn = h('button', {
    class: 'zoom-reset no-print', type: 'button', 'aria-label': 'Reset zoom to fit', hidden: true,
    onClick: () => {
      const orig = meta.getAttribute('content');
      meta.setAttribute('content', 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
      try { window.scrollTo(0, 0); } catch { /* ignore */ }
      // a stranded canvas (fixed UI scrolled off while zoomed) comes back in the same tap
      try { globalThis.kelbeCanvas?.fit?.(); } catch { /* ignore */ }
      setTimeout(() => meta.setAttribute('content', orig), 350);
    },
  }, icon('minus', 18), h('span', null, 'Reset zoom'));
  document.body.append(btn);
  const update = () => {
    const zoomed = vp.scale > 1.01;
    btn.hidden = !zoomed;
    if (zoomed) btn.style.transform = `translate(${Math.round(vp.offsetLeft)}px, ${Math.round(vp.offsetTop)}px) scale(${(1 / vp.scale).toFixed(3)})`;
  };
  vp.addEventListener('resize', update);
  vp.addEventListener('scroll', update);
  update();
}

setupZoomReset();
boot();

// Exposed for tests and the browser console.
globalThis.kelbe = { store, auth, nav, MODULES, GROUPS, session, moduleEnabled, get sync() { return sync; }, get tracker() { return tracker; } };
