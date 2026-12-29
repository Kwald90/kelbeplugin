// What needs someone: blocked tasks, overdue invoices, follow-ups that are due, time to approve,
// things about to expire, low stock... worked out from the records on this device. Read-only and
// pure (no DOM). Today and the dashboard draw it first on the page, together with the unread
// notifications (lib/needs-you-ui.js).
import { dashboardActions, dashboardRouteAllowed } from './dashboard-actions.js';
import { moduleOn, switchOn } from './modules.js';
import { docTotals, invoiceShown } from './money.js';
import { isShort } from './shelf.js';
import { toolAlerts, toolPath, toolTitle } from './toolbox.js';

/** Red first, then what is coming up, then what is only good to know. */
export const TONE_ORDER = { danger: 0, warning: 1, accent: 2, success: 3, info: 3 };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Sent invoices past their due date with money still owing. The payments are added up once for all of
 * them, so years of paid invoices cost nothing; invoiceShown() has the last word on what is left.
 */
export function overdueInvoices(store, day) {
  const late = store.list('invoices', (i) => !['void', 'draft'].includes(i.status) && i.dueDate && String(i.dueDate).slice(0, 10) < day);
  if (!late.length) return [];
  const paid = new Map();
  for (const p of store.list('payments', (x) => x.invoiceId)) paid.set(p.invoiceId, (paid.get(p.invoiceId) || 0) + (Number(p.amountCents) || 0));
  return late.filter((i) => docTotals(i).totalCents > (paid.get(i.id) || 0))
    .map((i) => ({ i, shown: invoiceShown(store, i) }))
    .filter((x) => x.shown.status === 'overdue')
    .map(({ i, shown }) => ({ ...i, balanceCents: shown.balanceCents }));
}

/**
 * Rows for one person, most pressing first: { tone, iconName, title, detail?, action, href, covers? }.
 * `covers` says which notification keys the row stands for, so nothing is listed twice.
 * @param {object} o
 * @param {object} o.store
 * @param {{ employeeId?: string|null, manager?: boolean, seesMoney?: boolean, can: (perm: string) => boolean }} o.me
 * @param {string} o.day  today, local YYYY-MM-DD
 * @param {(day: string) => number} o.daysUntil
 * @param {(day: string) => string} o.fmtDate
 * @param {(cents: number) => string} o.money
 * @param {object} [o.tmSources]  records for unbilled time and material; left out, those rows are skipped
 */
export function attentionItems({ store, me, day, daysUntil, fmtDate, money, tmSources = null }) {
  const settings = store.settings();
  const can = (p) => Boolean(me.can(p));
  const allowed = (href) => dashboardRouteAllowed(settings, can, href);
  const rows = [];
  const add = (tone, iconName, title, href, extra = {}) => rows.push({ tone, iconName, title, href, action: 'Review', ...extra });
  const covers = (prefix) => (n) => String(n.key || '').startsWith(prefix);
  const late = (d) => (d === 0 ? 'Due today' : `${plural(-d, 'day')} late`);
  const employees = new Map(store.list('employees').map((e) => [e.id, e]));

  if (allowed('#/leads')) for (const l of store.list('leads', (x) => !['won', 'lost'].includes(x.stage) && x.nextActionAt && daysUntil(x.nextActionAt) <= 0)) {
    add('danger', 'funnel', `Follow up: ${l.title || l.contactName || 'a lead'}`, `#/leads?lead=${encodeURIComponent(l.id)}`,
      { detail: [l.title ? l.contactName : null, late(daysUntil(l.nextActionAt))].filter(Boolean).join(' · '), action: 'Follow up' });
  }
  if (can('time-approve') && allowed('#/time')) {
    const waiting = store.list('timeEntries', (t) => t.clockOut && !t.approved && t.employeeId !== me.employeeId);
    if (waiting.length) add('warning', 'clock', `${plural(waiting.length, 'time entry', 'time entries')} to approve`, '#/time',
      { detail: plural(new Set(waiting.map((t) => t.employeeId)).size, 'person', 'people'), action: 'Approve', covers: covers('time:') });
  }
  if (allowed('#/employees')) for (const e of employees.values()) {
    if (e.active === false || !e.licenceExpiry) continue;
    const d = daysUntil(e.licenceExpiry);
    if (d <= 30) add(d < 0 ? 'danger' : 'warning', 'id-card', d < 0 ? `${e.name}'s licence expired ${plural(-d, 'day')} ago` : d === 0 ? `${e.name}'s licence expires today` : `${e.name}'s licence expires in ${plural(d, 'day')}`,
      `#/employees/${e.id}`, { covers: covers(`exp:lic:${e.id}:`) });
  }
  if (allowed('#/compliance')) {
    const expiring = (id, icon, label, expiry) => {
      const d = daysUntil(expiry);
      if (d > 30) return;
      add(d < 0 ? 'danger' : 'warning', icon, d < 0 ? `${label} expired` : d === 0 ? `${label} expires today` : `${label} expires in ${plural(d, 'day')}`, '#/compliance', { covers: covers(`exp:${id}:`) });
    };
    for (const c of store.list('certifications')) {
      // Someone else's ticket is for the office and the foreman to chase, not the rest of the crew.
      if (c.employeeId && c.employeeId !== me.employeeId && !me.manager && !can('employees')) continue;
      const who = c.employeeId ? employees.get(c.employeeId)?.name : null;
      expiring(`cert:${c.id}`, 'shield-check', `${who ? `${who}: ` : ''}${c.name || 'A certification'}`, c.expiry);
    }
    // A permit that ran out over a month ago on a job nobody closed is old news, as in the bell.
    for (const p of store.list('permits', (x) => x.status !== 'closed' && x.expiryDate && daysUntil(x.expiryDate) >= -30)) expiring(`permit:${p.id}`, 'file-text', `Permit ${p.number || ''}`.trim(), p.expiryDate);
    for (const ins of store.list('inspections', (x) => x.result === 'scheduled')) {
      const d = daysUntil(ins.date);
      if (d < 0 || d > 7) continue;
      const job = store.get('jobs', ins.jobId);
      add(d === 0 ? 'warning' : 'info', 'calendar', `${ins.type} inspection ${d === 0 ? 'today' : `on ${fmtDate(ins.date)}`}${job ? ` · ${job.title}` : ''}`, '#/compliance');
    }
  }
  if (allowed('#/inventory') && switchOn(settings, 'inventory') && !moduleOn(settings, 'shelf')) for (const it of store.list('items', (x) => x.reorderPoint > 0)) {
    const total = Object.values(it.stock || {}).reduce((s, q) => s + (Number(q) || 0), 0);
    if (total < it.reorderPoint) add('warning', 'box', `Low stock: ${it.name} (${total} ${it.unit})`, '#/inventory');
  }
  if (allowed('#/shelf')) {
    const n = store.count('items', (x) => !x.archived && !x.mergedInto && isShort(x));
    if (n) add('warning', 'layers', n === 1 ? 'One item on the shelf is low' : `${n} items on the shelf are low`, '#/shelf/list');
  }
  if (allowed('#/toolbox')) {
    const t = toolAlerts(store.list('tools', null, { omit: ['photos'] }), day);
    if (t.overdue.length === 1) add('danger', 'wrench', `${toolTitle(t.overdue[0])} was due back ${fmtDate(t.overdue[0].dueBack)}`, toolPath(t.overdue[0].id));
    else if (t.overdue.length) add('danger', 'wrench', `${t.overdue.length} tools are late coming back`, '#/toolbox');
    for (const x of me.manager ? t.warranty.slice(0, 3) : []) add('info', 'wrench', `${toolTitle(x)}: warranty ends ${fmtDate(x.warrantyEnd)}`, toolPath(x.id));
  }
  // Company set-up that invoices and the code book depend on.
  if (can('settings')) {
    const co = settings.company || {};
    if (!co.province) add('warning', 'settings', 'Set your province: it picks the code amendments, permit authority and sales tax', '#/settings');
    else if (!co.gstHstNo && store.count('invoices') > 0) add('info', 'settings', 'Add your GST/HST number in Settings so it prints on invoices', '#/settings');
  }
  const queued = store.count('outbox', (o) => o.status === 'queued');
  if (queued) add('info', 'send', `${plural(queued, 'follow-up message')} waiting in the outbox`, '#/sequences');
  // Material requests: what the office still has to order.
  if (me.manager) {
    const toOrder = store.count('materialRequests', (r) => r.status === 'sent');
    const waiting = store.count('materialRequests', (r) => (r.status || 'requested') === 'requested');
    if (toOrder) add('accent', 'truck', `${plural(toOrder, 'material request')} to order`, '#/materials');
    else if (waiting) add('info', 'truck', `${plural(waiting, 'material request')} going to the office at the next send`, '#/materials');
  }

  const billing = Boolean(me.seesMoney) && allowed('#/invoices');
  const actions = dashboardActions({ settings, can, seesMoney: Boolean(me.seesMoney), day, money,
    jobs: allowed('#/jobs') ? store.list('jobs') : [],
    estimates: allowed('#/estimates') ? store.list('estimates') : [],
    schedule: allowed('#/schedule') ? store.list('schedule') : [],
    tasks: allowed('#/workplan') ? store.list('workTasks', (t) => t.status === 'blocked', { omit: ['photos'] }) : [],
    overdue: billing ? overdueInvoices(store, day) : [],
    tmSources: billing && tmSources ? tmSources : {} });
  for (const a of actions) if (a.kind === 'blocked') a.covers = (n) => n.kind === 'workplan' && String(n.title || '').includes(` is blocked on ${a.title}`);
  return [...actions, ...rows.filter((r) => allowed(r.href))].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/**
 * One list: what needs doing and the unread notifications no row already covers. `count` is the red
 * number: everything except what is only good to know.
 */
export function needsYou(rows, notifications = []) {
  const left = notifications.filter((n) => !n.read && !rows.some((r) => r.covers?.(n)));
  const items = [
    ...rows.map((r) => ({ ...r, todo: r.tone !== 'info', rank: r.tone === 'info' ? 4 : TONE_ORDER[r.tone] })),
    ...left.map((n) => ({ notification: n, tone: n.tone || 'info', title: n.title, href: n.link || null, todo: true, rank: TONE_ORDER[n.tone] ?? 3 })),
  ].sort((a, b) => a.rank - b.rank);
  return { items, count: items.filter((i) => i.todo).length, unread: left };
}
