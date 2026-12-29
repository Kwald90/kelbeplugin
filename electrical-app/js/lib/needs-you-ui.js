// "Needs you": the first thing on Today and on the dashboard. Everything to follow up on, marked
// red, then the unread notifications; a row goes away once it is done or read. The Today tab shows
// the same number. The rules are in lib/attention.js; the notifications in modules/notifications.js.
import { attentionItems, needsYou } from './attention.js';
import { moneyFormatter } from './money.js';
import { KIND_ICON, KIND_LABEL, timeAgo } from './notify.js';
import { items as notifications, markRead, onNotifications } from '../modules/notifications.js';
import { tmSources } from '../modules/jobs.js';

const TILE = { danger: 'red', warning: 'orange', accent: 'amber', success: 'green', info: 'blue' };

/** The rows for the signed-in person. `billing` adds unbilled time and material: slow at a big company, and only good to know. */
function rowsNow({ store, auth, ui }, billing) {
  const me = { employeeId: auth.current()?.id || null, manager: auth.isManager(), seesMoney: auth.seesMoney?.() ?? false, can: (p) => auth.can(p) };
  return attentionItems({ store, me, day: ui.today(), daysUntil: ui.daysUntil, fmtDate: ui.fmtDate, money: moneyFormatter(store.settings()),
    tmSources: billing && me.seesMoney && auth.can('invoices') ? { ...tmSources(store), dayOf: ui.localDay } : null });
}

/** { items, count, unread }: the number on the Today tab. */
export const needsYouNow = (ctx) => needsYou(rowsNow(ctx, false), notifications());

/**
 * The section, built once per screen: put `el` at the top of the page and call destroy() on leaving.
 * It repaints itself when records or notifications change. With `billing` (the dashboard, which calls
 * paint() on every change itself) the rows are only worked out there.
 * @param {object} ctx
 * @param {{ billing?: boolean, limit?: number, whenEmpty?: 'hide'|'row', className?: string }} [o]
 */
export function needsYouSection(ctx, { billing = false, limit = 4, whenEmpty = 'hide', className } = {}) {
  const { ui } = ctx;
  const { h } = ui;
  const el = h('div', { class: ['needs-you', className], dataset: { needsYou: '0' } });
  let all = false, drawn = null, timer = null, rows = null;

  const dot = () => h('span', { class: 'notify-dot', role: 'img', 'aria-label': 'needs you' });
  const row = (it) => {
    const n = it.notification;
    if (!n) return ui.listRow({ icon: it.iconName, tone: TILE[it.tone] || 'gray', title: it.title, subtitle: it.detail || null, value: it.action, href: it.href, multiline: true,
      accessory: it.todo ? dot() : null, dataset: { attention: it.tone } });
    return ui.listRow({ icon: KIND_ICON[n.kind] || 'info', tone: TILE[it.tone] || 'blue', title: n.title, multiline: true,
      subtitle: [KIND_LABEL[n.kind] || 'New', n.body, timeAgo(n.at)].filter(Boolean).join(' · '),
      href: n.link || null, chevron: Boolean(n.link), onClick: () => markRead([n]), accessory: dot(), dataset: { attention: it.tone, notification: n.key },
      swipe: [{ label: 'Read', icon: 'check', tone: 'info', ariaLabel: `Mark read: ${n.title}`, onClick: () => markRead([n]) }] });
  };

  const paint = ({ keepRows = false } = {}) => {
    if (!rows || !keepRows) rows = rowsNow(ctx, billing);
    const now = needsYou(rows, notifications());
    // The same list again (a sync, the minute's check) leaves the rows alone, so focus and swipes stay.
    const sig = JSON.stringify([all, now.items.map((i) => [i.title, i.detail, i.tone, i.href, i.notification?.key, i.notification ? timeAgo(i.notification.at) : null])]);
    if (sig === drawn) return now;
    drawn = sig;
    el.dataset.needsYou = String(now.count);
    el.hidden = !now.items.length && whenEmpty === 'hide';
    ui.clear(el);
    if (!now.items.length) {
      if (whenEmpty === 'row') el.append(ui.listGroup({ label: 'Needs you' }, ui.listRow({ icon: 'check', tone: 'green', title: "You're up to date", subtitle: 'Nothing to follow up on.', multiline: true })));
      return now;
    }
    const more = now.items.length - limit;
    el.append(ui.listGroup({
      label: 'Needs you', className: 'prominent',
      header: h('span', { class: 'needs-you-title' }, 'Needs you', now.count ? h('span', { class: 'needs-you-count num', 'aria-label': `${now.count} to follow up` }, now.count > 99 ? '99+' : String(now.count)) : null),
      action: now.unread.length > 1 ? h('button', { type: 'button', class: 'dash-link-btn', onClick: () => markRead(now.unread) }, 'Mark read') : null,
    },
    (all || more <= 0 ? now.items : now.items.slice(0, limit)).map(row),
    more > 0 ? ui.listRow({ icon: all ? 'chevron-up' : 'chevron-down', tone: 'gray', chevron: false, dataset: { attentionMore: '1' },
      title: all ? 'Show fewer' : `Show ${more} more`, onClick: () => { all = !all; paint({ keepRows: true }); } }) : null));
    return now;
  };
  const off = onNotifications(() => { clearTimeout(timer); timer = setTimeout(() => { if (el.isConnected) paint({ keepRows: billing }); }, 40); });
  return { el, paint, destroy() { clearTimeout(timer); off(); } };
}
