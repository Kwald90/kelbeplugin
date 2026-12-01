// Accounting (#/ledger): Fishtape's general ledger (docs/releases/accounting-gl.md, docs/modules/ledger.md).
//   #/ledger            Overview: turn the ledger on; once on, the headline numbers and posting problems
//   #/ledger/reports    trial balance, profit and loss, balance sheet, account detail (CSV and print)
//   #/ledger/journal    every entry, newest first; manual journal entries and reversals
//   #/ledger/accounts   the chart of accounts; add, edit, import QuickBooks' Account List
//   #/ledger/setup      start date, opening balances from a QuickBooks trial balance, re-post everything
// The ledger lives on the server (/api/v1/ledger). Nothing here is computed from the store or works
// offline, and the demo shows an empty state without calling the API. Amounts are integer cents;
// signed cents are debit-positive. Anything that posts (turning it on, manual entries, reversals,
// opening balances) needs two-step sign-in: the server answers 403 mfa_required without it.
import { TYPE_LABEL, ACCOUNT_TYPES, manualEntryProblems, typeFromQuickBooks, parseCents, sortAccounts, openingFromTrialBalance } from '../lib/ledger.js';
import { rowsFromBuffer, toCSV } from '../lib/csv.js';
import { loadCss } from '../lib/planning-ui.js';
import { summary, note, card, plural } from '../lib/money-ui.js';

const API = '/api/v1/ledger';
export const MFA_TEXT = 'Turn on and verify two-step sign-in first (Account)';
const FILE_TYPES = '.csv,.tsv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_FILE = 10 * 1024 * 1024;

export default {
  id: 'ledger',
  title: 'Accounting',
  icon: 'book',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    loadCss('css/ledger.css');
    const { ui, auth } = ctx;
    const { h } = ui;
    const tab = TABS.some((t) => t.id === ctx.params[0]) ? ctx.params[0] : 'overview';
    const host = h('div', { class: 'ledger' });
    root.append(host);
    const shell = (...body) => ui.page({ title: 'Accounting', subtitle: 'The general ledger', className: 'is-reading mx-page lg-page' }, ...body);
    if (auth.seesMoney && !auth.seesMoney()) {
      host.append(shell(ui.empty({ icon: 'lock', title: 'Accounting is for the office', text: 'The books are shown to people who see money.' })));
      return;
    }
    if (!online(ctx)) {
      host.append(shell(ui.empty({ icon: 'book', title: 'Accounting needs your company signed in', text: 'The ledger lives on your company’s server. In the demo there are no books to show.' })));
      return;
    }
    let alive = true;
    const draw = () => {
      const body = h('div', { class: 'lg-body' }, loadingRow(ui));
      ui.clear(host).append(shell(
        h('div', { class: 'lg-seg' }, ui.segmented(TABS.map(({ id, label }) => ({ id, label })), tab, (id) => ctx.nav(TABS.find((t) => t.id === id).href), { label: 'Accounting section' })),
        body));
      const env = { status: null, redraw: draw, live: () => alive && body.isConnected };
      get(ctx, '/status').then((status) => {
        if (!env.live()) return;
        env.status = status || {};
        ui.clear(body);
        DRAW[tab](body, ctx, env);
      }).catch((e) => { if (env.live()) ui.clear(body).append(loadFailed(ui, e, draw)); });
    };
    draw();
    return () => { alive = false; };
  },
};

const TABS = [
  { id: 'overview', label: 'Overview', href: '#/ledger' },
  { id: 'reports', label: 'Reports', href: '#/ledger/reports' },
  { id: 'journal', label: 'Journal', href: '#/ledger/journal' },
  { id: 'accounts', label: 'Accounts', href: '#/ledger/accounts' },
  { id: 'setup', label: 'Setup', href: '#/ledger/setup' },
];
const DRAW = { overview: overviewTab, reports: reportsTab, journal: journalTab, accounts: accountsTab, setup: setupTab };

// ---- pure helpers (tests/ledger-ui.test.mjs) ----------------------------------------------------

/** Signed in to a company (not the demo): the only time the ledger exists. */
export const online = (ctx) => Boolean(ctx?.auth?.synced && ctx?.store?.synced);

/** 'YYYY-MM-DD' arithmetic in UTC, so time zones never move a day. */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const firstOfMonth = (day) => `${String(day).slice(0, 7)}-01`;
/** The first day of the fiscal year `day` falls in; fiscalYearStart is 'MM-DD' (default January 1). */
export function fiscalYearStart(day, mmdd) {
  const md = /^\d{2}-\d{2}$/.test(String(mmdd || '')) ? mmdd : '01-01';
  const y = Number(String(day).slice(0, 4));
  const start = `${y}-${md}`;
  return start <= day ? start : `${y - 1}-${md}`;
}

/** An account as people read it: '1200 Accounts receivable'. Reports may send the object or a name. */
export function accountLabel(a) {
  if (a == null) return '';
  if (typeof a !== 'object') return String(a);
  return [a.number, a.name].filter(Boolean).join(' ');
}
const accountIdOf = (a) => (a && typeof a === 'object' ? a.id || null : null);

export const SOURCE_LABEL = { invoice: 'Invoice', payment: 'Payment', bill: 'Bill', billpay: 'Bill paid', manual: 'Manual', opening: 'Opening', reversal: 'Reversal', yearend: 'Year end', other: 'Other' };
const SOURCE_TONE = { invoice: 'info', payment: 'success', bill: 'warning', billpay: 'success', manual: 'accent', opening: 'neutral', reversal: 'danger', yearend: 'neutral', other: 'neutral' };
/** What posted an entry: an entry that reverses another is a Reversal, whatever its source. */
export function sourceKind(entry) {
  if (entry?.reverses) return 'reversal';
  const k = String(entry?.source || '').split(':')[0];
  return Object.hasOwn(SOURCE_LABEL, k) ? k : 'other';
}
/** The record behind a source ('invoice:<id>' → its screen), or null. */
export function sourceHref(source) {
  const [k, id] = String(source || '').split(':');
  if (!id) return null;
  if (k === 'invoice') return `#/invoices/${id}`;
  if (k === 'bill' || k === 'billpay') return `#/purchasing/bills/${id}`;
  return null;
}
/** 'Invoice 1042' for a source, using the synced record's number when this device has it. */
export function sourceName(store, source) {
  const [k, id] = String(source || '').split(':');
  const label = SOURCE_LABEL[Object.hasOwn(SOURCE_LABEL, k) ? k : 'other'];
  const coll = { invoice: 'invoices', payment: 'payments', bill: 'bills', billpay: 'bills' }[k];
  let rec = null;
  try { rec = coll && id ? store?.get?.(coll, id) : null; } catch { /* not in this store */ }
  const ref = rec?.number || rec?.reference || (id ? id.slice(0, 8) : '');
  return [label, ref].filter(Boolean).join(' ');
}
/** Manual and opening entries can be reversed here, once; automatic ones reverse when their record changes. */
export const canReverse = (e) => ['manual', 'opening'].includes(sourceKind(e)) && !e.reversedBy;
/** An entry's size: the sum of its debits. */
export const entryTotalCents = (e) => (e?.lines || []).reduce((s, l) => s + (Math.round(Number(l.debitCents)) || 0), 0);
/** Debit and credit totals of a draft entry's lines. */
export function draftTotals(lines) {
  const d = lines.reduce((s, l) => s + (Number(l.debitCents) || 0), 0);
  const c = lines.reduce((s, l) => s + (Number(l.creditCents) || 0), 0);
  return { debitCents: d, creditCents: c, differenceCents: d - c };
}
/** "12 posted, 3 reversed, 140 unchanged" from POST /sync. */
export function syncText(r) {
  const n = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const parts = [`${n(r?.posted)} posted`, `${n(r?.reversed)} reversed`, `${n(r?.unchanged)} unchanged`];
  if (n(r?.problems)) parts.push(plural(n(r.problems), 'problem'));
  return parts.join(', ');
}
/** The toast for a failed call. */
export function errorText(e, what = 'That') {
  if (e?.code === 'mfa_required') return MFA_TEXT;
  if (e?.code === 'offline' || e?.status === 0) return `${what} needs a connection. Try again when you are online.`;
  return e?.message || `${what} did not work.`;
}

const cellText = (v) => String(v ?? '').trim();
const normHead = (v) => cellText(v).toLowerCase().replace(/\s+/g, ' ');
/** The first row (of the first 30) whose normalised cells pass `test`: exports put titles above the header. */
function headerIndex(rows, test) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) if (test((rows[i] || []).map(normHead))) return i;
  return -1;
}

const NAME_HEADS = ['account', 'name', 'account name', 'full name'];
/**
 * QuickBooks' Account List export (Reports → Account List → Export to Excel, or the chart's own
 * export) → POST /accounts/import rows: [{ name, number, type, description }], with `type` in
 * QuickBooks' words (the server maps it). A number in front of the name ('1000 Chequing', what
 * QuickBooks shows when account numbers are on) becomes the number when there is no number column.
 * unknownTypes: type texts we could not place (the server skips or asks about those).
 */
export function accountListFromRows(rows) {
  const at = headerIndex(rows, (c) => c.some((x) => x === 'type' || x === 'account type') && c.some((x) => NAME_HEADS.includes(x)));
  if (at < 0) throw new Error('No "Account" and "Type" columns found. In QuickBooks, run Reports → Account List and export it to Excel.');
  const head = rows[at].map(normHead);
  const col = (...names) => head.findIndex((x) => names.includes(x));
  const iName = col(...NAME_HEADS), iType = col('type', 'account type'), iDetail = col('detail type'), iDesc = col('description');
  const iNum = col('account #', 'account number', 'number', 'acct #', 'acct. #', 'no.', 'num');
  const out = [], unknown = new Set();
  for (const r of rows.slice(at + 1)) {
    let name = cellText(r[iName]);
    let type = cellText(r[iType]);
    if (!name || !type || /^total\b/i.test(name)) continue; // blank lines and the report's footer
    let number = iNum >= 0 ? cellText(r[iNum]) : '';
    if (!number) { const m = /^(\d{3,6})\s+(.+)$/.exec(name); if (m) { number = m[1]; name = m[2]; } }
    const detail = iDetail >= 0 ? cellText(r[iDetail]) : '';
    if (!typeFromQuickBooks(type) && typeFromQuickBooks(detail)) type = detail;
    if (!typeFromQuickBooks(type)) unknown.add(type);
    out.push({ name, number, type, description: iDesc >= 0 ? cellText(r[iDesc]) : '' });
  }
  if (!out.length) throw new Error('No accounts found under the header row.');
  return { rows: out, unknownTypes: [...unknown] };
}

/**
 * A trial balance export (QuickBooks: Reports → Trial Balance → Export to Excel; Sage 50 and Sage
 * Accounting exports too) → POST /opening rows: [{ account, debit, credit }]. QuickBooks leaves the
 * account column's header blank; Sage has separate number and description columns, sent as
 * '1060 Chequing' so the server matches either. Totals and lines with no amount are left out.
 */
export function trialBalanceFromRows(rows) {
  const isDr = (x) => /^debits?$/.test(x), isCr = (x) => /^credits?$/.test(x);
  const at = headerIndex(rows, (c) => c.some(isDr) && c.some(isCr));
  if (at < 0) throw new Error('No Debit and Credit columns found. In QuickBooks, run Reports → Trial Balance and export it to Excel.');
  const head = rows[at].map(normHead);
  const iDr = head.findIndex(isDr), iCr = head.findIndex(isCr);
  const iNum = head.findIndex((x) => /^(account )?(number|no\.?|#)$/.test(x) || x === 'acct #');
  let iName = head.findIndex((x, i) => i !== iNum && /account|description|name/.test(x));
  if (iName < 0) iName = head.findIndex((x, i) => ![iDr, iCr, iNum].includes(i));
  const out = [];
  for (const r of rows.slice(at + 1)) {
    const account = [iNum >= 0 ? cellText(r[iNum]) : '', cellText(r[iName])].filter(Boolean).join(' ');
    if (!account || /^total\b/i.test(account)) continue;
    const debit = cellText(r[iDr]), credit = cellText(r[iCr]);
    if (!parseCents(debit) && !parseCents(credit)) continue;
    out.push({ account, debit, credit });
  }
  if (!out.length) throw new Error('No account balances found under the Debit and Credit header.');
  return out;
}

/**
 * One report as rows to draw, export and print: { title, period, columns: [{ label, align }],
 * rows: [{ kind: 'head'|'row'|'total'|'grand', cells, accountId }], balanced }. Money cells are
 * { cents, blankZero }; a 'head' row has one cell (the section name).
 */
export function reportModel(kind, d, opts = {}) {
  const money = (cents, blankZero = false) => ({ cents: Math.round(Number(cents)) || 0, blankZero });
  const acctRow = (r, cents) => ({ kind: 'row', accountId: accountIdOf(r.account), cells: [accountLabel(r.account), money(cents)] });
  const section = (label, s, totalLabel) => [
    { kind: 'head', cells: [label] },
    ...(s?.rows || []).map((r) => acctRow(r, r.cents)),
    { kind: 'total', cells: [totalLabel, money(s?.totalCents)] },
  ];
  if (kind === 'tb') {
    return {
      title: 'Trial balance', period: `As of ${opts.asOf || ''}`, balanced: Boolean(d.balanced),
      columns: [{ label: 'Account' }, { label: 'Debit', align: 'right' }, { label: 'Credit', align: 'right' }],
      rows: [
        ...(d.rows || []).map((r) => ({ kind: 'row', accountId: accountIdOf(r.account), cells: [accountLabel(r.account), money(r.debitCents, true), money(r.creditCents, true)] })),
        { kind: 'grand', cells: ['Total', money(d.debitCents), money(d.creditCents)] },
      ],
    };
  }
  if (kind === 'pl') {
    return {
      title: 'Profit and loss', period: `${opts.from || ''} to ${opts.to || ''}`, balanced: null,
      columns: [{ label: 'Account' }, { label: 'Amount', align: 'right' }],
      rows: [
        ...section('Income', d.income, 'Total income'),
        ...section('Cost of sales', d.cogs, 'Total cost of sales'),
        { kind: 'grand', cells: [`Gross profit${d.grossPct != null ? ` (${d.grossPct}%)` : ''}`, money(d.grossCents)] },
        ...section('Expenses', d.expense, 'Total expenses'),
        { kind: 'grand', cells: ['Net income', money(d.netCents)] },
      ],
    };
  }
  if (kind === 'bs') {
    const eq = section('Equity', d.equity, 'Equity accounts');
    eq.push({ kind: 'row', cells: ['Profit not yet closed to retained earnings', money(d.earningsCents)] }, { kind: 'total', cells: ['Total equity', money(d.equityTotalCents)] });
    return {
      title: 'Balance sheet', period: `As of ${opts.asOf || ''}`, balanced: Boolean(d.balanced),
      columns: [{ label: 'Account' }, { label: 'Amount', align: 'right' }],
      rows: [
        ...section('Assets', d.assets, 'Total assets'),
        ...section('Liabilities', d.liabilities, 'Total liabilities'),
        ...eq,
        { kind: 'grand', cells: ['Liabilities and equity', money((d.liabilities?.totalCents || 0) + (d.equityTotalCents || 0))] },
      ],
    };
  }
  // account detail
  return {
    title: accountLabel(d.account) || 'Account detail', period: `${opts.from || ''} to ${opts.to || ''}`, balanced: null,
    columns: [{ label: 'Date' }, { label: 'Description' }, { label: 'Debit', align: 'right' }, { label: 'Credit', align: 'right' }, { label: 'Balance', align: 'right' }],
    rows: [
      { kind: 'total', cells: ['', 'Opening balance', '', '', money(d.openingCents)] },
      ...(d.rows || []).map((r) => ({ kind: 'row', entryId: r.entryId, cells: [r.date, r.memo || SOURCE_LABEL[sourceKind(r)], money(r.debitCents, true), money(r.creditCents, true), money(r.balanceCents)] })),
      { kind: 'grand', cells: ['', 'Closing balance', '', '', money(d.closingCents)] },
    ],
  };
}

/** A report model as CSV: amounts as plain 1234.56, section heads on their own line. */
export function reportCsv(model) {
  const val = (c) => (c && typeof c === 'object' ? (c.blankZero && !c.cents ? '' : (c.cents / 100).toFixed(2)) : c ?? '');
  return toCSV([
    [model.title, model.period],
    model.columns.map((c) => c.label),
    ...model.rows.map((r) => (r.kind === 'head' ? [r.cells[0]] : r.cells.map(val))),
  ]);
}

// ---- small UI helpers -----------------------------------------------------------------------------

const get = (ctx, path) => ctx.app.api.get(`${API}${path}`);
/** A call that changes something: toasts its own failure (and marks the error so it isn't toasted twice). */
async function send(ctx, method, path, body, what) {
  try { return await ctx.app.api[method](`${API}${path}`, body); } catch (e) {
    ctx.ui.toast(errorText(e, what), 'error', 5000);
    if (e && typeof e === 'object') e.shown = true;
    throw e;
  }
}
/** A click handler that runs once at a time and disables its button meanwhile (no double posting). */
function once(ui, fn) {
  let running = false;
  return async (e) => {
    if (running) return;
    running = true;
    const btn = e?.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (btn) btn.disabled = true;
    try { await fn(e); } catch (err) { if (!err?.shown) ui.toast(err?.message || 'That did not work.', 'error', 5000); } finally {
      running = false;
      if (btn) btn.disabled = false;
    }
  };
}
/** Element.append, minus null/false children and with arrays flattened (append would print "null"). */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false)); return el; };
const today = (ui) => ui.today();
const fmt = (ui, c) => ui.fmtMoney(c);
const loadingRow = (ui) => ui.listGroup({}, ui.listRow({ title: 'Loading…', chevron: false }));
function loadFailed(ui, e, retry) {
  const missing = e?.status === 404;
  return ui.h('div', null,
    note(ui, missing ? 'Accounting is not available on your company’s server yet.' : errorText(e, 'Loading the ledger'), { tone: 'warning' }),
    missing ? null : ui.button('Try again', { icon: 'redo', onClick: retry }));
}
/** A date input for listRow accessories. */
const dateInput = (ui, name, value, label, onChange) => ui.h('input', { type: 'date', class: 'mx-inline', name, value: value || '', 'aria-label': label, onChange: onChange ? (e) => onChange(e.target.value) : null });
const sortedAccounts = (list) => sortAccounts(list || []);
const notOnYet = (ctx) => ctx.ui.empty({ icon: 'book', title: 'The ledger is off', text: 'Turn it on from Overview first.', action: ctx.ui.button('Overview', { variant: 'primary', href: '#/ledger' }), compact: true });

// ---- overview -----------------------------------------------------------------------------------

function overviewTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const s = env.status;
  if (!s.enabled) { body.append(...turnOnForm(ctx, env)); return; }
  const kpiHost = h('div', null, loadingRow(ui));
  body.append(
    kpiHost,
    ui.listGroup({ header: 'Posting', footer: s.booksThrough ? `Books closed through ${ui.fmtDate(s.booksThrough)} (Books).` : null },
      ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Posting since', value: ui.fmtDate(s.startDate), chevron: false }),
      ui.listRow({ icon: 'list', tone: 'gray', title: 'Journal entries', value: String(s.entryCount ?? 0), href: '#/ledger/journal' })),
    problemsBlock(ctx, env));
  const asOf = today(ui);
  get(ctx, `/reports/kpis?asOf=${asOf}`).then((res) => {
    if (!env.live()) return;
    const k = res || {};
    const w = (c) => ui.fmtMoney(c, { whole: true });
    const bs = `#/ledger/reports?r=bs&asOf=${asOf}`, pl = `#/ledger/reports?r=pl&to=${asOf}`;
    ui.clear(kpiHost).append(summary(ui, [
      { label: 'Cash', value: w(k.cashCents), hint: 'bank, deposits, Stripe', href: bs },
      { label: 'Receivables', value: w(k.arCents), hint: 'with holdback', href: bs },
      { label: 'Payables', value: w(k.apCents), hint: 'owed to suppliers', href: bs },
      { label: 'Tax owing', value: w(k.taxOwingCents), hint: k.taxOwingCents < 0 ? 'refund due' : 'less input credits', href: bs },
      { label: 'Revenue YTD', value: w(k.revenueYtdCents), hint: 'this fiscal year', href: pl },
      { label: 'Gross margin', value: k.grossPct == null ? '—' : `${k.grossPct}%`, hint: 'year to date', href: pl },
      { label: 'Net income YTD', value: w(k.netYtdCents), tone: k.netYtdCents < 0 ? 'danger' : 'success', href: pl },
      { label: 'Working capital', value: w(k.workingCapitalCents), tone: k.workingCapitalCents < 0 ? 'danger' : null, hint: 'current assets less liabilities' },
      { label: 'Current ratio', value: k.currentRatio == null ? '—' : Number(k.currentRatio).toFixed(2), tone: k.currentRatio != null && k.currentRatio < 1 ? 'warning' : null, hint: 'above 1.2 is healthy' },
    ], { label: 'Headline numbers', className: 'lg-kpis' }));
  }).catch((e) => { if (env.live()) ui.clear(kpiHost).append(note(ui, errorText(e, 'Loading the numbers'), { tone: 'warning' })); });
}

/** Records that could not post, with "Re-post" (POST /sync). */
function problemsBlock(ctx, env) {
  const { ui } = ctx;
  const probs = env.status.problems || [];
  const repost = ui.button('Re-post', { icon: 'redo', size: 'sm', onClick: once(ui, () => runSync(ctx, env)) });
  return ui.listGroup({
    header: `Posting problems · ${probs.length}`, action: probs.length ? repost : null,
    footer: probs.length ? 'Fix the record (or add the missing account), then re-post.' : 'Every invoice, payment and bill since the start date has posted.',
  }, probs.slice(0, 100).map((p) => ui.listRow({
    icon: 'alert', tone: 'red', multiline: true,
    title: sourceName(ctx.store, p.source),
    subtitle: [p.message, p.at ? ui.fmtDateTime(p.at) : null].filter(Boolean).join(' · '),
    href: sourceHref(p.source),
  })));
}

async function runSync(ctx, env) {
  const r = await send(ctx, 'post', '/sync', {}, 'Re-posting');
  ctx.ui.toast(`Re-posted: ${syncText(r)}`, 'success', 4000);
  env.redraw();
  return r;
}

/** Start date and "Turn on the ledger" (Overview and Setup while it is off). */
function turnOnForm(ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const start = dateInput(ui, 'startDate', firstOfMonth(today(ui)), 'Start date');
  const go = once(ui, async () => {
    if (!start.value) { ui.toast('Choose a start date.', 'error'); return; }
    await send(ctx, 'post', '/setup', { startDate: start.value }, 'Turning on the ledger');
    ui.toast('The ledger is on', 'success');
    env.redraw();
  });
  return [
    card(ui, { header: 'Turn on the ledger', className: 'lg-intro' },
      h('p', null, 'Fishtape keeps double-entry books for you. From the start date, every invoice, payment received, supplier bill, bill payment and paid receipt posts its own journal entry automatically. Nobody types entries for routine work.'),
      h('p', null, 'It starts with a chart of accounts for an electrical contractor (you can rename, renumber or import yours). Bring the balances from before the start date in from a QuickBooks trial balance under Setup.'),
      h('p', { class: 'lg-muted' }, 'QuickBooks stays your books until the two agree; nothing here changes QuickBooks.')),
    ui.listGroup({ footer: 'Records dated before this day are not posted: they are in the opening balances.' },
      ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Start date', accessory: start })),
    ui.actionBar({ label: 'Turn on the ledger', icon: 'book', onClick: go, dataset: { primary: 'ledger-setup' } }),
  ];
}

// ---- reports ------------------------------------------------------------------------------------

const REPORTS = [
  { id: 'tb', label: 'Trial balance', range: false },
  { id: 'pl', label: 'Profit & loss', range: true },
  { id: 'bs', label: 'Balance sheet', range: false },
  { id: 'account', label: 'Account detail', range: true },
];
const REPORT_FILE = { tb: 'trial-balance', pl: 'profit-and-loss', bs: 'balance-sheet', account: 'account-detail' };

export function reportHref(st) {
  const q = new URLSearchParams({ r: st.r });
  if (REPORTS.find((x) => x.id === st.r)?.range) { q.set('from', st.from); q.set('to', st.to); } else q.set('asOf', st.asOf);
  if (st.r === 'account' && st.account) q.set('account', st.account);
  return `#/ledger/reports?${q}`;
}

function reportsTab(body, ctx, env) {
  const { ui, query } = ctx;
  const { h } = ui;
  if (!env.status.enabled) { body.append(notOnYet(ctx)); return; }
  const t = today(ui);
  const st = {
    r: REPORTS.some((x) => x.id === query.r) ? query.r : 'tb',
    asOf: query.asOf || t, to: query.to || query.asOf || t,
    from: query.from || fiscalYearStart(query.to || t, env.status.fiscalYearStart),
    account: query.account || '',
  };
  let accounts = null;
  const controls = h('div', { class: 'lg-controls' });
  const out = h('div', { class: 'lg-report' });
  body.append(controls, out);

  const changed = () => {
    try { history.replaceState(null, '', reportHref(st)); } catch { /* not in a browser */ }
    drawControls(); load();
  };
  function drawControls() {
    const pick = h('select', { class: 'mx-inline', name: 'report', 'aria-label': 'Report', onChange: (e) => { st.r = e.target.value; changed(); } },
      REPORTS.map((x) => h('option', { value: x.id, selected: x.id === st.r }, x.label)));
    const range = REPORTS.find((x) => x.id === st.r).range;
    const rows = [ui.listRow({ icon: 'list', tone: 'blue', title: 'Report', accessory: pick })];
    if (st.r === 'account') {
      const sel = h('select', { class: 'mx-inline', name: 'account', 'aria-label': 'Account', onChange: (e) => { st.account = e.target.value; changed(); } },
        h('option', { value: '' }, accounts ? 'Choose an account' : 'Loading…'), accountOptions(h, accounts || [], st.account));
      rows.push(ui.listRow({ icon: 'book', tone: 'teal', title: 'Account', accessory: sel }));
    }
    if (range) {
      rows.push(ui.listRow({ icon: 'calendar', tone: 'gray', title: 'From', accessory: dateInput(ui, 'from', st.from, 'From', (v) => { st.from = v; changed(); }) }));
      rows.push(ui.listRow({ icon: 'calendar', tone: 'gray', title: 'To', accessory: dateInput(ui, 'to', st.to, 'To', (v) => { st.to = v; changed(); }) }));
    } else {
      rows.push(ui.listRow({ icon: 'calendar', tone: 'gray', title: 'As of', accessory: dateInput(ui, 'asOf', st.asOf, 'As of', (v) => { st.asOf = v; changed(); }) }));
    }
    ui.clear(controls).append(ui.listGroup({ className: 'lg-pickers' }, rows));
  }

  let seq = 0;
  async function load() {
    const mine = ++seq;
    const live = () => env.live() && mine === seq;
    const range = REPORTS.find((x) => x.id === st.r).range;
    if (range ? !(st.from && st.to) : !st.asOf) { ui.clear(out).append(ui.empty({ icon: 'calendar', title: 'Choose the dates', compact: true })); return; }
    ui.clear(out).append(loadingRow(ui));
    try {
      if (st.r === 'account' && !accounts) {
        accounts = sortedAccounts((await get(ctx, '/accounts')).accounts);
        if (!live()) return;
        drawControls();
      }
      let d, model;
      if (st.r === 'tb') d = await get(ctx, `/reports/trial-balance?asOf=${st.asOf}`);
      else if (st.r === 'pl') d = await get(ctx, `/reports/profit-loss?from=${st.from}&to=${st.to}`);
      else if (st.r === 'bs') d = await get(ctx, `/reports/balance-sheet?asOf=${st.asOf}`);
      else if (!st.account) { ui.clear(out).append(ui.empty({ icon: 'book', title: 'Choose an account', text: 'Every line posted to it, with a running balance.', compact: true })); return; }
      else d = await get(ctx, `/reports/account/${encodeURIComponent(st.account)}?from=${st.from}&to=${st.to}`);
      if (!live()) return;
      model = reportModel(st.r, d, st);
      drawReport(model);
    } catch (e) {
      if (live()) ui.clear(out).append(note(ui, errorText(e, 'Loading the report'), { tone: 'warning' }));
    }
  }

  /** Tapping an account in a statement opens its detail for the same period (back returns here). */
  const openAccount = (id) => {
    const range = REPORTS.find((x) => x.id === st.r).range;
    const to = range ? st.to : st.asOf;
    ctx.nav(reportHref({ r: 'account', account: id, to, from: range ? st.from : fiscalYearStart(to, env.status.fiscalYearStart) }));
  };

  function drawReport(model) {
    const company = ctx.store.settings()?.company?.name || '';
    const fileName = `${REPORT_FILE[st.r]}-${st.r === 'tb' || st.r === 'bs' ? st.asOf : st.to}.csv`;
    put(ui.clear(out),
      h('div', { class: 'lg-report-head' },
        h('h2', null, model.title),
        h('span', { class: 'lg-muted' }, model.period),
        balancedMark(ui, model.balanced, model)),
      modelTable(ui, model, st.r === 'account' ? null : openAccount),
      st.r === 'account' ? null : h('p', { class: 'ios-group-footer' }, 'Tap an account for every line behind it.'),
      ui.actionBar({ label: 'Download CSV', icon: 'download', onClick: () => ui.download(fileName, reportCsv(model), 'text/csv'), dataset: { primary: 'ledger-csv' } },
        { label: 'Print', icon: 'printer', onClick: () => printReport(ui, model, company) }));
  }

  drawControls();
  load();
}

function accountOptions(h, accounts, selected) {
  return ACCOUNT_TYPES.map((t) => {
    const list = accounts.filter((a) => a.type === t);
    return list.length ? h('optgroup', { label: TYPE_LABEL[t] }, list.map((a) => h('option', { value: a.id, selected: a.id === selected }, `${accountLabel(a)}${a.active === false ? ' (inactive)' : ''}`))) : null;
  });
}

function balancedMark(ui, balanced, model) {
  if (balanced == null) return null;
  const { h } = ui;
  if (balanced) return h('span', { class: 'lg-balanced is-ok' }, ui.icon('check', 16), 'Balanced');
  const g = model.rows.find((r) => r.kind === 'grand');
  const off = model.columns.length === 3 && g ? Math.abs((g.cells[1]?.cents || 0) - (g.cells[2]?.cents || 0)) : null;
  return h('span', { class: 'lg-balanced is-off', role: 'alert' }, ui.icon('alert', 16), off ? `Out of balance by ${ui.fmtMoney(off)}` : 'Out of balance');
}

/** The on-screen table: section heads, rows (the account is a button when it can open), totals. */
function modelTable(ui, model, onAccount) {
  const { h } = ui;
  const n = model.columns.length;
  const cell = (c, i, row) => {
    const col = model.columns[i];
    const isMoney = c && typeof c === 'object';
    let content = isMoney ? (c.blankZero && !c.cents ? '' : ui.fmtMoney(c.cents)) : (c ?? '');
    if (i === 0 && row.accountId && onAccount) content = h('button', { type: 'button', class: 'lg-acct', onClick: () => onAccount(row.accountId) }, content);
    return h('td', { class: [col.align === 'right' ? 'right num' : null, isMoney && c.cents < 0 ? 'lg-neg' : null] }, content);
  };
  return h('div', { class: 'table-wrap lg-table' }, h('table', { class: 'table' },
    h('thead', null, h('tr', null, model.columns.map((c) => h('th', { class: c.align === 'right' ? 'right' : null, scope: 'col' }, c.label)))),
    h('tbody', null, model.rows.map((r) => (r.kind === 'head'
      ? h('tr', { class: 'lg-head' }, h('th', { colspan: n, scope: 'colgroup' }, r.cells[0]))
      : h('tr', { class: `lg-${r.kind}` }, r.cells.map((c, i) => cell(c, i, r))))))));
}

/** Print the report alone (doc-view's printNode), with the company name and period. */
function printReport(ui, model, company) {
  const { h } = ui;
  const val = (c) => (c && typeof c === 'object' ? (c.blankZero && !c.cents ? '' : ui.fmtMoney(c.cents)) : c ?? '');
  const node = h('div', { class: 'doc-sheet lg-print' },
    h('div', { class: 'doc-top' }, h('div', { class: 'doc-brand' }, company),
      h('div', { class: 'doc-title' }, h('div', { class: 'doc-kind' }, model.title), h('div', { class: 'doc-small' }, model.period))),
    h('table', { class: 'doc-lines' },
      h('thead', null, h('tr', null, model.columns.map((c) => h('th', { class: c.align === 'right' ? 'right' : null }, c.label)))),
      h('tbody', null, model.rows.map((r) => (r.kind === 'head'
        ? h('tr', { class: 'lg-head' }, h('th', { colspan: model.columns.length }, r.cells[0]))
        : h('tr', { class: `lg-${r.kind}` }, r.cells.map((c, i) => h('td', { class: model.columns[i].align === 'right' ? 'right' : null }, val(c)))))))),
    model.balanced == null ? null : h('p', { class: 'doc-small' }, model.balanced ? 'Balanced.' : 'Out of balance.'),
    h('p', { class: 'doc-small' }, `Printed ${ui.fmtDateTime(new Date().toISOString())}`));
  // doc-view is heavy (tax, store, integrations): load it only to print.
  import('../lib/doc-view.js').then(({ printNode }) => printNode(node)).catch(() => ui.toast('Printing is not available here.', 'error'));
}

// ---- journal ------------------------------------------------------------------------------------

function journalTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  if (!env.status.enabled) { body.append(notOnYet(ctx)); return; }
  const listHost = h('div', null, loadingRow(ui));
  body.append(listHost);
  Promise.all([get(ctx, '/accounts'), get(ctx, '/entries?limit=200')]).then(([a, e]) => {
    if (!env.live()) return;
    const accounts = sortedAccounts(a.accounts);
    const byId = new Map(accounts.map((x) => [x.id, x]));
    const entries = e.entries || [];
    ui.clear(listHost).append(
      entries.length
        ? ui.listGroup({ header: `${plural(entries.length, 'entry', 'entries')}${entries.length >= 200 ? ' (latest 200)' : ''}`, className: 'lg-entries', footer: 'Tap an entry for its lines. Automatic entries change by reversal when their record changes.' },
          entries.map((x) => entryRow(ctx, x, byId, env)))
        : ui.empty({ icon: 'list', title: 'No entries yet', text: 'Invoices, payments and bills post here from the start date.', compact: true }),
      ui.actionBar({ label: 'New journal entry', icon: 'plus', onClick: () => newEntrySheet(ctx, accounts, env), dataset: { primary: 'ledger-entry' } }));
  }).catch((err) => { if (env.live()) ui.clear(listHost).append(note(ui, errorText(err, 'Loading the journal'), { tone: 'warning' })); });
}

let entrySeq = 0;
/** One entry: a button that opens its lines in place (account, debit, credit) and its actions. */
function entryRow(ctx, e, byId, env) {
  const { ui } = ctx;
  const { h } = ui;
  const kind = sourceKind(e);
  const id = `lg-entry-${++entrySeq}`;
  const href = sourceHref(e.source);
  const panel = h('div', { class: 'lg-entry-lines', id, hidden: true },
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Account'), h('th', { class: 'right', scope: 'col' }, 'Debit'), h('th', { class: 'right', scope: 'col' }, 'Credit'))),
      h('tbody', null, (e.lines || []).map((l) => h('tr', null,
        h('td', null, accountLabel(byId.get(l.accountId)) || 'Unknown account'),
        h('td', { class: 'right num' }, l.debitCents ? fmt(ui, l.debitCents) : ''),
        h('td', { class: 'right num' }, l.creditCents ? fmt(ui, l.creditCents) : '')))))),
    h('p', { class: 'lg-muted lg-entry-meta' }, [e.postedByName ? `Posted by ${e.postedByName}` : 'Posted automatically', e.createdAt ? ui.fmtDateTime(e.createdAt) : null, e.reversedBy ? 'Reversed' : null].filter(Boolean).join(' · ')),
    h('div', { class: 'lg-entry-actions' },
      href ? ui.button(String(e.source).startsWith('invoice:') ? 'Open the invoice' : 'Open the bill', { size: 'sm', href }) : null,
      canReverse(e) ? ui.button('Reverse', { size: 'sm', variant: 'danger', icon: 'undo', onClick: once(ui, () => reverseEntry(ctx, e, env)) }) : null));
  const head = h('button', {
    type: 'button', class: 'lg-entry-head', 'aria-expanded': 'false', 'aria-controls': id,
    onClick: () => { const open = panel.hidden; panel.hidden = !open; head.setAttribute('aria-expanded', String(open)); },
  },
  h('span', { class: 'lg-entry-date' }, ui.fmtDate(e.date, { month: 'short', day: 'numeric', year: '2-digit' })),
  h('span', { class: 'lg-entry-text' },
    h('span', { class: 'lg-entry-memo' }, e.memo || SOURCE_LABEL[kind]),
    h('span', { class: 'lg-entry-sub' }, ui.badge(SOURCE_LABEL[kind], SOURCE_TONE[kind]), e.reversedBy ? ui.badge('reversed', 'neutral') : null)),
  h('span', { class: 'lg-entry-total num' }, fmt(ui, entryTotalCents(e))),
  h('span', { class: 'lg-entry-chev', 'aria-hidden': 'true' }, ui.icon('chevron-down', 18)));
  return h('div', { class: 'lg-entry', role: 'listitem', dataset: { entry: e.id } }, head, panel);
}

async function reverseEntry(ctx, e, env) {
  const { ui } = ctx;
  const memo = await ui.promptDialog(`Reverse "${e.memo || 'this entry'}"? A new entry dated today undoes it; the original stays in the journal. Memo:`, { title: 'Reverse this entry', value: `Reversal of ${e.memo || 'entry'}`, okLabel: 'Reverse' });
  if (memo == null) return;
  await send(ctx, 'post', `/entries/${encodeURIComponent(e.id)}/reverse`, { date: today(ui), memo: memo.trim() || `Reversal of ${e.memo || 'entry'}` }, 'Reversing the entry');
  ui.toast('Entry reversed', 'success');
  env.redraw();
}

/** A manual journal entry: lines of account, debit, credit; live totals; problems before posting. */
function newEntrySheet(ctx, accounts, env) {
  const { ui } = ctx;
  const { h } = ui;
  const active = accounts.filter((a) => a.active !== false);
  if (active.length < 2) { ui.toast('The chart needs at least two active accounts.', 'error'); return; }
  const ids = new Set(active.map((a) => a.id));
  const date = h('input', { type: 'date', name: 'date', value: today(ui), required: true });
  const memo = h('input', { type: 'text', name: 'memo', placeholder: 'What the entry is for', autocomplete: 'off', required: true });
  const lines = [];
  const linesHost = h('div', { class: 'lg-lines' });
  const totals = h('div', { class: 'lg-totals', 'aria-live': 'polite' });
  const problems = h('div', { class: 'lg-problems' });
  const read = () => ({ date: date.value, memo: memo.value.trim(), lines: lines.map((l) => ({ accountId: l.account.value, debitCents: parseCents(l.debit.value), creditCents: parseCents(l.credit.value) })) });
  const refresh = () => {
    const t = draftTotals(read().lines);
    ui.clear(totals).append(
      h('span', null, 'Debits ', h('strong', { class: 'num' }, fmt(ui, t.debitCents))),
      h('span', null, 'Credits ', h('strong', { class: 'num' }, fmt(ui, t.creditCents))),
      h('span', { class: t.differenceCents ? 'lg-neg' : 'lg-ok' }, t.differenceCents ? `Off by ${fmt(ui, Math.abs(t.differenceCents))}` : 'Balanced'));
  };
  const amount = (label, other) => h('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', 'aria-label': label, onInput: (e) => { if (e.target.value && other()) other().value = ''; refresh(); } });
  const addLine = () => {
    const line = {};
    line.account = h('select', { 'aria-label': 'Account', onChange: refresh }, h('option', { value: '' }, 'Choose an account'), accountOptions(h, active, ''));
    line.debit = amount('Debit', () => line.credit);
    line.credit = amount('Credit', () => line.debit);
    line.el = h('div', { class: 'lg-line', role: 'group', 'aria-label': 'Journal line' },
      h('label', { class: 'field lg-line-account' }, h('span', null, 'Account'), line.account),
      h('label', { class: 'field' }, h('span', null, 'Debit'), line.debit),
      h('label', { class: 'field' }, h('span', null, 'Credit'), line.credit),
      ui.button('', { variant: 'ghost', icon: 'trash', title: 'Remove this line', onClick: () => {
        if (lines.length <= 2) { ui.toast('An entry needs at least two lines.', 'info'); return; }
        lines.splice(lines.indexOf(line), 1); line.el.remove(); refresh();
      } }));
    lines.push(line);
    linesHost.append(line.el);
    refresh();
    return line;
  };
  addLine(); addLine();
  let posting = false;
  const post = async () => {
    if (posting) return;
    const e = read();
    const probs = manualEntryProblems(e, ids);
    put(ui.clear(problems), probs.length ? h('ul', { role: 'alert' }, probs.map((p) => h('li', null, p))) : null);
    if (probs.length) return;
    posting = true;
    try {
      await send(ctx, 'post', '/entries', { date: e.date, memo: e.memo, lines: e.lines.filter((l) => l.debitCents || l.creditCents) }, 'Posting the entry');
      ui.toast('Entry posted', 'success');
      sheet.close();
      env.redraw();
    } catch { /* toasted */ } finally { posting = false; }
  };
  const sheet = ui.openSheet({
    title: 'New journal entry', wide: true, detent: 'large',
    body: h('form', { class: 'stack lg-entry-form', onSubmit: (ev) => { ev.preventDefault(); post(); } },
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', null, 'Date *'), date),
        h('label', { class: 'field' }, h('span', null, 'Memo *'), memo)),
      linesHost,
      ui.button('Add a line', { icon: 'plus', size: 'sm', onClick: () => addLine().account.focus() }),
      totals,
      problems,
      h('p', { class: 'ios-group-footer' }, 'Manual entries are for adjustments your accountant asks for. Posted entries are never edited: reverse one to undo it.'),
      h('button', { type: 'submit', hidden: true })),
    actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }), ui.button('Post entry', { variant: 'primary', onClick: post })],
  });
}

// ---- accounts -----------------------------------------------------------------------------------

function accountsTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const listHost = h('div', null, loadingRow(ui));
  body.append(listHost);
  get(ctx, '/accounts').then((r) => {
    if (!env.live()) return;
    const accounts = sortedAccounts(r.accounts);
    const groups = ACCOUNT_TYPES.map((t) => [t, accounts.filter((a) => a.type === t)]).filter(([, list]) => list.length);
    put(ui.clear(listHost),
      groups.length
        ? groups.map(([t, list]) => ui.listGroup({ header: `${TYPE_LABEL[t]} · ${list.length}`, className: 'lg-chart' }, list.map((a) => ui.listRow({
          title: a.name, subtitle: [a.number, a.key ? 'posts automatically' : null].filter(Boolean).join(' · ') || null,
          value: fmt(ui, a.balanceCents), badge: a.active === false ? ui.badge('inactive', 'neutral') : null,
          onClick: () => accountSheet(ctx, a, env), dataset: { account: a.id },
        }))))
        : ui.empty({ icon: 'book', title: 'No accounts yet', text: env.status.enabled ? 'Add accounts, or import your chart from QuickBooks.' : 'Turning the ledger on starts you with a contractor chart. Or import yours from QuickBooks first.', compact: true }),
      h('p', { class: 'ios-group-footer' }, 'Balances are shown the way accountants read them: positive in the account’s normal direction.'),
      ui.actionBar({ label: 'Add account', icon: 'plus', onClick: () => accountSheet(ctx, null, env), dataset: { primary: 'ledger-account' } },
        { label: 'Import from QuickBooks', icon: 'upload', onClick: () => importChart(ctx, env) }));
  }).catch((e) => { if (env.live()) ui.clear(listHost).append(note(ui, errorText(e, 'Loading the chart'), { tone: 'warning' })); });
}

/** Add (POST) or edit (PATCH number, name, active) an account. The type is fixed once created. */
function accountSheet(ctx, a, env) {
  const { ui } = ctx;
  const { h } = ui;
  const types = ACCOUNT_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] }));
  const fields = [
    { label: 'Number', name: 'number', value: a?.number || '', placeholder: '6150' },
    { label: 'Name', name: 'name', value: a?.name || '', required: true },
    a ? null : { label: 'Type', name: 'type', type: 'select', options: types, value: 'expense' },
    a ? { label: 'Active (shown in pickers)', name: 'active', type: 'checkbox', value: a.active !== false } : null,
  ].filter(Boolean);
  let sheet = null;
  const detail = a ? ui.button('Account detail', { icon: 'list', size: 'sm', href: reportHref({ r: 'account', account: a.id, from: fiscalYearStart(today(ui), env.status.fiscalYearStart), to: today(ui) }) }) : null;
  detail?.addEventListener('click', () => sheet?.close());
  const extra = a ? h('div', { class: 'stack' },
    note(ui, `${TYPE_LABEL[a.type] || a.type}${a.key ? '. Invoices, payments and bills post to this account automatically; rename or renumber it freely.' : '.'}`, { tone: 'neutral', icon: 'info' }),
    detail) : null;
  let saving = false;
  sheet = ui.formSheet({
    title: a ? 'Edit account' : 'New account', fields, extra, submitLabel: a ? 'Save' : 'Add account',
    onSubmit: (v) => {
      if (saving) return false;
      const name = String(v.name || '').trim();
      if (!name) { ui.toast('Give the account a name.', 'error'); return false; }
      saving = true;
      const req = a
        ? send(ctx, 'patch', `/accounts/${encodeURIComponent(a.id)}`, { number: String(v.number || '').trim(), name, active: Boolean(v.active) }, 'Saving the account')
        : send(ctx, 'post', '/accounts', { number: String(v.number || '').trim(), name, type: v.type }, 'Adding the account');
      req.then(() => { ui.toast(a ? 'Account saved' : 'Account added', 'success'); sheet.close(); env.redraw(); }).catch(() => {}).finally(() => { saving = false; });
      return false;
    },
  });
}

/** QuickBooks' Account List → a preview → POST /accounts/import. */
async function importChart(ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const file = await ui.pickFile(FILE_TYPES);
  if (!file) return;
  if (file.size > MAX_FILE) { ui.toast('That file is over 10 MB. Export just the Account List.', 'error', 5000); return; }
  let parsed;
  try { parsed = accountListFromRows(await rowsFromBuffer(await file.arrayBuffer())); } catch (e) { ui.toast(e.message || 'That file could not be read.', 'error', 6000); return; }
  const counts = ACCOUNT_TYPES.map((t) => [t, parsed.rows.filter((r) => typeFromQuickBooks(r.type) === t).length]).filter(([, n]) => n);
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await send(ctx, 'post', '/accounts/import', { rows: parsed.rows }, 'Importing the chart');
      ui.toast(`${plural(Number(r?.created) || 0, 'account')} added${r?.skipped ? `, ${r.skipped} already there or skipped` : ''}`, 'success', 4500);
      s.close();
      env.redraw();
    } catch { /* toasted */ } finally { busy = false; }
  };
  const s = ui.openSheet({
    title: 'Import chart of accounts', subtitle: file.name, wide: true,
    body: h('div', { class: 'stack' },
      summary(ui, [{ label: 'Accounts', value: String(parsed.rows.length) }, ...counts.map(([t, n]) => ({ label: TYPE_LABEL[t], value: String(n) }))], { label: 'What the file holds' }),
      parsed.unknownTypes.length ? note(ui, `Types we could not place: ${parsed.unknownTypes.join(', ')}. Those accounts may be skipped; add them by hand after.`, { tone: 'warning' }) : null,
      note(ui, 'Accounts already in your chart (same number or name) are skipped. Nothing is posted.', { tone: 'info' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Number'), h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Type'))),
        h('tbody', null, parsed.rows.slice(0, 200).map((r) => h('tr', null, h('td', null, r.number || ''), h('td', null, r.name), h('td', null, TYPE_LABEL[typeFromQuickBooks(r.type)] || r.type)))))),
      parsed.rows.length > 200 ? h('p', { class: 'ios-group-footer' }, `Showing 200 of ${parsed.rows.length}.`) : null),
    actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button(`Import ${plural(parsed.rows.length, 'account')}`, { variant: 'primary', onClick: go })],
  });
}

// ---- setup --------------------------------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fiscalText = (mmdd) => { const m = /^(\d{2})-(\d{2})$/.exec(String(mmdd || '')); return m ? `${MONTHS[Number(m[1]) - 1] || m[1]} ${Number(m[2])}` : 'January 1'; };

function setupTab(body, ctx, env) {
  const { ui } = ctx;
  const s = env.status;
  if (!s.enabled) { body.append(...turnOnForm(ctx, env)); return; }
  body.append(
    ui.listGroup({ header: 'Status', footer: 'The start date is fixed once posting is on: records dated before it belong in the opening balances.' },
      ui.listRow({ icon: 'check', tone: 'green', title: 'Posting', value: 'On', chevron: false }),
      ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Start date', value: ui.fmtDate(s.startDate), chevron: false }),
      ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Fiscal year starts', value: fiscalText(s.fiscalYearStart), chevron: false }),
      ui.listRow({ icon: 'book', tone: 'teal', title: 'Accounts', value: String(s.accountCount ?? 0), href: '#/ledger/accounts' }),
      ui.listRow({ icon: 'list', tone: 'gray', title: 'Journal entries', value: String(s.entryCount ?? 0), href: '#/ledger/journal' }),
      ui.listRow({ icon: 'lock', tone: 'orange', title: 'Books closed through', value: s.booksThrough ? ui.fmtDate(s.booksThrough) : 'Not closed', href: '#/books' })),
    openingBlock(ctx, env),
    repostBlock(ctx, env));
}

/** Opening balances: the steps in QuickBooks, the file, a preview (matched / missing), then POST /opening. */
function openingBlock(ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const start = env.status.startDate;
  const dayBefore = start ? addDays(start, -1) : today(ui);
  const date = dateInput(ui, 'openingDate', dayBefore, 'Opening balance date');
  const result = h('div', { class: 'lg-opening-result' });
  // Not wrapped in once(): a cancelled file picker never resolves, which would leave the row disabled.
  const pick = async () => {
    const file = await ui.pickFile(FILE_TYPES);
    if (!file) return;
    if (file.size > MAX_FILE) { ui.toast('That file is over 10 MB. Export just the Trial Balance.', 'error', 5000); return; }
    let rows, accounts;
    try { rows = trialBalanceFromRows(await rowsFromBuffer(await file.arrayBuffer())); } catch (e) { ui.toast(e.message || 'That file could not be read.', 'error', 6000); return; }
    try { accounts = (await get(ctx, '/accounts')).accounts || []; } catch (e) { ui.toast(errorText(e, 'Loading the chart'), 'error', 5000); return; }
    if (!env.live()) return;
    drawPreview(file.name, rows, openingFromTrialBalance(rows, accounts));
  };

  function drawPreview(name, rows, pv) {
    let busy = false;
    const post = async () => {
      if (busy) return;
      if (!date.value) { ui.toast('Choose the opening balance date.', 'error'); return; }
      if (!(await ui.confirmDialog(`Post opening balances dated ${ui.fmtDate(date.value)}? To redo them later, reverse this entry in Journal first.`, { title: 'Post opening balances', okLabel: 'Post', danger: false }))) return;
      busy = true;
      try {
        const r = await send(ctx, 'post', '/opening', { date: date.value, rows }, 'Posting opening balances');
        if (!env.live()) return;
        ui.toast('Opening balances posted', 'success');
        drawResult(r);
      } catch { /* toasted */ } finally { busy = false; }
    };
    put(ui.clear(result),
      summary(ui, [
        { label: 'Matched', value: String(pv.lines.length), hint: 'accounts in your chart', tone: 'success' },
        { label: 'Missing', value: String(pv.missing.length), hint: 'not in your chart', tone: pv.missing.length ? 'warning' : null },
        { label: 'Difference', value: ui.fmtMoney(pv.outOfBalanceCents), hint: 'to opening balance equity', tone: pv.outOfBalanceCents ? 'warning' : null },
      ], { label: `Preview of ${name}` }),
      missingList(ui, pv.missing, 'Not in your chart'),
      pv.missing.length ? note(ui, 'Missing accounts are left out. Add them under Accounts (or import QuickBooks\' Account List), then choose the file again.', { tone: 'warning' }) : null,
      ui.button('Post opening balances', { variant: 'primary', icon: 'check', onClick: post }));
  }
  function drawResult(r) {
    put(ui.clear(result),
      note(ui, `Posted${r?.entry?.date ? ` on ${ui.fmtDate(r.entry.date)}` : ''}.${r?.outOfBalanceCents ? ` ${ui.fmtMoney(Math.abs(r.outOfBalanceCents))} did not balance and went to Opening balance equity: ask your accountant to clear it.` : ' It balanced to the cent.'}`, { tone: r?.outOfBalanceCents ? 'warning' : 'success', icon: r?.outOfBalanceCents ? 'alert' : 'check' }),
      missingList(ui, r?.missing || [], 'Left out (not in your chart)'));
  }

  return h('div', null,
    card(ui, { header: 'Opening balances from QuickBooks' },
      h('ol', { class: 'lg-steps' },
        h('li', null, 'In QuickBooks Online, go to Reports → Trial Balance.'),
        h('li', null, `Set the date to ${ui.fmtDate(dayBefore)}, the day before your start date, and run it.`),
        h('li', null, 'Export → Export to Excel.'),
        h('li', null, 'Choose that file here. Each line is matched to your chart by account number or name; you see the match before anything posts.'))),
    ui.listGroup({ footer: 'Balances as at the end of this day. Sage 50 and Sage Accounting trial balance exports work too.' },
      ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Balances as of', accessory: date }),
      ui.listRow({ icon: 'upload', tone: 'green', title: 'Choose the trial balance file', onClick: pick })),
    result);
}

function missingList(ui, missing, header) {
  if (!missing?.length) return null;
  return ui.listGroup({ header: `${header} · ${missing.length}` }, missing.map((m) => ui.listRow({
    icon: 'alert', tone: 'orange', title: m.name, chevron: false,
    value: m.debitCents ? `Dr ${ui.fmtMoney(m.debitCents)}` : `Cr ${ui.fmtMoney(m.creditCents)}`,
  })));
}

function repostBlock(ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const out = h('div');
  const go = once(ui, async () => {
    if (!(await ui.confirmDialog('Posts every invoice, payment and bill from the start date again. Records that changed get a reversal and a fresh entry; the rest are left alone. It can take a minute.', { title: 'Re-post everything', okLabel: 'Re-post', danger: false }))) return;
    const r = await send(ctx, 'post', '/sync', {}, 'Re-posting');
    if (!env.live()) return;
    ui.clear(out).append(note(ui, `Done: ${syncText(r)}.`, { tone: 'success', icon: 'check' }));
    ui.toast('Re-posted', 'success');
  });
  return h('div', null,
    ui.listGroup({ header: 'Re-post', footer: 'Use it after fixing posting problems or changing which account a posting rule uses.' },
      ui.listRow({ icon: 'redo', tone: 'purple', title: 'Re-post everything', onClick: go })),
    out);
}
