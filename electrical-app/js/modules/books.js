// Books (#/books): the month-end controls (docs/releases/r1-get-paid.md 2.6-2.8, 8.1, 8.2;
// docs/office/period-lock.md, rules-table.md, cost-codes.md).
//   #/books             the closing date: who closed what and when, QuickBooks' own dates, the
//                       pre-close checklist before "Close", late postings, refused writes, history
//   #/books/payroll     payroll runs (reopen: owners and admins), the Late hours queue, payroll
//                       locks waiting for a connection, vacation and holiday pay modes
//   #/books/rules       the rules table in force, with company overrides
//   #/books/cost-codes  the company's cost codes and each job's current phase
// Office tools that change shared state on the server need a connection and say so; the server
// refuses everything this screen hides (closing routes, write guards). No money is shown here.
import { endOfLastMonth, locksFrom, isLateHours, zoneFor, dayIn, REVERSAL_ACTION } from '../lib/closing.js';
import { RULE_DEFS, RULE_STATUS, resolveRules, ruleValueText, ruleProblem, ruleRecordProblem } from '../lib/rules.js';
import { STANDARD_COST_CODES, COST_CODE_GROUPS, activeCostCodes, costCodeLabel, costCodeProblem, missingStandardCodes } from '../lib/cost-codes.js';
import { entryMinutes, fmtH, isCorrection, entryDay } from '../lib/timesheet.js';
import { card, summary, note, factSheet, matches } from '../lib/money-ui.js';

export const PENDING_RUNS_META = 'pendingPayrollRuns';
// The same key lib/doc-view.js ruleRows() reads, so documents use the table this screen loaded.
const RULES_META = 'rules';

/** The module's stylesheet (loaded by the module, so index.html does not change). */
export function ensureStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/books.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/books.css';
  document.head.append(link);
}

const SECTIONS = [
  { id: 'closing', label: 'Closing date', href: '#/books' },
  { id: 'payroll', label: 'Payroll', href: '#/books/payroll' },
  { id: 'rules', label: 'Rules', href: '#/books/rules' },
  { id: 'cost-codes', label: 'Cost codes', href: '#/books/cost-codes' },
];

const PREFLIGHT_LABEL = {
  timeOpen: 'Time entries open or not approved', devicesBehind: 'Shared devices not seen since then', draftInvoices: 'Draft invoices dated in the period',
  draftBills: 'Bills still in draft', countsNotPosted: 'Stock counts counted but not posted', ticketsUnpriced: 'Signed or refused tickets not priced or billed',
  openDisputes: 'Open disputes on invoices',
};
const COLL_LABEL = { payments: 'Payment', bills: 'Bill', stockMoves: 'Stock move', timeEntries: 'Time entry', equipmentUse: 'Equipment use', stockCounts: 'Stock count', invoices: 'Invoice', jobs: 'Job' };

/** The company's zone and today in it. */
const zoneOf = (store) => zoneFor(store.settings()?.company?.province);
const todayOf = (store) => dayIn(new Date().toISOString(), zoneOf(store));

/** Late hours: entries on or before payroll's exported-through date that no run has taken. */
export function lateHours(store) {
  const locks = locksFrom(store.settings(), store.list('payrollRuns'));
  const zone = zoneOf(store);
  return store.list('timeEntries', (e) => (e.clockOut || isCorrection(e)) && isLateHours(e, locks, { zone }))
    .sort((a, b) => String(entryDay(a)).localeCompare(String(entryDay(b))));
}

export default {
  id: 'books',
  title: 'Books',
  icon: 'lock',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    ensureStyles();
    const section = SECTIONS.some((s) => s.id === ctx.params[0]) ? ctx.params[0] : 'closing';
    const host = ctx.ui.h('div');
    root.append(host);
    const draw = () => {
      const { ui, nav } = ctx;
      const body = ui.h('div', { class: 'books' });
      ui.clear(host).append(ui.page({ title: 'Books', subtitle: 'Month-end controls', className: 'is-reading mx-page books-page' },
        ui.h('div', { class: 'mx-tabs-row' }, ui.tabs(SECTIONS.map(({ id, label }) => ({ id, label })), section, (id) => nav(SECTIONS.find((s) => s.id === id).href))),
        body));
      if (section === 'payroll') payrollSection(body, ctx, draw);
      else if (section === 'rules') rulesSection(body, ctx, draw);
      else if (section === 'cost-codes') costCodesSection(body, ctx, draw);
      else closingSection(body, ctx, draw);
    };
    draw();
    let pending = null;
    // Redraw on data changes, but not under an open sheet (it would steal the form).
    const later = () => { clearTimeout(pending); pending = setTimeout(() => { if (!document.querySelector('.sheet, .dialog')) draw(); }, 80); };
    const watch = { closing: ['settings'], payroll: ['payrollRuns', 'timeEntries', 'settings'], rules: ['rules'], 'cost-codes': ['costCodes', 'jobs', 'settings'] }[section];
    const offs = watch.map((c) => ctx.store.on(c, later));
    return () => { offs.forEach((f) => f()); clearTimeout(pending); };
  },
};

// ---- helpers -------------------------------------------------------------------------------

function offline(ui, text) {
  return note(ui, text, { className: 'books-note' });
}

async function serverCall(ctx, fn, failText) {
  try { return await fn(ctx.app.api); } catch (e) {
    ctx.ui.toast(e.code === 'offline' ? `${failText} needs a connection. Try again when you are online.` : e.message || failText, 'error', 5000);
    throw e;
  }
}

/** A sheet listing short text items (the pre-close checklist, late postings). */
function itemsSheet(ui, title, items) {
  const s = ui.openSheet({
    title,
    body: ui.listGroup({}, items.length ? items.map((t) => ui.listRow({ title: t, chevron: false, multiline: true })) : ui.listRow({ title: 'Nothing', chevron: false })),
    actions: [ui.h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: () => s.close() })],
  });
}

const actorName = (a) => String(a || '').replace(/^[a-z_]+:[^ ]* ?/, '') || '—';

// ---- closing date ------------------------------------------------------------------------------

function closingSection(body, ctx, redraw) {
  const { ui, auth, store } = ctx;
  const { h } = ui;
  const closing = store.settings().closing || {};
  const admin = auth.isAdmin?.() ?? ['owner', 'admin'].includes(auth.role());
  body.append(
    summary(ui, [
      { label: 'Books closed through', value: closing.booksThrough || 'Not closed', hint: closing.lockedBy ? `by ${closing.lockedBy}` : 'Records on or before it are read-only' },
      { label: 'Payroll exported through', value: closing.payrollThrough || 'Nothing yet', hint: 'Hours lock by run, not by date' },
    ], { label: 'Closing dates', className: 'books-stats' }),
    h('p', { class: 'ios-group-footer mx-hint books-small' }, 'A closed record is changed by reversal, never edited: an invoice by a credit note, a payment by a reversal, a bill by a supplier credit, a stock move by an opposite move, hours by a correction. Records that arrive late (a phone syncing on the 2nd) are kept and posted on the first open day.'),
    );
  if (!auth.synced) {
    body.append(offline(ui, 'Closing the books happens on your company’s server. In the demo nothing is locked. Sign in to your company to close a month.'));
    return;
  }
  const status = h('div', null, ui.listGroup({}, ui.listRow({ title: 'Loading…', chevron: false })));
  body.append(status);
  ctx.app.api.get('/api/v1/closing').then((s) => drawStatus(s)).catch((e) => {
    ui.clear(status).append(offline(ui, e.code === 'offline' ? 'You are offline. The closing date shown above is from the last sync; closing or reopening needs a connection.' : e.message));
  });

  function drawStatus(s) {
    const qb = s.quickbooks || {};
    const parts = [];
    if (qb.connected) {
      parts.push(ui.listGroup({ header: 'QuickBooks', className: 'books-qbo' },
        ui.listRow({ title: 'Books closed through', value: qb.bookCloseDate || 'not set', chevron: false }),
        ui.listRow({ title: 'GST filed through', value: qb.taxFiledThrough || 'not set', chevron: false }),
        ui.listRow({ title: 'Time locked through', value: qb.timeLockedThrough || 'not set', chevron: false })));
      if (s.booksBehindQuickBooks) parts.push(note(ui, `Fishtape's closing date is earlier than QuickBooks' (${qb.bookCloseDate}). Close Fishtape through the same day so both agree.`, { tone: 'warning' }));
    }
    if (admin) parts.push(...closeForm(s));
    else parts.push(note(ui, 'Only an owner or admin closes the books (with two-step sign-in).', { tone: 'neutral', icon: 'lock' }));
    const late = s.latePostings?.items || [];
    parts.push(ui.listGroup({ header: `Late postings · ${s.latePostings?.count || 0}`, footer: late.length ? null : 'Nothing arrived late for a closed period.' },
      late.slice(0, 50).map((x) => {
        const rec = store.get(x.collection, x.id);
        return ui.listRow({ title: `${COLL_LABEL[x.collection] || x.collection} ${rec?.number || rec?.title || rec?.description || x.id.slice(0, 8)}`, value: `posted ${x.postedOn}`, chevron: false });
      })));
    parts.push(rejections(s));
    parts.push(ui.listGroup({ header: 'History', footer: (s.history || []).length ? null : 'The books have never been closed.' },
      (s.history || []).map((r) => ui.listRow({
        icon: r.kind === 'books' ? 'lock' : 'clock', tone: r.kind === 'books' ? 'blue' : 'amber',
        title: `${r.kind === 'books' ? 'Books' : 'Payroll'} ${r.through ? `through ${r.through}` : 'cleared'}`,
        subtitle: [ui.fmtDateTime(r.at), actorName(r.actor), r.previous ? `was ${r.previous}` : null, r.reason].filter(Boolean).join(' · '), multiline: Boolean(r.reason), chevron: false,
      }))));
    ui.clear(status).append(...parts);
  }

  function closeForm(s) {
    const today = s.today || todayOf(store);
    const input = h('input', { class: 'mx-inline', type: 'date', name: 'through', value: endOfLastMonth(today), max: today, 'aria-label': 'Close through' });
    const reason = h('textarea', { class: 'input', name: 'reason', rows: 2, placeholder: 'Why (needed to move the date back, or to close with items still open)' });
    const checklist = h('div');
    const check = async () => {
      ui.clear(checklist).append(ui.listGroup({}, ui.listRow({ title: 'Checking…', chevron: false })));
      try {
        const pf = await serverCall(ctx, (api) => api.get(`/api/v1/closing/preflight?through=${encodeURIComponent(input.value)}`), 'The pre-close checklist');
        const open = Object.entries(pf.counts).filter(([, n]) => n > 0);
        ui.clear(checklist).append(open.length
          ? h('div', { class: 'books-preflight' }, ui.listGroup({ header: `Still open · ${pf.open}`, footer: 'Clear them, or say why you are closing anyway.' },
            open.map(([k, n]) => ui.listRow({ icon: 'alert', tone: 'orange', title: PREFLIGHT_LABEL[k] || k, value: String(n),
              onClick: () => itemsSheet(ui, PREFLIGHT_LABEL[k] || k, (pf.lists[k] || []).map((x) => `${x.label}${x.state ? ` (${x.state})` : ''}`)) }))))
          : note(ui, 'Nothing is open for this period.', { tone: 'success', icon: 'check', className: 'books-ok' }));
      } catch { ui.clear(checklist); }
    };
    const close = async (through) => {
      const back = s.books.through && (!through || through < s.books.through);
      if (back && !(await ui.confirmDialog(`Moving the closing date back to ${through || 'nothing'} reopens closed records. Payroll and returns you already filed may no longer match.`, { title: 'Reopen a closed period?', okLabel: 'Reopen' }))) return;
      try {
        await serverCall(ctx, (api) => api.put('/api/v1/closing/books', { through: through || null, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) }), 'Closing the books');
        ui.toast(through ? `Books closed through ${through}` : 'Closing date cleared', 'success');
        await ctx.app.sync?.syncNow?.().catch(() => {});
        redraw();
      } catch (e) {
        if (e.code === 'preflight_open') ui.toast('Some things are still open. Check them, or say why you are closing anyway.', 'error', 5000);
      }
    };
    return [
      ui.listGroup({ header: 'Close the books', className: 'books-close', footer: 'Defaults to the end of last month. Check what is open first.' },
        ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Close through', accessory: input }),
        ui.listRow({ icon: 'list', tone: 'orange', title: 'Check what is open', onClick: check }),
        s.books.through ? ui.listRow({ icon: 'unlock', tone: 'gray', title: 'Clear the closing date', onClick: () => close(null) }) : null),
      checklist,
      card(ui, { header: 'Reason' }, reason),
      ui.actionBar({ label: 'Close the books', icon: 'lock', onClick: () => close(input.value), dataset: { primary: 'close-books' } }),
    ];
  }

  function rejections(s) {
    const box = h('div');
    const head = `Refused writes · ${s.rejections?.thisWeek || 0} this week`;
    if (!['owner', 'admin', 'office'].includes(auth.role())) { box.append(ui.listGroup({ header: head })); return box; }
    box.append(ui.listGroup({ header: head }, ui.listRow({ title: 'Loading…', chevron: false })));
    ctx.app.api.get('/api/v1/closing/rejections').then((r) => {
      const open = r.data.filter((x) => !x.resolvedAt);
      const resolve = async (x) => { await serverCall(ctx, (api) => api.post(`/api/v1/closing/rejections/${x.id}/resolve`, {}), 'Marking it resolved').catch(() => {}); redraw(); };
      ui.clear(box).append(ui.listGroup({ header: head, footer: open.length ? 'Tap one to mark it resolved.' : 'Nothing was refused.' },
        open.map((x) => ui.listRow({
          icon: 'alert', tone: 'red', multiline: true,
          title: `${COLL_LABEL[x.collection] || x.collection} ${store.get(x.collection, x.recordId)?.number || x.recordId.slice(0, 12)}`,
          subtitle: [ui.fmtDateTime(x.at), String(x.actor || '').replace(/^[a-z_]+:/, '').slice(0, 40), x.message || x.code, REVERSAL_ACTION[x.collection] && x.code === 'period_locked' ? `${REVERSAL_ACTION[x.collection]} instead` : null].filter(Boolean).join(' · '),
          onClick: () => factSheet(ui, { title: 'Refused write', rows: [['When', ui.fmtDateTime(x.at)], ['Who', String(x.actor || '').replace(/^[a-z_]+:/, '').slice(0, 40)], ['Why', x.message || x.code]],
            actions: (closeIt) => [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: closeIt }), ui.button('Mark resolved', { variant: 'primary', onClick: () => { closeIt(); resolve(x); } })] }),
        }))));
    }).catch(() => ui.clear(box));
    return box;
  }
}

// ---- payroll -----------------------------------------------------------------------------------

function payrollSection(body, ctx, redraw) {
  const { ui, auth, store } = ctx;
  const { h } = ui;
  const runs = store.list('payrollRuns').sort((a, b) => String(b.to).localeCompare(String(a.to)));
  const late = lateHours(store);
  const people = new Map(store.list('employees').map((e) => [e.id, e]));
  const admin = ['owner', 'admin'].includes(auth.role());
  const pendingRuns = store.meta(PENDING_RUNS_META) || [];

  if (pendingRuns.length) {
    body.append(note(ui, `${pendingRuns.length} payroll export${pendingRuns.length === 1 ? ' is' : 's are'} waiting to lock ${pendingRuns.length === 1 ? 'its' : 'their'} timesheets (made offline).`, { tone: 'warning', className: 'books-pending' }),
      ui.actionBar({ label: 'Lock them now', icon: 'lock', onClick: () => retryPendingRuns(ctx).then(redraw), dataset: { primary: 'lock-runs' } }));
  }

  body.append(ui.listGroup({ header: 'Payroll runs', className: 'mx-list', footer: runs.length ? null : 'Export payroll from Time clock → Timesheets; the export locks those timesheets.' },
    runs.length ? null : ui.listRow({ title: 'No payroll runs yet', chevron: false }),
    runs.map((r) => {
      const n = (r.entryIds || []).length + (r.lateEntryIds || []).length;
      const canReopen = admin && r.status === 'exported' && auth.synced;
      return ui.listRow({
        icon: r.status === 'reopened' ? 'unlock' : 'lock', tone: r.status === 'reopened' ? 'orange' : 'green',
        title: `${r.from} to ${r.to}`, subtitle: [r.format, `${n} entr${n === 1 ? 'y' : 'ies'}`, `${ui.fmtDateTime(r.exportedAt)}${r.exportedBy?.name ? ` by ${r.exportedBy.name}` : ''}`].filter(Boolean).join(' · '),
        value: fmtH(r.totals?.minutes || 0), badge: r.status === 'reopened' ? ui.badge('reopened', 'warning') : null,
        onClick: () => factSheet(ui, {
          title: `Payroll ${r.from} to ${r.to}`,
          rows: [['Status', r.status === 'reopened' ? 'Reopened' : 'Locked'], ['Format', r.format || '—'], ['Entries', String(n)], ['Hours', fmtH(r.totals?.minutes || 0)], ['Exported', ui.fmtDateTime(r.exportedAt)], ['By', r.exportedBy?.name || '—'], r.reopenReason ? ['Why reopened', r.reopenReason, { multiline: true }] : null],
          actions: (close) => [h('span', { class: 'grow' }), ui.button('Close', { variant: 'ghost', onClick: close }), canReopen ? ui.button('Reopen', { variant: 'danger solid', icon: 'unlock', onClick: () => { close(); reopen(r); } }) : null].filter(Boolean),
        }),
      });
    })));

  body.append(ui.listGroup({ header: `Late hours · ${late.length}`, className: 'mx-list', footer: 'Hours worked on or before the last payroll export that were not in it (synced late, approved late, or left out). They stay editable and go in the next payroll export as prior-period rows.' },
    late.length ? late.map((e) => ui.listRow({
      title: people.get(e.employeeId)?.name || 'Someone', subtitle: [entryDay(e), store.get('jobs', e.jobId)?.number].filter(Boolean).join(' · '),
      value: fmtH(entryMinutes(e)), badge: isCorrection(e) ? ui.badge('correction', 'info') : e.approved ? null : ui.badge('not approved', 'warning'), chevron: false,
    })) : ui.listRow({ title: 'No late hours', chevron: false })));

  // Vacation and holiday pay: each cheque (no accrual) or accrued (the month-end export accrues them).
  if (auth.can('invoices') || auth.can('settings')) {
    const pay = store.settings().payroll || {};
    const sel = (name, value, label) => h('select', { class: 'mx-inline', name, 'aria-label': label, onChange: (e) => {
      store.saveSettings({ payroll: { ...(store.settings().payroll || {}), [name]: e.target.value } }); ui.toast(`${label}: saved`, 'success');
    } }, [['each-cheque', 'Each cheque'], ['accrue', 'Accrued']].map(([v, l]) => h('option', { value: v, selected: (value || 'each-cheque') === v }, l)));
    body.append(ui.listGroup({ header: 'Vacation and holiday pay', footer: 'Paid on each cheque, or accrued and paid later (month-end then accrues them).' },
      ui.listRow({ title: 'Vacation pay', accessory: sel('vacationPayMode', pay.vacationPayMode, 'Vacation pay') }),
      ui.listRow({ title: 'General holiday pay', accessory: sel('holidayPayMode', pay.holidayPayMode, 'General holiday pay') })));
  }

  async function reopen(run) {
    const reason = await ui.promptDialog(`Reopen payroll ${run.from} to ${run.to}? Its hours become editable again; correct the payroll provider by hand. Why?`, { title: 'Reopen a payroll run', okLabel: 'Reopen' });
    if (reason == null) return;
    if (reason.trim().length < 10) { ui.toast('Say why (at least 10 characters).', 'error'); return; }
    try {
      await serverCall(ctx, (api) => api.post(`/api/v1/closing/payroll-runs/${encodeURIComponent(run.id)}/reopen`, { reason: reason.trim() }), 'Reopening payroll');
      await ctx.app.sync?.syncNow?.().catch(() => {});
      ui.toast('Payroll run reopened', 'success');
      redraw();
    } catch { /* toast shown */ }
  }
}

/**
 * Payroll locks made offline: time.js keeps the request in store meta and Books sends it when back
 * online. Returns how many went through.
 */
export async function retryPendingRuns(ctx) {
  const { store, ui } = ctx;
  const left = [];
  let done = 0;
  for (const req of store.meta(PENDING_RUNS_META) || []) {
    try {
      try {
        await ctx.app.api.post('/api/v1/closing/payroll-runs', { ...req, leftOutAck: false });
      } catch (e) {
        // Entries that reached the server after the export are left out only when the office says so (8.2).
        if (e.code !== 'unexported_entries') throw e;
        const n = e.details?.entries?.length || 0;
        const ok = await ui.confirmDialog(`${n} more entr${n === 1 ? 'y' : 'ies'} from ${req.from} to ${req.to} ${n === 1 ? 'is' : 'are'} not in this payroll export (they arrived after it). They will wait in Late hours for the next run.`, { title: 'Lock anyway?', okLabel: 'Lock', danger: false });
        if (!ok) { left.push(req); continue; }
        await ctx.app.api.post('/api/v1/closing/payroll-runs', { ...req, leftOutAck: true });
      }
      done++;
    } catch (e) {
      if (e.code === 'already_exported') { done++; continue; }
      left.push(req);
      if (e.code !== 'offline') ui.toast(e.message || 'A payroll lock was refused.', 'error', 5000);
    }
  }
  store.setMeta(PENDING_RUNS_META, left.length ? left : undefined);
  if (done) { await ctx.app.sync?.syncNow?.().catch(() => {}); ui.toast(`${done} payroll export${done === 1 ? '' : 's'} locked`, 'success'); }
  return done;
}

// ---- rules -------------------------------------------------------------------------------------

function rulesSection(body, ctx, redraw) {
  const { ui, auth, store } = ctx;
  const { h } = ui;
  const province = store.settings().company?.province || 'ON';
  const canEdit = auth.can('invoices');
  const box = h('div');
  let q = '';
  body.append(h('p', { class: 'ios-group-footer mx-hint books-small' }, 'Legal and statutory values Fishtape uses: prompt-payment days, holdback, tax timing, payroll maximums. A value marked "verify" never drives a deadline. A company value overrides Fishtape\'s and must name its source.'), h('div', { class: 'books-gap' }), box);
  if (!auth.synced) { box.append(offline(ui, 'The rules table loads when you\'re signed in.')); return; }
  const cached = store.meta(RULES_META);
  if (cached) drawRules(cached, true);
  else box.append(ui.listGroup({}, ui.listRow({ title: 'Loading…', chevron: false })));
  ctx.app.api.get(`/api/v1/rules/effective?province=${encodeURIComponent(province)}`)
    .then((r) => { store.setMeta(RULES_META, { ...r, fetchedAt: new Date().toISOString() }); drawRules(r, false); })
    .catch((e) => { if (!cached) ui.clear(box).append(offline(ui, e.code === 'offline' ? 'You are offline and the rules table has not loaded on this device yet.' : e.message)); });

  function drawRules(data, stale) {
    const company = store.list('rules');
    // Company records on this device win over the server's last answer for display (edits made offline).
    const resolved = resolveRules(data.rules.filter((r) => r.origin === 'platform'), company, { province, on: todayOf(store) });
    const rows = Object.entries(RULE_DEFS).filter(([, d]) => d.scope === 'all' || d.province === province).map(([key, def]) => ({ key, def, r: resolved.get(key) || null }));
    const listHost = h('div');
    const drawList = () => {
      const needle = q.trim().toLowerCase();
      const shown = rows.filter((x) => matches(needle, x.def.label, x.r?.source, x.key));
      ui.clear(listHost).append(ui.listGroup({ header: `${shown.length} rule${shown.length === 1 ? '' : 's'}`, className: 'mx-list', footer: stale ? `Shown from this device (loaded ${ui.fmtDateTime(data.fetchedAt)}).` : null },
        shown.map((x) => {
          const st = x.r?.status || 'verify';
          return ui.listRow({
            title: x.def.label, multiline: true,
            subtitle: [x.def.kind === 'deadline' ? 'Drives an alarm or a countdown' : x.def.kind === 'rate' ? 'Used in a calculation' : 'A choice', x.r?.origin === 'company' ? `Your company: ${x.r?.source || ''}` : x.r?.source].filter(Boolean).join(' · '),
            value: ruleValueText(x.def, x.r?.value ?? null),
            badge: h('span', { class: 'mx-badges' }, ui.badge(st, st === 'verified' ? 'success' : st === 'sourced' ? 'info' : 'warning'),
              x.r?.staleOverride ? ui.badge('older than Fishtape\'s', 'warning') : null,
              x.r?.missingYear ? ui.badge(`${x.r.missingYear} not loaded`, 'danger') : null),
            onClick: canEdit ? () => editRule(x.key, x.def, x.r) : null, dataset: { rule: x.key },
          });
        })));
    };
    ui.clear(box).append(ui.searchField({ placeholder: 'Search rules', onInput: (v) => { q = v; drawList(); } }), h('div', { class: 'books-gap' }), listHost);
    drawList();
  }

  function editRule(key, def, cur) {
    const own = cur?.origin === 'company' ? store.get('rules', cur.id) : null;
    const v = own?.value ?? cur?.value ?? null;
    const valueField = def.unit === 'bool'
      ? { label: 'Value', name: 'value', type: 'select', value: v == null ? '' : String(v), options: [{ value: '', label: 'Not set' }, { value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] }
      : def.unit === 'list' ? { label: 'Value (one per line)', name: 'value', type: 'textarea', value: Array.isArray(v) ? v.join('\n') : '', span: true }
        : { label: `Value (${def.unit})`, name: 'value', type: ['days', 'years', 'cents', 'pct', 'factor'].includes(def.unit) ? 'number' : def.unit === 'date' ? 'date' : 'text', step: 'any', value: v ?? '' };
    ui.formSheet({
      title: def.label,
      submitLabel: own ? 'Save' : 'Override',
      fields: [
        valueField,
        { label: 'In force from', name: 'effectiveFrom', type: 'date', value: own?.effectiveFrom || cur?.effectiveFrom || '' },
        { label: 'Status', name: 'status', type: 'select', value: own?.status || 'sourced', options: RULE_STATUS.map((s) => ({ value: s, label: s })) },
        { label: 'Source (who or what says so)', name: 'source', value: own?.source || '', required: true, span: true },
        { label: 'Link (https)', name: 'sourceUrl', value: own?.sourceUrl || '', span: true },
        { label: 'Confirmed by (name)', name: 'confirmedName', value: own?.confirmedBy?.name || '' },
        { label: 'Their role', name: 'confirmedRole', value: own?.confirmedBy?.role || '', hint: 'lawyer, accountant, owner…' },
        { label: 'Note', name: 'note', value: own?.note || '', span: true },
      ],
      danger: own ? { label: 'Remove our value', onClick: () => store.remove('rules', own.id) } : null,
      onSubmit(f) {
        let value = f.value;
        if (value === '' || value == null) value = null;
        else if (def.unit === 'bool') value = value === 'true';
        else if (def.unit === 'list') value = String(value).split('\n').map((x) => x.trim()).filter(Boolean);
        else if (['days', 'years', 'cents'].includes(def.unit)) value = Math.round(Number(value));
        else if (['pct', 'factor'].includes(def.unit)) value = Number(value);
        const rec = {
          key, province: def.scope === 'province' ? def.province : null, value, effectiveFrom: f.effectiveFrom || null, status: f.status, source: f.source.trim(),
          sourceUrl: f.sourceUrl.trim() || null, note: f.note.trim() || null,
          confirmedBy: f.confirmedName.trim() ? { name: f.confirmedName.trim(), role: f.confirmedRole.trim() || null } : null,
          confirmedAt: f.status === 'verified' ? (own?.confirmedAt || new Date().toISOString()) : null,
        };
        const bad = ruleProblem(def, value) || ruleRecordProblem(rec);
        if (bad) { ui.toast(bad, 'error', 4500); return false; }
        if (own) store.update('rules', own.id, rec); else store.add('rules', rec);
        ui.toast('Saved. It applies to your company from now on.', 'success');
        redraw();
      },
    });
  }
}

// ---- cost codes ----------------------------------------------------------------------------------

function costCodesSection(body, ctx, redraw) {
  const { ui, auth, store } = ctx;
  const { h } = ui;
  const all = store.list('costCodes').sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
  const active = activeCostCodes(all);
  const canEdit = auth.can('estimates');
  const missing = missingStandardCodes(all);
  const requireOnTime = Boolean(store.settings().costCodes?.requireOnTime);

  h(body, null,
    h('p', { class: 'ios-group-footer mx-hint books-small' }, 'One short list of job phases, shared by estimates, invoices, time, bills, purchase orders, stock moves, material requests, field tickets and change orders. Reports group anything without a code as "Uncoded".'),
    h('div', { class: 'books-gap' }),
    all.length ? ui.listGroup({ header: `${all.length} cost code${all.length === 1 ? '' : 's'}`, className: 'mx-list' }, all.map((c) => ui.listRow({
      leading: h('span', { class: 'books-code num' }, c.code),
      title: c.name, subtitle: [COST_CODE_GROUPS.find((g) => g.id === c.group)?.label, c.note].filter((x) => x && x !== c.name).join(' · ') || null,
      badge: h('span', { class: 'mx-badges' }, c.billable === false ? ui.badge('not billable', 'warning') : null, c.active === false ? ui.badge('inactive', 'neutral') : null),
      onClick: canEdit ? () => edit(c) : null, dataset: { costCode: c.id },
    }))) : ui.empty({ icon: 'list', title: 'No cost codes yet', text: `Start with the standard nine (${STANDARD_COST_CODES.map((c) => c.code).join(', ')}) or add your own.`, compact: true }),
    canEdit ? ui.listGroup({ header: 'Options' },
      missing.length ? ui.listRow({ icon: 'list', tone: 'green', title: `Add the standard codes (${missing.length})`, onClick: () => { for (const c of missing) store.add('costCodes', c); ui.toast('Standard codes added', 'success'); } }) : null,
      ui.listRow({ icon: 'clock', tone: 'amber', title: 'Ask for a code at clock-in', subtitle: 'When the job has no phase set',
        accessory: h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: requireOnTime, 'aria-label': 'Ask for a code at clock-in when the job has no phase set',
          onChange: (e) => { store.saveSettings({ costCodes: { ...(store.settings().costCodes || {}), requireOnTime: e.target.checked } }); } }) })) : null);

  // Each job's current phase: clock-ins and new tickets take it without asking.
  const jobs = store.list('jobs', (j) => ['scheduled', 'in-progress', 'on-hold'].includes(j.status)).sort((a, b) => String(a.number).localeCompare(String(b.number)));
  if (active.length && jobs.length && auth.can('jobs') && auth.isManager()) {
    body.append(ui.listGroup({ header: 'Current phase per job', footer: 'The crew clock in to the job; the phase set here becomes the cost code of their time without asking.' },
      jobs.map((j) => ui.listRow({ title: j.title || j.number, subtitle: j.number,
        accessory: h('select', { class: 'mx-inline', 'aria-label': `Phase for ${j.number}`, onChange: (e) => store.update('jobs', j.id, { currentCostCodeId: e.target.value || null }, { summary: 'job phase' }) },
          h('option', { value: '' }, 'No phase'), active.map((c) => h('option', { value: c.id, selected: c.id === j.currentCostCodeId }, costCodeLabel(c)))) }))));
  }
  if (canEdit) body.append(ui.actionBar({ label: 'Add a code', icon: 'plus', onClick: () => edit(null), dataset: { primary: 'add-code' } }));

  function edit(cc) {
    ui.formSheet({
      title: cc ? `Cost code ${cc.code}` : 'New cost code',
      submitLabel: cc ? 'Save' : 'Add code',
      fields: [
        { label: 'Code', name: 'code', value: cc?.code || '', required: true, hint: 'Up to 20 characters, e.g. 150' },
        { label: 'Name', name: 'name', value: cc?.name || '', required: true },
        { label: 'Group', name: 'group', type: 'select', value: cc?.group || 'other', options: COST_CODE_GROUPS.map((g) => ({ value: g.id, label: g.label })) },
        { label: 'Order', name: 'order', type: 'number', value: cc?.order ?? (all.length + 1) },
        { label: 'Billable to the customer', name: 'billable', type: 'checkbox', value: cc ? cc.billable !== false : true },
        { label: 'Material on it is own use (warranty, callbacks)', name: 'ownUse', type: 'checkbox', value: Boolean(cc?.ownUse) },
        { label: 'Active', name: 'active', type: 'checkbox', value: cc ? cc.active !== false : true },
        { label: 'Note', name: 'note', value: cc?.note || '', span: true },
      ],
      onSubmit(f) {
        const rec = { code: f.code.trim(), name: f.name.trim(), group: f.group, order: f.order ?? 0, billable: f.billable, ownUse: f.ownUse ? (cc?.ownUse || 'warranty') : null, active: f.active, note: f.note.trim() || null };
        const bad = costCodeProblem({ ...rec, id: cc?.id }, all);
        if (bad) { ui.toast(bad, 'error'); return false; }
        if (cc) store.update('costCodes', cc.id, rec); else store.add('costCodes', rec);
        redraw();
      },
    });
  }
}
