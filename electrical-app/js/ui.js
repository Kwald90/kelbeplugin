// UI kit: a tiny DOM builder plus the Apple-style components every screen uses.
// The rules and examples are in docs/ux/flow-guide.md; css/app.css styles them.
//
//   page({ title, subtitle, actions, back, trailing, search, className }, ...body)  nav bar + large title
//   navButton({ icon, text, label, onClick, href })    compact nav-bar button
//   listGroup({ header, footer, className }, ...rows)  inset grouped list
//   listRow({ icon, tone, leading, title, subtitle, value, badge, href, onClick, swipe, ... })
//   segmented(items, active, onChange, { label })      2 to 5 choices that change one screen
//   searchField({ placeholder, onInput, value })       iOS search bar
//   statusCard({ tone, icon, eyebrow, title, meta, since, action, secondary })  the current state
//   actionBar(primary, ...secondary)                   the one big action in thumb reach
//   quickActions([{ label, icon, tone, href|onClick }])  round shortcut tiles
//   openSheet({ ..., detents, detent, subtitle })      bottom sheet (phones) / form sheet (wider)
//   toast(message, kind, ms)                           banner from the top
//   haptic(kind)                                       Capacitor Haptics in the iOS app, else nothing
//   empty, button, badge, statusBadge, tabs, table, field, formSheet, confirmDialog, promptDialog
import { icon } from './icons.js';
import { isNativeApp, saveAndShare } from './lib/native.js';
import { noteUse, rankOptions } from './lib/usage-rank.js';

export { icon };

/**
 * h('div', { class: 'card', onClick: fn, style: {...}, dataset: {...} }, ...children)
 * Children may be strings, numbers, nodes, arrays, or null/false (skipped).
 * Props starting with "on" become listeners; `class`/`className` set classes;
 * booleans set or drop the attribute; everything else becomes an attribute
 * (or a property for value/checked/selected).
 */
export function h(tag, props, ...children) {
  const el = tag instanceof Node ? tag : document.createElement(tag);
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'indeterminate') el[k] = v;
    else if (k === 'text') el.textContent = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

// ---------- formatting ----------
// Canadian until the company picks another; the same default as lib/money.js.
let currency = 'CAD';
/** Returns true when the currency changed, so the caller can redraw. */
export function setCurrency(c) { const next = c || 'CAD', changed = next !== currency; currency = next; return changed; }
export function fmtMoney(cents, opts = {}) {
  const v = (Number(cents) || 0) / 100;
  return v.toLocaleString('en-CA', { style: 'currency', currency, maximumFractionDigits: opts.whole ? 0 : 2, minimumFractionDigits: opts.whole ? 0 : 2 });
}
/** '1,234.50' or '$12' -> cents (integer). */
export function parseMoney(s) {
  if (typeof s === 'number') return Math.round(s * 100);
  const n = parseFloat(String(s ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
export const centsToInput = (c) => ((Number(c) || 0) / 100).toFixed(2);
export function fmtDate(d, opts) {
  if (!d) return '—';
  const date = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T00:00:00') : new Date(d);
  if (isNaN(date)) return '—';
  return date.toLocaleDateString(undefined, opts || { month: 'short', day: 'numeric', year: 'numeric' });
}
export function fmtDateTime(d) {
  if (!d) return '—';
  const date = new Date(d);
  return isNaN(date) ? '—' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function fmtTime(d) {
  if (!d) return '—';
  return new Date(d).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
export function fmtHours(h) { return `${(Math.round((Number(h) || 0) * 100) / 100).toFixed(2)} h`; }
export function fmtNum(n, d = 0) { return (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }); }
/** Local date as YYYY-MM-DD. */
export function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return localDay(d);
}
export function localDay(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
export function daysUntil(day) {
  if (!day) return Infinity;
  const a = new Date(today() + 'T00:00:00'), b = new Date(String(day).slice(0, 10) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}
export function initials(name = '') { return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?'; }
export function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- primitives ----------
export function button(label, opts = {}) {
  const { variant = 'secondary', icon: ic, onClick, size, title, type = 'button', disabled, href } = opts;
  const cls = ['btn', variant, size, !label && ic ? 'icon' : null];
  const kids = [ic ? icon(ic, size === 'sm' ? 16 : size === 'xl' ? 22 : 18) : null, label ? h('span', null, label) : null];
  if (href) return h('a', { class: cls, href, title, 'aria-label': !label ? title : null }, kids);
  return h('button', { class: cls, type, onClick, title, disabled, 'aria-label': !label ? title : null }, kids);
}

export function badge(text, tone = 'neutral') { return h('span', { class: ['badge', tone] }, text); }

/** Map a status word to a badge tone, shared so every module colours statuses the same way. */
export const STATUS_TONE = {
  new: 'info', contacted: 'info', 'site-visit': 'accent', quoted: 'accent', won: 'success', lost: 'danger',
  lead: 'neutral', scheduled: 'info', 'in-progress': 'accent', 'on-hold': 'warning', complete: 'success', invoiced: 'success',
  draft: 'neutral', sent: 'info', accepted: 'success', declined: 'danger', partial: 'warning', paid: 'success', void: 'neutral', overdue: 'danger',
  pending: 'warning', approved: 'success', rejected: 'danger', applied: 'info', issued: 'success', closed: 'neutral',
  passed: 'success', failed: 'danger', open: 'neutral', pass: 'success', fail: 'danger', na: 'neutral',
  active: 'success', done: 'neutral', stopped: 'neutral', queued: 'info', expired: 'danger', expiring: 'warning', valid: 'success',
};
export function statusBadge(status) { return badge(String(status || '—').replace(/-/g, ' '), STATUS_TONE[status] || 'neutral'); }

export function stat({ label, value, hint, tone }) {
  return h('div', { class: ['card', 'stat', tone] }, h('span', { class: 'label' }, label), h('span', { class: 'value' }, value), hint ? h('span', { class: 'hint' }, hint) : null);
}

/**
 * Empty state: empty({ icon, title, text, action, compact }). One sentence of what to do next and,
 * when there is one, the single action that does it.
 */
export function empty({ icon: ic = 'zap', title, text, action, compact }) {
  return h('div', { class: ['empty', compact ? 'compact' : null] }, h('div', { class: 'ico', 'aria-hidden': 'true' }, icon(ic, 26)), h('h3', null, title), text ? h('p', null, text) : null, action || null);
}

// ---------- haptics ----------
const IMPACT = { light: 'LIGHT', medium: 'MEDIUM', heavy: 'HEAVY' };
/**
 * A tap you can feel, in the iOS app only (Capacitor Haptics when the plugin is installed).
 * kind: 'light' | 'medium' | 'heavy' (impact), 'selection' (a picker or segment moved),
 * 'success' | 'warning' | 'error' (an outcome). Anywhere else it does nothing.
 */
export function haptic(kind = 'light') {
  try {
    const H = globalThis.Capacitor?.Plugins?.Haptics;
    if (!H) return;
    const p = ['success', 'warning', 'error'].includes(kind) ? H.notification?.({ type: kind.toUpperCase() })
      : kind === 'selection' ? (H.selectionChanged ? H.selectionChanged() : H.impact?.({ style: 'LIGHT' }))
        : H.impact?.({ style: IMPACT[kind] || 'LIGHT' });
    p?.catch?.(() => {});
  } catch { /* no haptics */ }
}

// ---------- page: nav bar + large title ----------
const scrollParent = (el) => {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return document.scrollingElement || document.documentElement;
};

/**
 * Page wrapper: page({ title, subtitle, actions, back, trailing, search, className }, ...body)
 *   title     the large title; it collapses into the nav bar as the page scrolls
 *   subtitle  one line under the title (a date, a count, "1234 · Smith reno")
 *   actions   buttons under the title (the screen's secondary actions; keep it to one or two)
 *   back      { href, label } shows "‹ label" in the nav bar (detail screens)
 *   trailing  compact nav-bar buttons on the right (a "+" or "Edit"; use ui.navButton)
 *   search    a node (ui.searchField) placed under the title, above the content
 */
export function page({ title, subtitle, actions = [], back, trailing = [], search, className }, ...body) {
  const smallTitle = h('div', { class: 'navbar-title', 'aria-hidden': 'true' }, title);
  const navbar = h('div', { class: 'navbar' },
    h('div', { class: 'navbar-leading' }, back ? h('a', { class: 'navbar-back', href: back.href, dataset: { nav: 'back' }, 'aria-label': `Back to ${back.label || 'previous screen'}` },
      icon('chevron-left', 24), h('span', { class: 'navbar-back-label' }, back.label || 'Back')) : null),
    smallTitle,
    h('div', { class: 'navbar-trailing' }, trailing));
  const h1 = h('h1', null, title);
  const actionList = (actions || []).filter(Boolean);
  const el = h('div', { class: ['content', 'page', back ? 'has-back' : null, className] },
    navbar,
    h('header', { class: 'page-head' },
      h('div', { class: 'page-titles' }, h1, subtitle ? h('div', { class: 'sub' }, subtitle) : null),
      actionList.length ? h('div', { class: 'actions' }, actionList) : null),
    search ? h('div', { class: 'page-search' }, search) : null,
    body);
  // The large title collapses into the nav bar once it scrolls under it (iOS scroll-edge behaviour).
  const arm = (tries = 0) => {
    if (!el.isConnected) { if (tries < 60) requestAnimationFrame(() => arm(tries + 1)); return; }
    const sc = scrollParent(el);
    const onScroll = () => {
      if (!el.isConnected) { sc.removeEventListener('scroll', onScroll); return; }
      const under = h1.getBoundingClientRect().bottom <= navbar.getBoundingClientRect().bottom + 2;
      el.classList.toggle('is-collapsed', under);
      el.classList.toggle('is-scrolled', (sc.scrollTop || 0) > 1);
    };
    sc.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  };
  arm();
  return el;
}

/** A compact nav-bar button: navButton({ icon, label, onClick, href }). Icon-only shows label to screen readers. */
export function navButton({ icon: ic, label, onClick, href, text }) {
  const kids = [ic ? icon(ic, 22) : null, text ? h('span', null, text) : null];
  const props = { class: ['navbar-btn', text ? 'has-text' : null], title: label, 'aria-label': label, onClick };
  return href ? h('a', { ...props, href }, kids) : h('button', { ...props, type: 'button' }, kids);
}

export function section(title, ...body) { return [h('h2', { class: 'section' }, title), ...body]; }

/** Tabs (role=tablist), drawn as a segmented control. For two to four choices prefer ui.segmented. */
export function tabs(items, active, onChange) {
  const el = h('div', { class: 'tabs', role: 'tablist' }, items.map((it) =>
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(it.id === active), onClick: () => { haptic('selection'); onChange(it.id); } }, it.label)));
  // A row wider than the screen scrolls; once it is on screen, bring the open tab into view.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
    const cur = el.querySelector('[aria-selected="true"]');
    if (!cur || el.scrollWidth <= el.clientWidth) return;
    const end = cur.offsetLeft - el.offsetLeft + cur.offsetWidth;
    if (end > el.scrollLeft + el.clientWidth) el.scrollLeft = end - el.clientWidth + 8;
  });
  return el;
}

/**
 * Segmented control: segmented([{ id, label }], active, onChange, { label }). Two to five short
 * choices that change what one screen shows (Mine / Crew, Active / Closed). Arrow keys move.
 * Returns the element; el.set(id) changes the selection without calling onChange.
 */
export function segmented(items, active, onChange, { label = 'View', className } = {}) {
  let cur = active;
  const btns = items.map((it, i) => h('button', {
    type: 'button', role: 'radio', class: 'segment', dataset: { id: it.id },
    'aria-checked': String(it.id === cur), tabindex: it.id === cur ? 0 : -1,
    onClick: () => pick(it.id, true),
    onKeydown: (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const next = items[(i + d + items.length) % items.length];
      pick(next.id, true);
      btns[items.indexOf(next)].focus();
    },
  }, h('span', { class: 'segment-label' }, it.label), it.count != null ? h('span', { class: 'segment-count' }, String(it.count)) : null));
  const el = h('div', { class: ['segmented', className], role: 'radiogroup', 'aria-label': label }, h('span', { class: 'segmented-thumb', 'aria-hidden': 'true' }), btns);
  const paint = () => {
    const i = Math.max(0, items.findIndex((it) => it.id === cur));
    el.style.setProperty('--seg-count', String(items.length));
    el.style.setProperty('--seg-index', String(i));
    btns.forEach((b, j) => { b.setAttribute('aria-checked', String(j === i)); b.tabIndex = j === i ? 0 : -1; });
  };
  function pick(id, user) {
    if (id === cur) return;
    cur = id; paint();
    if (user) { haptic('selection'); onChange?.(id); }
  }
  el.set = (id) => pick(id, false);
  paint();
  return el;
}

export function searchBox(placeholder, onInput, value = '') {
  const input = h('input', { type: 'search', placeholder, value, 'aria-label': placeholder, onInput: (e) => onInput(e.target.value) });
  return h('label', { class: 'field search' }, icon('search', 16), input);
}

/**
 * iOS search field: searchField({ placeholder, onInput, value, autofocus }). A filled, rounded bar
 * with a magnifier and a clear button. Put it under the large title (page({ search })).
 */
export function searchField({ placeholder = 'Search', onInput, value = '', label, onSubmit } = {}) {
  const input = h('input', { type: 'search', class: 'search-field-input', placeholder, value, 'aria-label': label || placeholder, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
    onInput: (e) => { clearBtn.hidden = !e.target.value; onInput?.(e.target.value); },
    onKeydown: (e) => { if (e.key === 'Enter') onSubmit?.(e.target.value); if (e.key === 'Escape' && input.value) { e.stopPropagation(); input.value = ''; clearBtn.hidden = true; onInput?.(''); } } });
  const clearBtn = h('button', { type: 'button', class: 'search-field-clear', 'aria-label': 'Clear search', hidden: !value, onClick: () => { input.value = ''; clearBtn.hidden = true; onInput?.(''); input.focus(); } }, icon('x', 14));
  const el = h('label', { class: 'search-field' }, icon('search', 18), input, clearBtn);
  el.input = input;
  return el;
}

// ---------- inset grouped lists ----------
let openSwipe = null; // the row whose swipe actions are showing (one at a time)
// Guarded: the server tests load this module in Node, where there is no document.
if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => { if (openSwipe && !openSwipe.contains(e.target)) closeSwipe(); }, true);
function closeSwipe() { if (!openSwipe) return; openSwipe.classList.remove('swiped'); openSwipe.style.removeProperty('--swipe-x'); openSwipe = null; }

/**
 * An inset grouped list (iOS Settings style): listGroup({ header, footer, className, label }, ...rows).
 * Rows are listRow() nodes (or any node). The header is a short uppercase-free label; the footer a
 * one-line explanation under the group.
 */
export function listGroup({ header, footer, className, label, action } = {}, ...rows) {
  const kids = rows.flat(Infinity).filter(Boolean);
  return h('section', { class: ['ios-group', className], 'aria-label': label || (typeof header === 'string' ? header : null) },
    header || action ? h('div', { class: 'ios-group-header' }, h('h2', null, header || ''), action || null) : null,
    h('div', { class: 'ios-list', role: 'list' }, kids),
    footer ? h('p', { class: 'ios-group-footer' }, footer) : null);
}

/**
 * One list row: listRow({ icon, tone, leading, title, subtitle, value, badge, href, onClick, chevron,
 *   accessory, swipe, danger, dataset, label, multiline })
 *   icon/tone   a coloured rounded tile on the left (tone: amber blue green red purple teal orange gray)
 *   leading     any node instead of the tile (an avatar, a status dot)
 *   value       right-aligned secondary text ("2 h 14 m", "$1,200")
 *   href/onClick  makes the row a link or button; a chevron shows unless chevron: false
 *   swipe       [{ label, icon, tone: 'danger'|'accent'|'info'|'neutral', onClick }] trailing swipe
 *               actions. They are also real buttons: Tab reaches them and they show on focus.
 */
export function listRow(o = {}) {
  const { icon: ic, tone = 'gray', leading, title, subtitle, value, badge: b, href, onClick, accessory, swipe = [], danger, dataset, label, multiline, target, rel } = o;
  const interactive = Boolean(href || onClick);
  const chevron = o.chevron ?? (interactive && !danger);
  const tag = href ? 'a' : onClick ? 'button' : 'div';
  const lead = leading || (ic ? h('span', { class: ['ios-tile', `tone-${tone}`], 'aria-hidden': 'true' }, icon(ic, 18)) : null);
  const row = h(tag, {
    class: ['ios-row', interactive ? 'is-link' : null, danger ? 'is-danger' : null, multiline ? 'is-multiline' : null],
    href, target, rel, type: tag === 'button' ? 'button' : null, 'aria-label': label || null, dataset,
    onClick: onClick ? (e) => { if (wrap.dataset.dragged) { e.preventDefault(); return; } onClick(e); } : (href ? (e) => { if (wrap.dataset.dragged) e.preventDefault(); } : null),
  },
  lead,
  h('span', { class: 'ios-row-body' },
    h('span', { class: 'ios-row-text' },
      h('span', { class: 'ios-row-title' }, title),
      subtitle ? h('span', { class: 'ios-row-sub' }, subtitle) : null),
    b || null,
    value != null && value !== '' ? h('span', { class: 'ios-row-value' }, value) : null,
    accessory || null,
    chevron ? h('span', { class: 'ios-row-chev', 'aria-hidden': 'true' }, icon('chevron-right', 18)) : null));
  const acts = swipe.filter(Boolean);
  const wrap = h('div', { class: ['ios-row-wrap', acts.length ? 'has-swipe' : null], role: 'listitem' }, row);
  if (!acts.length) return wrap;
  const tray = h('div', { class: 'ios-swipe-actions' }, acts.map((a) => h('button', {
    type: 'button', class: ['ios-swipe-btn', `tone-${a.tone || 'neutral'}`], 'aria-label': a.ariaLabel || `${a.label}${typeof title === 'string' ? `: ${title}` : ''}`,
    onClick: (e) => { e.stopPropagation(); closeSwipe(); haptic('medium'); a.onClick?.(e); },
  }, a.icon ? icon(a.icon, 20) : null, h('span', null, a.label))));
  wrap.append(tray);
  wrap.style.setProperty('--swipe-n', String(acts.length));
  // Drag left to reveal. Vertical scrolling wins until the finger clearly moves sideways.
  let x0 = 0, y0 = 0, dx = 0, mode = null, base = 0;
  const width = () => tray.getBoundingClientRect().width || acts.length * 80;
  wrap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('.ios-swipe-actions')) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; mode = null; base = wrap.classList.contains('swiped') ? -width() : 0;
    delete wrap.dataset.dragged;
  });
  wrap.addEventListener('pointermove', (e) => {
    if (mode === 'no' || (e.buttons === 0 && e.pointerType === 'mouse')) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!mode) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      mode = Math.abs(mx) > Math.abs(my) * 1.2 ? 'x' : 'no';
      if (mode !== 'x') return;
      if (openSwipe && openSwipe !== wrap) closeSwipe();
      wrap.classList.add('dragging');
      try { wrap.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    dx = Math.max(-width() - 48, Math.min(0, base + mx));
    wrap.style.setProperty('--swipe-x', `${dx}px`);
    wrap.dataset.dragged = '1';
  });
  const end = () => {
    if (mode !== 'x') { mode = null; return; }
    mode = null;
    wrap.classList.remove('dragging');
    const open = -dx > width() / 2;
    wrap.style.removeProperty('--swipe-x');
    wrap.classList.toggle('swiped', open);
    if (open) { openSwipe = wrap; haptic('light'); } else if (openSwipe === wrap) openSwipe = null;
    setTimeout(() => { delete wrap.dataset.dragged; }, 0);
  };
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
  return wrap;
}

// ---------- status card, action bar ----------
/** "2 h 14 m" / "14 m" / "just now" for a duration in ms. */
export function fmtElapsed(ms) {
  const min = Math.max(0, Math.floor((Number(ms) || 0) / 60000));
  if (min < 1) return 'just now';
  const hr = Math.floor(min / 60);
  return hr ? `${hr} h ${String(min % 60).padStart(2, '0')} m` : `${min} m`;
}

/**
 * The current state, on top of the screen: statusCard({ tone, icon, eyebrow, title, meta, since,
 * action, secondary, label, children }). One per screen. `since` (ISO time) shows a live timer.
 * tone: 'live' (on the clock, dark card), 'accent', 'info', 'success', 'warning', 'danger', 'neutral'.
 */
export function statusCard({ tone = 'neutral', icon: ic, eyebrow, title, meta, since, action, secondary, label, children, dataset }) {
  const timer = since ? h('span', { class: 'status-timer num', role: 'timer', 'aria-live': 'off' }, fmtElapsed(Date.now() - Date.parse(since))) : null;
  const el = h('section', { class: ['status-card', `tone-${tone}`], 'aria-label': label || eyebrow || 'Status', dataset },
    h('div', { class: 'status-top' },
      ic ? h('span', { class: 'status-icon', 'aria-hidden': 'true' }, icon(ic, 20)) : null,
      eyebrow ? h('span', { class: 'status-eyebrow' }, tone === 'live' ? h('span', { class: 'status-live-dot', 'aria-hidden': 'true' }) : null, eyebrow) : null,
      timer),
    h('h2', { class: 'status-title' }, title),
    meta ? h('div', { class: 'status-meta' }, meta) : null,
    children || null,
    action || secondary ? h('div', { class: 'status-actions' }, action || null, secondary || null) : null);
  if (timer) {
    const tick = setInterval(() => {
      if (!el.isConnected) { if (el.dataset.mounted) clearInterval(tick); return; }
      el.dataset.mounted = '1';
      timer.textContent = fmtElapsed(Date.now() - Date.parse(since));
    }, 15000);
    // Not yet in the page: stop once it has been mounted and removed, or never mounted within a minute.
    setTimeout(() => { if (!el.isConnected && !el.dataset.mounted) clearInterval(tick); }, 60000);
  }
  return el;
}

/**
 * The screen's one big action, in thumb reach at the bottom: actionBar(primary, ...secondary).
 * Each is a node or { label, icon, onClick, href, variant }. The primary fills the width; secondaries
 * are compact. On phones it floats above the tab bar; on wide screens it sticks to the bottom of the page.
 */
export function actionBar(primary, ...secondary) {
  const make = (b, isPrimary) => {
    if (!b) return null;
    if (b instanceof Node) return b;
    const btn = button(b.label, { variant: b.variant || (isPrimary ? 'primary' : 'secondary'), icon: b.icon, onClick: b.onClick ? (e) => { haptic(isPrimary ? 'medium' : 'light'); b.onClick(e); } : null, href: b.href, title: b.title || b.label, size: isPrimary ? 'xl' : 'lg', disabled: b.disabled });
    if (b.dataset) Object.assign(btn.dataset, b.dataset);
    return btn;
  };
  return h('div', { class: 'action-bar no-print' }, h('div', { class: 'action-bar-inner' },
    secondary.flat().filter(Boolean).map((b) => make(b, false)), make(primary, true)));
}

/** A row of round icon shortcuts (Quick actions): quickActions([{ label, icon, href, onClick, tone }]). */
export function quickActions(items, { label = 'Quick actions' } = {}) {
  return h('nav', { class: 'quick-actions', 'aria-label': label }, items.filter(Boolean).map((a) => h(a.href ? 'a' : 'button', {
    class: 'quick-action', href: a.href, type: a.href ? null : 'button', onClick: a.onClick ? () => { haptic('light'); a.onClick(); } : null, dataset: a.dataset,
  }, h('span', { class: ['ios-tile', 'lg', `tone-${a.tone || 'gray'}`], 'aria-hidden': 'true' }, icon(a.icon, 22)), h('span', { class: 'quick-action-label' }, a.label))));
}

/**
 * table({ columns: [{ key, label, render?(row), align?, sort?(row)->value }], rows, onRowClick?, empty? })
 * Click a header with `sort` to sort by it.
 */
export function table({ columns, rows, onRowClick, empty: emptyNode }) {
  if (!rows.length && emptyNode) return emptyNode;
  let sortKey = null, dir = 1;
  const tbody = h('tbody');
  const draw = () => {
    clear(tbody);
    let data = rows;
    if (sortKey) {
      const col = columns.find((c) => c.key === sortKey);
      data = [...rows].sort((a, b) => { const x = col.sort(a), y = col.sort(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
    }
    for (const r of data) {
      tbody.append(h('tr', { class: onRowClick ? 'click' : null, onClick: onRowClick ? () => onRowClick(r) : null, tabindex: onRowClick ? 0 : null,
        onKeydown: onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : null },
        columns.map((c) => h('td', { class: c.align === 'right' ? 'right num' : null }, c.render ? c.render(r) : (r[c.key] ?? '—')))));
    }
  };
  const thead = h('thead', null, h('tr', null, columns.map((c) => h('th', {
    class: [c.sort ? 'sortable' : null, c.align === 'right' ? 'right' : null],
    onClick: c.sort ? () => { dir = sortKey === c.key ? -dir : 1; sortKey = c.key; draw(); } : null,
  }, c.label))));
  draw();
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, thead, tbody));
}

// ---------- forms ----------
/**
 * field({ label, name, type, value, options, required, placeholder, step, min, max, hint, rows, span })
 * type: text | number | money | date | datetime-local | time | email | tel | select | textarea | checkbox | color
 * options: [{ value, label }] or ['a','b'].
 * rank: a usage list name ('jobs', 'clients'…): the select lists the person's most-used choices
 * first (blank choices stay on top) and counts each pick (lib/usage-rank.js).
 */
export function field(f) {
  const { label, name, type = 'text', value, options = [], required, placeholder, step, min, max, hint, rows, span, readonly, rank } = f;
  let control;
  if (type === 'select') {
    control = h('select', { name, required, onChange: rank ? (e) => noteUse(rank, e.target.value) : null }, (rank ? rankOptions(rank, options) : options).map((o) => {
      const opt = typeof o === 'object' ? o : { value: o, label: o };
      return h('option', { value: opt.value, selected: String(opt.value) === String(value ?? '') }, opt.label);
    }));
  } else if (type === 'textarea') {
    control = h('textarea', { name, required, placeholder, rows: rows || 4, readonly }, value ?? '');
  } else if (type === 'checkbox') {
    control = h('input', { type: 'checkbox', name, checked: !!value });
    return h('label', { class: ['field', 'check', span ? 'span-2' : null] }, control, h('span', null, label));
  } else {
    const isMoney = type === 'money';
    control = h('input', {
      name, required, placeholder, readonly, min, max,
      type: isMoney ? 'number' : type,
      step: isMoney ? '0.01' : step,
      inputmode: isMoney || type === 'number' ? 'decimal' : null,
      value: isMoney ? (value == null ? '' : centsToInput(value)) : (value ?? ''),
      dataset: { kind: type },
    });
  }
  return h('label', { class: ['field', span ? 'span-2' : null] }, h('span', null, label, required ? ' *' : ''), control, hint ? h('span', { class: 'hint' }, hint) : null);
}

/** Read every named control of a form into an object. number -> Number, money -> cents, checkbox -> boolean. */
export function readForm(form) {
  const out = {};
  for (const el of form.querySelectorAll('[name]')) {
    const kind = el.dataset.kind || el.type;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (kind === 'money') out[el.name] = parseMoney(el.value);
    else if (kind === 'number') out[el.name] = el.value === '' ? null : Number(el.value);
    else out[el.name] = el.value;
  }
  return out;
}

/** formGrid(fields) -> a responsive grid of field() nodes. */
export function formGrid(fields) { return h('div', { class: 'form-grid' }, fields.map((f) => (f instanceof Node ? f : field(f)))); }

// ---------- overlays ----------
const openStack = [];
if (typeof document !== 'undefined') document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openStack.length) openStack[openStack.length - 1](); });
/** Close every open sheet and dialog, top first (an iOS edge swipe back leaves the screen they were on). */
export function closeOverlays() { for (const close of [...openStack].reverse()) close(); }

const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const isCompact = () => { try { return matchMedia('(max-width: 760px)').matches; } catch { return false; } };
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A closing overlay is removed at once (so code and tests never see a stale .sheet or .dialog);
 * an empty box with its shape and colour animates away in its place. No content, no classes
 * of the real overlay, nothing focusable.
 */
function ghostOut(node, kind) {
  if (reducedMotion() || !node.isConnected) return;
  const r = node.getBoundingClientRect();
  const cs = getComputedStyle(node);
  const g = document.createElement('div');
  g.className = `overlay-ghost ${kind}`;
  g.setAttribute('aria-hidden', 'true');
  Object.assign(g.style, {
    left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
    background: cs.backgroundColor, borderRadius: cs.borderRadius, boxShadow: cs.boxShadow, zIndex: cs.zIndex,
  });
  document.body.append(g);
  setTimeout(() => g.remove(), 260);
}

/**
 * openSheet({ title, body, actions, wide, onClose, dialog, initialFocus, detents, detent, subtitle })
 *   -> { el, body, close, setDetent }
 * `body` may be a node or a function (close) => node. `actions` are nodes for the footer.
 *
 * Phones: a bottom sheet with a grabber. It sizes to its content up to the "large" detent; drag the
 * grabber or header to resize, drag down to dismiss. detents: ['medium', 'large'] (default) and
 * detent: 'medium' to open half-height. iPad and desktop: a centred form sheet. `dialog: true` is an
 * alert-style centred dialog everywhere (confirmations, short questions). Escape, the scrim and the
 * close button dismiss; Tab stays inside; focus returns to where it was.
 */
export function openSheet({ title, body, actions = [], wide, onClose, dialog, initialFocus, detents = ['medium', 'large'], detent, subtitle }) {
  const prevFocus = document.activeElement;
  const scrim = h('div', { class: 'scrim', onClick: () => close() });
  const bodyEl = h('div', { class: 'sheet-body' });
  const grabber = dialog ? null : h('button', { type: 'button', class: 'sheet-grabber', 'aria-label': 'Resize sheet', onClick: () => setDetent(current === 'large' ? 'medium' : 'large') });
  const head = h('header', { class: 'sheet-head' },
    h('div', { class: 'sheet-titles' }, h('h2', null, title), subtitle ? h('div', { class: 'sheet-sub' }, subtitle) : null),
    button('', { variant: 'ghost', icon: 'x', title: 'Close', onClick: () => close() }));
  const panel = h('section', { class: [dialog ? 'dialog' : 'sheet', wide ? 'wide' : null], role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    grabber, head, bodyEl,
    actions.length ? h('footer', { class: 'sheet-foot' }, actions) : null);
  let closed = false;
  let current = null; // null = fit content
  function setDetent(d) {
    if (dialog || !detents.includes(d)) return;
    current = d;
    panel.dataset.detent = d;
    panel.style.removeProperty('--sheet-drag');
    haptic('selection');
  }
  function close() {
    if (closed) return;
    closed = true;
    ghostOut(scrim, 'ghost-scrim'); ghostOut(panel, !dialog && isCompact() ? 'ghost-down' : 'ghost-pop');
    scrim.remove(); panel.remove();
    const i = openStack.indexOf(close); if (i >= 0) openStack.splice(i, 1);
    onClose?.();
    prevFocus?.focus?.();
  }
  append(bodyEl, [typeof body === 'function' ? body(close) : body]);
  if (detent) setDetent(detent);
  // Keep Tab inside the sheet.
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = [...panel.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // Drag the grabber or header: resize between detents, or pull down to dismiss (phones only).
  if (!dialog) {
    let y0 = 0, h0 = 0, dy = 0, dragging = false, t0 = 0;
    const down = (e) => {
      if (!isCompact() || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('button:not(.sheet-grabber), a, input, select, textarea')) return;
      dragging = true; dy = 0; y0 = e.clientY; t0 = Date.now(); h0 = panel.getBoundingClientRect().height;
      panel.classList.add('dragging');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const move = (e) => {
      if (!dragging) return;
      dy = e.clientY - y0;
      panel.style.setProperty('--sheet-drag', `${Math.round(h0 - dy)}px`);
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      panel.classList.remove('dragging');
      const v = dy / Math.max(1, Date.now() - t0); // px per ms, + is down
      const vh = innerHeight;
      const hNow = h0 - dy;
      if (Math.abs(dy) < 6) { panel.style.removeProperty('--sheet-drag'); return; }
      if (dy > 0 && (v > 0.8 || hNow < Math.min(h0, vh * 0.5) * 0.6)) { haptic('light'); close(); return; }
      setDetent(hNow > vh * 0.72 ? 'large' : detents.includes('medium') ? 'medium' : 'large');
    };
    for (const t of [grabber, head]) {
      t.addEventListener('pointerdown', down);
      t.addEventListener('pointermove', move);
      t.addEventListener('pointerup', up);
      t.addEventListener('pointercancel', up);
    }
  }
  document.body.append(scrim, panel);
  openStack.push(close);
  setTimeout(() => {
    if (closed) return;
    ((initialFocus && panel.querySelector(initialFocus)) || panel.querySelector('input,select,textarea,button:not([title=Close]):not(.sheet-grabber)') || panel).focus?.({ preventScroll: true });
  }, 30);
  return { el: panel, body: bodyEl, close, setDetent };
}

/**
 * formSheet({ title, fields, submitLabel, onSubmit(values) -> false|void, danger: { label, onClick } })
 * The common "edit a record in a side sheet" pattern. Return false from onSubmit to keep it open.
 */
export function formSheet({ title, fields, submitLabel = 'Save', onSubmit, extra, danger, wide }) {
  const form = h('form', { class: 'stack', onSubmit: (e) => { e.preventDefault(); submit(); } }, formGrid(fields), extra || null, h('button', { type: 'submit', hidden: true }));
  const actions = [
    danger ? button(danger.label, { variant: 'ghost danger', onClick: () => { danger.onClick(); sheet.close(); } }) : null,
    h('span', { class: 'grow' }),
    button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }),
    button(submitLabel, { variant: 'primary', onClick: () => submit() }),
  ].filter(Boolean);
  const sheet = openSheet({ title, body: form, actions, wide });
  function submit() {
    if (!form.reportValidity()) return;
    if (onSubmit(readForm(form), form) !== false) sheet.close();
  }
  return sheet;
}

export function confirmDialog(message, { title = 'Are you sure?', okLabel = 'Confirm', danger = true } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const s = openSheet({
      title, dialog: true, body: h('p', { style: { margin: 0 } }, message),
      actions: [
        button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
        button(okLabel, { variant: danger ? 'danger solid' : 'primary', onClick: () => { answered = true; resolve(true); s.close(); } }),
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

export function promptDialog(message, { title = 'Enter a value', value = '', okLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const input = h('input', { class: 'input', value, onKeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } } });
    const ok = () => { done = true; resolve(input.value); s.close(); };
    const s = openSheet({ title, dialog: true, body: h('label', { class: 'field' }, h('span', null, message), input),
      actions: [button('Cancel', { variant: 'ghost', onClick: () => s.close() }), button(okLabel, { variant: 'primary', onClick: ok })],
      onClose: () => { if (!done) resolve(null); } });
  });
}

let toastHost;
const TOAST_ICON = { success: 'check', error: 'alert', info: 'info', warning: 'alert' };
/**
 * Feedback banner at the top of the screen (iOS style): toast(message, kind, ms).
 * kind: 'info' | 'success' | 'error' | 'warning'. Tap or swipe it up to dismiss. Errors stay longer
 * and are announced assertively. Success and error also tap the haptic engine in the iOS app.
 */
export function toast(message, kind = 'info', ms = 2600) {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  if (!toastHost.isConnected) document.body.append(toastHost);
  const t = h('div', { class: ['toast', kind], role: kind === 'error' ? 'alert' : null },
    h('span', { class: 'toast-ico', 'aria-hidden': 'true' }, icon(TOAST_ICON[kind] || 'info', 16)), h('span', { class: 'toast-text' }, message));
  // Newest on top, at most three at a time.
  toastHost.prepend(t);
  while (toastHost.children.length > 3) toastHost.lastElementChild.remove();
  if (kind === 'success' || kind === 'error') haptic(kind);
  if (kind === 'error') globalThis.dispatchEvent?.(new CustomEvent('ft:problem', { detail: String(message) })); // lib/usage-log.js
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    if (reducedMotion()) { t.remove(); return; }
    t.classList.add('leaving');
    setTimeout(() => t.remove(), 200);
  };
  let y0 = null;
  t.addEventListener('pointerdown', (e) => { y0 = e.clientY; });
  t.addEventListener('pointermove', (e) => { if (y0 != null && e.clientY - y0 < -12) { y0 = null; dismiss(); } });
  t.addEventListener('click', dismiss);
  setTimeout(dismiss, Math.max(ms, kind === 'error' ? 4000 : 0));
}

/** Trigger a download of text or a Blob. */
export function download(filename, content, type = 'application/json') {
  // In the iOS app <a download> does nothing: save to Files and open the share sheet instead.
  if (isNativeApp()) return saveAndShare(filename, content, type).catch((e) => toast(`Couldn't save ${filename}: ${e.message}`, 'error', 4500));
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Pick a file; resolves to a File or null. */
export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
    document.body.append(input); input.click();
  });
}

/** Options most-used first for a usage list (blank choices stay on top); see field({ rank }). */
export { rankOptions, noteUse };

/** <select> of records for forms: options('clients', 'name') -> [{value,label}] with a blank first row. */
export function recordOptions(rows, labelKey = 'name', blank = '— none —') {
  return [{ value: '', label: blank }, ...rows.map((r) => ({ value: r.id, label: typeof labelKey === 'function' ? labelKey(r) : r[labelKey] }))];
}
