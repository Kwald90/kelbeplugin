// The Accounting screens for paying bills, the bank, tax returns and the year end
// (docs/modules/ledger.md), drawn into modules/ledger.js's tabs:
//   #/ledger/pay          what is owed by supplier and age; pick bills, pay by cheque or EFT (one per
//                         supplier), print the cheques; the cheque register with reprint and void
//   #/ledger/bank         accounts to reconcile; #/ledger/bank/<recId> one reconciliation: import the
//                         statement, auto-match, tick, record bank fees, finish when it agrees
//   #/ledger/tax          GST/HST, PST and QST returns worked out from the ledger: file, pay, undo
//   Setup → Year end      close a fiscal year to retained earnings; reopen the latest
// Everything lives on the server (/api/v1/ledger, routes/v1/ledger-ops.js); the figures come from
// lib/ledger-ops.js. Anything that posts needs an owner or admin with two-step sign-in.
import { AGING_BUCKETS, amountInWords, statementFromRows, statementFromOfx, taxPeriods } from './ledger-ops.js';
import { rowsFromBuffer } from './csv.js';
import { summary, note, card, plural } from './money-ui.js';
import { accountLabel, errorText, get, send, once, put, loadingRow, dateInput, notOnYet, accountOptions, defaultBank, printAlone } from './ledger-ui.js';

const STATEMENT_TYPES = '.csv,.tsv,.txt,.xlsx,.ofx,.qfx,.qbo,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_FILE = 10 * 1024 * 1024;
const fmt = (ui, c) => ui.fmtMoney(c);
const lastMonthEnd = (day) => { const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
const BANKISH = ['asset', 'liability'];

// ---- pure helpers (tests/ledger-ops-ui.test.mjs) ----------------------------------------------------

/** "Cheque 1042" or "EFT" for a payment from the register. */
export const paymentLabel = (p) => (p?.method === 'cheque' && p.number ? `Cheque ${p.number}` : 'EFT');

/** What the selection pays: bills, one payment per supplier, the total, and suppliers whose credits outweigh their bills. */
export function selectionSummary(rows, picked) {
  let bills = 0, total = 0;
  const vendors = new Map();
  for (const r of rows || []) {
    for (const b of r.bills) {
      if (!picked.has(b.id)) continue;
      bills++; total += b.cents;
      vendors.set(r.vendorId || '', (vendors.get(r.vendorId || '') || 0) + b.cents);
    }
  }
  const short = [...vendors.entries()].filter(([, c]) => c <= 0).map(([v]) => v);
  return { bills, payments: [...vendors.values()].filter((c) => c > 0).length, totalCents: total, short };
}

/** Bills due on or before `day` (plus the grace days): "Select what's due". */
export function dueBillIds(rows, day, graceDays = 7) {
  const limit = new Date(`${day}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + graceDays);
  const by = limit.toISOString().slice(0, 10);
  return (rows || []).flatMap((r) => r.bills.filter((b) => !b.dueDate || b.dueDate <= by).map((b) => b.id));
}

/** Read a statement file's text or rows into lines (OFX/QFX by its content, else a spreadsheet). */
export function statementLines({ text = null, rows = null }) {
  if (text != null && /<OFX>|<STMTTRN>/i.test(text)) return statementFromOfx(text);
  return statementFromRows(rows || []);
}

/** In and out totals and the date range of statement lines. */
export function statementTotals(lines) {
  const inC = lines.filter((l) => l.cents > 0).reduce((s, l) => s + l.cents, 0);
  const outC = lines.filter((l) => l.cents < 0).reduce((s, l) => s - l.cents, 0);
  const dates = lines.map((l) => l.date).sort();
  return { count: lines.length, inCents: inC, outCents: outC, from: dates[0] || null, to: dates[dates.length - 1] || null };
}

// ---- pay bills ------------------------------------------------------------------------------------

export function payBillsTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  if (!env.status.enabled) { body.append(notOnYet(ctx)); return; }
  const host = h('div', null, loadingRow(ui));
  body.append(host);
  Promise.all([get(ctx, `/payables?asOf=${ui.today()}`), get(ctx, '/bank'), get(ctx, '/payments?limit=100')]).then(([ap, bank, reg]) => {
    if (!env.live()) return;
    drawPay(host, ctx, env, ap, bank.accounts || [], reg);
  }).catch((e) => { if (env.live()) ui.clear(host).append(note(ui, errorText(e, 'Loading what is owed'), { tone: 'warning' })); });
}

function drawPay(host, ctx, env, ap, accounts, reg) {
  const { ui } = ctx;
  const { h } = ui;
  const w = (c) => ui.fmtMoney(c, { whole: true });
  const overdue = ap.totals.d30 + ap.totals.d60 + ap.totals.d90 + ap.totals.over;
  const tiles = summary(ui, [
    { label: 'Owed to suppliers', value: w(ap.totalCents), hint: plural(ap.rows.reduce((s, r) => s + r.bills.length, 0), 'open bill') },
    { label: 'Overdue', value: w(overdue), tone: overdue ? 'warning' : null, hint: 'past the due date' },
    ...AGING_BUCKETS.slice(1).map((b) => ({ label: b.label, value: w(ap.totals[b.id]), tone: b.id === 'over' && ap.totals.over ? 'danger' : null })),
  ], { label: 'Accounts payable aging', className: 'lg-kpis' });

  const picked = new Set();
  const st = { accountId: defaultBank(accounts.filter((a) => a.type === 'asset'))?.id || '', method: 'cheque', date: ui.today() };
  const nextFor = (id) => ap.nextCheque?.[id] || reg.nextCheque?.[id] || 1;
  const first = h('input', { type: 'number', class: 'mx-inline', name: 'firstNumber', min: 1, step: 1, inputmode: 'numeric', value: String(nextFor(st.accountId)), 'aria-label': 'First cheque number' });
  const acctSel = h('select', { class: 'mx-inline', name: 'payFrom', 'aria-label': 'Pay from', onChange: (e) => { st.accountId = e.target.value; first.value = String(nextFor(st.accountId)); } },
    accountOptions(h, accounts, st.accountId, BANKISH));
  const firstRow = ui.listRow({ icon: 'edit', tone: 'gray', title: 'First cheque number', accessory: first });
  const methodSeg = ui.segmented([{ id: 'cheque', label: 'Cheque' }, { id: 'eft', label: 'EFT' }], st.method, (id) => { st.method = id; firstRow.hidden = id !== 'cheque'; }, { label: 'Pay by' });
  const totalsHost = h('div', { class: 'lg-pay-total', 'aria-live': 'polite' });
  const listHost = h('div');

  const refresh = () => {
    const s = selectionSummary(ap.rows, picked);
    put(ui.clear(totalsHost),
      h('span', null, plural(s.bills, 'bill'), ' · ', plural(s.payments, st.method === 'cheque' ? 'cheque' : 'payment')),
      h('strong', { class: 'num' }, fmt(ui, s.totalCents)),
      s.short.length ? h('span', { class: 'lg-neg' }, 'A supplier’s credits are more than its bills') : null);
  };
  const tick = (id, on) => { if (on) picked.add(id); else picked.delete(id); refresh(); };

  function drawList() {
    ui.clear(listHost);
    if (!ap.rows.length) { listHost.append(ui.empty({ icon: 'check', title: 'Nothing to pay', text: 'Open bills show here by supplier, oldest due first.', compact: true })); return; }
    for (const r of ap.rows) {
      const boxes = [];
      const all = h('input', { type: 'checkbox', 'aria-label': `Every bill from ${r.name}`, checked: r.bills.every((b) => picked.has(b.id)), onChange: (e) => { for (const b of r.bills) tick(b.id, e.target.checked); boxes.forEach((x) => { x.checked = e.target.checked; }); } });
      listHost.append(ui.listGroup({ header: `${r.name} · ${fmt(ui, r.totalCents)}`, action: ap.quickbooksPays ? null : h('label', { class: 'lg-all' }, all, 'All'), className: 'lg-paylist' },
        r.bills.map((b) => {
          const box = h('input', { type: 'checkbox', checked: picked.has(b.id), disabled: ap.quickbooksPays, 'aria-label': `Pay ${b.number || 'bill'}`, onChange: (e) => tick(b.id, e.target.checked) });
          boxes.push(box);
          return h('label', { class: 'ios-row lg-tick', role: 'listitem', dataset: { bill: b.id } },
            ap.quickbooksPays ? null : box,
            h('span', { class: 'lg-tick-text' },
              h('span', { class: 'lg-tick-title' }, b.number || 'Bill', b.cents < 0 ? ui.badge('credit', 'info') : null),
              h('span', { class: 'lg-tick-sub' }, [b.dueDate ? `Due ${ui.fmtDate(b.dueDate)}` : null, b.daysLate ? `${b.daysLate} days late` : null].filter(Boolean).join(' · '))),
            h('span', { class: ['lg-tick-amt', 'num', b.daysLate > 30 ? 'lg-neg' : null] }, fmt(ui, b.cents)),
            h('a', { class: 'lg-tick-open', href: `#/purchasing/bills/${b.id}`, 'aria-label': `Open ${b.number || 'the bill'}` }, ui.icon('chevron-right', 16)));
        })));
    }
  }

  const pay = once(ui, async () => {
    const s = selectionSummary(ap.rows, picked);
    if (!s.bills) { ui.toast('Tick the bills to pay.', 'info'); return; }
    if (s.short.length) { ui.toast('A supplier’s credits are more than its bills: untick the credit or add bills.', 'error', 5000); return; }
    if (!st.accountId) { ui.toast('Choose the account to pay from.', 'error'); return; }
    const n = Number(first.value);
    if (st.method === 'cheque' && !(Number.isInteger(n) && n > 0)) { ui.toast('Give the first cheque number.', 'error'); return; }
    const acct = accounts.find((a) => a.id === st.accountId);
    const what = st.method === 'cheque' ? `${plural(s.payments, 'cheque')} numbered from ${n}` : plural(s.payments, 'EFT payment');
    if (!(await ui.confirmDialog(`Pay ${plural(s.bills, 'bill')}, ${fmt(ui, s.totalCents)}, as ${what} from ${accountLabel(acct)} dated ${ui.fmtDate(st.date)}? The bills are marked paid and the payments post to the ledger.`, { title: 'Pay bills', okLabel: 'Pay', danger: false }))) return;
    const r = await send(ctx, 'post', '/pay-run', { date: st.date, accountId: st.accountId, method: st.method, firstNumber: st.method === 'cheque' ? n : undefined, billIds: [...picked] }, 'Paying the bills');
    ui.toast(`${plural(r.payments.length, st.method === 'cheque' ? 'cheque' : 'payment')} recorded`, 'success');
    runResultSheet(ctx, r, () => env.redraw());
  });

  put(ui.clear(host),
    tiles,
    ap.quickbooksPays ? note(ui, 'QuickBooks is connected, so bills are paid in QuickBooks and come back here paid (they post to the ledger then). The aging is still yours to read.', { tone: 'info' }) : null,
    ap.quickbooksPays ? null : ui.listGroup({ header: 'Pay', footer: 'One cheque (or EFT) per supplier for the bills you tick. Voided cheque numbers stay used.' },
      ui.listRow({ icon: 'dollar-sign', tone: 'green', title: 'Pay from', accessory: acctSel }),
      ui.listRow({ icon: 'dollar', tone: 'blue', title: 'Pay by', accessory: methodSeg }),
      firstRow,
      ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Payment date', accessory: dateInput(ui, 'payDate', st.date, 'Payment date', (v) => { st.date = v; }) })),
    ap.quickbooksPays || !ap.rows.length ? null : h('div', { class: 'lg-pay-tools' },
      ui.button('Select what’s due', { size: 'sm', icon: 'check', onClick: () => { picked.clear(); for (const id of dueBillIds(ap.rows, st.date)) picked.add(id); drawList(); refresh(); } }),
      ui.button('Clear', { size: 'sm', variant: 'ghost', onClick: () => { picked.clear(); drawList(); refresh(); } })),
    listHost,
    registerBlock(ctx, env, reg.payments || [], accounts),
    ap.quickbooksPays || !ap.rows.length ? null : ui.actionBar({ label: 'Pay selected bills', icon: 'dollar', onClick: pay, dataset: { primary: 'ledger-pay' } }, totalsHost));
  drawList();
  refresh();
}

/** After a run: what was paid, with Print cheques and Print remittances. */
function runResultSheet(ctx, r, done) {
  const { ui } = ctx;
  const { h } = ui;
  const company = ctx.store.settings()?.company || {};
  const cheques = r.payments.filter((p) => p.method === 'cheque');
  const s = ui.openSheet({
    title: 'Bills paid', subtitle: `${plural(r.payments.length, 'payment')} from ${accountLabel(r.account)}`, wide: true,
    onClose: done,
    body: h('div', { class: 'stack' },
      ui.listGroup({}, r.payments.map((p) => ui.listRow({ icon: p.method === 'cheque' ? 'file-text' : 'send', tone: 'green', title: `${paymentLabel(p)} · ${p.payee}`, subtitle: plural(p.bills.length, 'bill'), value: fmt(ui, p.amountCents), chevron: false }))),
      cheques.length ? note(ui, 'Load cheque stock with the cheque at the top (the usual three-part business cheque). Print a test page on plain paper first.', { tone: 'info' }) : null),
    actions: [h('span', { class: 'grow' }),
      ui.button('Done', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Print remittances', { icon: 'printer', onClick: () => printAlone(ui, remittanceNode(ui, r.payments, company)) }),
      cheques.length ? ui.button('Print cheques', { variant: 'primary', icon: 'printer', onClick: () => printAlone(ui, chequesNode(ui, cheques, company)) }) : null],
  });
}

/** The recent payments, with reprint and void. */
function registerBlock(ctx, env, payments, accounts) {
  const { ui } = ctx;
  if (!payments.length) return null;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return ui.listGroup({ header: `Paid from Accounting · ${payments.length}`, footer: 'The cheque register. Tap one to reprint or void it.', className: 'lg-register' },
    payments.map((p) => ui.listRow({
      icon: p.method === 'cheque' ? 'file-text' : 'send', tone: p.status === 'void' ? 'gray' : 'green',
      title: `${paymentLabel(p)} · ${p.payee}`,
      subtitle: [ui.fmtDate(p.date), accountLabel(byId.get(p.accountId)), plural((p.bills || []).length, 'bill')].filter(Boolean).join(' · '),
      value: fmt(ui, p.amountCents), badge: p.status === 'void' ? ui.badge('void', 'danger') : null,
      onClick: () => paymentSheet(ctx, env, p, byId.get(p.accountId)), dataset: { payment: p.id },
    })));
}

function paymentSheet(ctx, env, p, account) {
  const { ui } = ctx;
  const { h } = ui;
  const company = ctx.store.settings()?.company || {};
  const voidIt = once(ui, async () => {
    const reason = await ui.promptDialog(`Void ${paymentLabel(p).toLowerCase()} to ${p.payee}? Its ledger entry is reversed and its bills go back to To pay. ${p.method === 'cheque' ? 'The cheque number stays used. ' : ''}Why?`, { title: 'Void payment', okLabel: 'Void' });
    if (reason == null) return;
    if (reason.trim().length < 3) { ui.toast('Say why (a few words).', 'error'); return; }
    await send(ctx, 'post', `/payments/${encodeURIComponent(p.id)}/void`, { reason: reason.trim(), date: ui.today() }, 'Voiding');
    ui.toast('Payment voided', 'success');
    s.close();
    env.redraw();
  });
  const s = ui.openSheet({
    title: `${paymentLabel(p)} · ${p.payee}`, subtitle: `${ui.fmtDate(p.date)} · ${accountLabel(account)}`, wide: true,
    body: h('div', { class: 'stack' },
      p.status === 'void' ? note(ui, `Void${p.voidReason ? `: ${p.voidReason}` : ''}.`, { tone: 'warning' }) : null,
      ui.listGroup({ header: 'Bills paid' }, (p.bills || []).map((b) => ui.listRow({ icon: 'file-text', tone: 'gray', title: b.number || 'Bill', subtitle: b.date ? ui.fmtDate(b.date) : null, value: fmt(ui, b.cents), href: `#/purchasing/bills/${b.id}` }))),
      summary(ui, [{ label: 'Amount', value: fmt(ui, p.amountCents) }, { label: 'In words', value: amountInWords(p.amountCents) }], { label: 'Payment' })),
    actions: [
      p.status === 'void' ? null : ui.button('Void', { variant: 'danger', icon: 'undo', onClick: voidIt }),
      h('span', { class: 'grow' }),
      ui.button('Remittance', { icon: 'printer', onClick: () => printAlone(ui, remittanceNode(ui, [p], company)) }),
      p.method === 'cheque' && p.status !== 'void' ? ui.button('Print cheque', { variant: 'primary', icon: 'printer', onClick: () => printAlone(ui, chequesNode(ui, [p], company)) }) : null],
  });
}

const companyLine = (co) => [co.address, co.phone].filter(Boolean).join(' · ');

/** Cheques on three-part stock: the cheque on top, two stubs listing the bills below. One per page. */
export function chequesNode(ui, payments, company = {}) {
  const { h } = ui;
  const money = (c) => (c / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stub = (p) => h('div', { class: 'lg-cq-stub' },
    h('div', { class: 'lg-cq-stub-head' }, h('strong', null, p.payee), h('span', null, `${paymentLabel(p)} · ${p.date}`)),
    h('table', { class: 'doc-lines' },
      h('thead', null, h('tr', null, h('th', null, 'Bill'), h('th', null, 'Date'), h('th', { class: 'right' }, 'Amount'))),
      h('tbody', null, (p.bills || []).map((b) => h('tr', null, h('td', null, b.number || ''), h('td', null, b.date || ''), h('td', { class: 'right' }, money(b.cents))))),
      h('tfoot', null, h('tr', null, h('th', { colspan: 2 }, 'Total'), h('th', { class: 'right' }, money(p.amountCents))))));
  return h('div', { class: 'lg-cheques' }, payments.map((p) => h('div', { class: 'lg-cq-page' },
    h('div', { class: 'lg-cq' },
      h('div', { class: 'lg-cq-co' }, h('strong', null, company.name || ''), h('span', null, companyLine(company))),
      h('div', { class: 'lg-cq-no' }, String(p.number || '')),
      h('div', { class: 'lg-cq-date' }, h('span', { class: 'lg-cq-label' }, 'DATE'), h('span', { class: 'lg-cq-ymd' }, p.date), h('span', { class: 'lg-cq-hint' }, 'Y Y Y Y - M M - D D')),
      h('div', { class: 'lg-cq-words' }, `${amountInWords(p.amountCents)} `.padEnd(90, '*')),
      h('div', { class: 'lg-cq-amount' }, `$**${money(p.amountCents)}`),
      h('div', { class: 'lg-cq-payee' }, h('span', { class: 'lg-cq-label' }, 'PAY TO THE ORDER OF'), h('strong', null, p.payee)),
      p.memo ? h('div', { class: 'lg-cq-memo' }, p.memo) : null),
    stub(p), stub(p))));
}

/** A remittance advice per payment (to mail or email with an EFT): who, what it paid. */
export function remittanceNode(ui, payments, company = {}) {
  const { h } = ui;
  const money = (c) => ui.fmtMoney(c);
  return h('div', null, payments.map((p) => h('div', { class: 'doc-sheet lg-cq-page' },
    h('div', { class: 'doc-top' },
      h('div', null, h('div', { class: 'doc-brand' }, company.name || ''), h('div', { class: 'doc-small' }, companyLine(company))),
      h('div', { class: 'doc-title' }, h('div', { class: 'doc-kind' }, 'Remittance advice'), h('div', { class: 'doc-small' }, `${paymentLabel(p)} · ${p.date}`))),
    h('p', null, h('strong', null, p.payee)),
    h('table', { class: 'doc-lines' },
      h('thead', null, h('tr', null, h('th', null, 'Your invoice'), h('th', null, 'Date'), h('th', { class: 'right' }, 'Paid'))),
      h('tbody', null, (p.bills || []).map((b) => h('tr', null, h('td', null, b.number || ''), h('td', null, b.date || ''), h('td', { class: 'right' }, money(b.cents))))),
      h('tfoot', null, h('tr', null, h('th', { colspan: 2 }, 'Total paid'), h('th', { class: 'right' }, money(p.amountCents))))))));
}

// ---- bank reconciliation ----------------------------------------------------------------------------

export function bankTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  if (!env.status.enabled) { body.append(notOnYet(ctx)); return; }
  const recId = ctx.params[1];
  const host = h('div', null, loadingRow(ui));
  body.append(host);
  if (recId) { recScreen(host, ctx, env, recId); return; }
  get(ctx, '/bank').then((r) => {
    if (!env.live()) return;
    const accounts = r.accounts || [];
    const assets = accounts.filter((a) => a.type === 'asset'), liabs = accounts.filter((a) => a.type === 'liability');
    const row = (a) => ui.listRow({
      icon: a.type === 'liability' ? 'receipt' : 'dollar-sign', tone: a.openRecId ? 'orange' : a.lastRec ? 'green' : 'gray',
      title: accountLabel(a),
      subtitle: a.openRecId ? 'Reconciling now' : a.lastRec ? `Reconciled to ${ui.fmtDate(a.lastRec.statementDate)}` : 'Not reconciled yet',
      value: fmt(ui, a.balanceCents), badge: a.unmatched ? ui.badge(`${a.unmatched} unmatched`, 'warning') : null,
      onClick: () => (a.openRecId ? ctx.nav(`#/ledger/bank/${a.openRecId}`) : startRecSheet(ctx, a)), dataset: { account: a.id },
    });
    const main = assets.filter((a) => ['bank', 'cash', 'undeposited', 'stripe'].includes(a.key) || /bank|chequing|checking|savings|cash/i.test(a.name));
    const cards = liabs.filter((a) => a.key === 'card' || /card|visa|master|amex|line of credit/i.test(a.name));
    const rest = accounts.filter((a) => !main.includes(a) && !cards.includes(a));
    put(ui.clear(host),
      card(ui, { header: 'Reconcile to your statements' },
        h('p', null, 'Pick an account, enter the statement’s date and ending balance, and tick what the statement shows. Import the statement (CSV or OFX/QFX from online banking) and Fishtape ticks the matches for you; bank fees and interest it doesn’t have yet you record in one tap.'),
        h('p', { class: 'lg-muted' }, 'Finished reconciliations lock their ticks; reopen the latest one if you need to.')),
      main.length ? ui.listGroup({ header: 'Bank and cash' }, main.map(row)) : null,
      cards.length ? ui.listGroup({ header: 'Credit cards' }, cards.map(row)) : null,
      rest.length ? ui.listGroup({ header: 'Other balance sheet accounts', footer: 'Loans, clearing accounts and anything else with a statement.' }, rest.map(row)) : null);
  }).catch((e) => { if (env.live()) ui.clear(host).append(note(ui, errorText(e, 'Loading the accounts'), { tone: 'warning' })); });
}

function startRecSheet(ctx, a) {
  const { ui } = ctx;
  const { h } = ui;
  const date = h('input', { type: 'date', name: 'statementDate', value: lastMonthEnd(ui.today()), required: true });
  const bal = h('input', { type: 'text', name: 'statementBalance', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', required: true });
  const go = once(ui, async () => {
    const cents = parseMoney(bal.value);
    if (!date.value || cents == null) { ui.toast('Enter the statement date and ending balance.', 'error'); return; }
    const r = await send(ctx, 'post', '/recs', { accountId: a.id, statementDate: date.value, statementCents: cents }, 'Starting the reconciliation');
    s.close();
    ctx.nav(`#/ledger/bank/${r.rec.id}`);
  });
  const s = ui.openSheet({
    title: `Reconcile ${a.name}`, subtitle: a.lastRec ? `Last reconciled to ${ui.fmtDate(a.lastRec.statementDate)} at ${fmt(ui, a.lastRec.statementCents)}` : 'First reconciliation',
    body: h('form', { class: 'stack', onSubmit: (e) => { e.preventDefault(); go(); } },
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', null, 'Statement date *'), date),
        h('label', { class: 'field' }, h('span', null, `Ending balance *${a.type === 'liability' ? ' (what you owe)' : ''}`), bal)),
      h('p', { class: 'ios-group-footer' }, a.lastRec ? 'Use the next statement after the last one you reconciled.' : 'For the first one, tick the opening balance too: it is a line in the books.'),
      h('button', { type: 'submit', hidden: true })),
    actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button('Start', { variant: 'primary', onClick: go })],
  });
}

/** '1,234.56', '-12', '(12.00)' → cents; blank or nonsense → null. */
export function parseMoney(v) {
  let s = String(v ?? '').trim().replace(/[$,\s]/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return neg ? -c : c;
}

function recScreen(host, ctx, env, recId) {
  const { ui } = ctx;
  let d = null;
  const load = () => get(ctx, `/recs/${encodeURIComponent(recId)}`).then((r) => { d = r; if (env.live()) draw(); })
    .catch((e) => { if (env.live()) ui.clear(host).append(note(ui, errorText(e, 'Loading the reconciliation'), { tone: 'warning' }), ui.button('All accounts', { href: '#/ledger/bank' })); });
  const apply = (r) => { if (r) { d = r; if (env.live()) draw(); } };
  const call = (method, path, body, what) => send(ctx, method, `/recs/${encodeURIComponent(recId)}${path}`, body, what).then(apply);

  function draw() {
    const { h } = ui;
    const done = d.rec.status === 'done';
    const s = d.summary;
    const open = d.statement.filter((x) => !x.matched && !x.ignored);
    const ignored = d.statement.filter((x) => x.ignored);
    const lineGroup = (title, list) => {
      if (!list.length) return null;
      const allOn = list.every((l) => l.cleared);
      return ui.listGroup({
        header: `${title} · ${list.filter((l) => l.cleared).length} of ${list.length} ticked`,
        action: done ? null : ui.button(allOn ? 'Untick all' : 'Tick all', { size: 'sm', variant: 'ghost', onClick: once(ui, () => call('post', '/clear', { lineIds: list.map((l) => l.id), cleared: !allOn }, 'Ticking')) }),
        className: 'lg-paylist',
      }, list.map((l) => h('label', { class: 'ios-row lg-tick', role: 'listitem', dataset: { line: String(l.id) } },
        h('input', { type: 'checkbox', checked: l.cleared, disabled: done, 'aria-label': `${l.memo || 'Line'} ${fmt(ui, l.cents)}`, onChange: once(ui, (e) => call('post', '/clear', { lineIds: [l.id], cleared: e.target.checked }, 'Ticking')) }),
        h('span', { class: 'lg-tick-text' },
          h('span', { class: 'lg-tick-title' }, l.memo || 'Entry', l.bankLineId ? ui.badge('matched', 'success') : null),
          h('span', { class: 'lg-tick-sub' }, ui.fmtDate(l.date))),
        h('span', { class: 'lg-tick-amt num' }, fmt(ui, Math.abs(l.cents))))));
    };
    const moneyIn = d.lines.filter((l) => l.cents > 0), moneyOut = d.lines.filter((l) => l.cents < 0);
    const isCard = d.account.type === 'liability';
    put(ui.clear(host),
      h('div', { class: 'lg-report-head' },
        h('h2', null, accountLabel(d.account)),
        h('span', { class: 'lg-muted' }, `Statement ${ui.fmtDate(d.rec.statementDate)}`),
        done ? h('span', { class: 'lg-balanced is-ok' }, ui.icon('check', 16), 'Reconciled') : null),
      summary(ui, [
        { label: 'Statement balance', value: fmt(ui, s.statementCents), onClick: done ? null : () => editRec(ctx, d, apply) },
        { label: 'Cleared in the books', value: fmt(ui, s.clearedCents), hint: `opening ${fmt(ui, s.openingCents)}` },
        { label: 'Difference', value: fmt(ui, s.differenceCents), tone: s.balanced ? 'success' : 'danger', hint: s.balanced ? 'it agrees' : 'tick or record lines' },
      ], { label: 'Where it stands', className: 'lg-kpis' }),
      done ? null : h('div', { class: 'lg-pay-tools' },
        ui.button('Import statement', { size: 'sm', icon: 'upload', onClick: () => importStatement(ctx, d, () => call('post', '/match', {}, 'Matching').then(() => ui.toast('Statement imported and matched', 'success'))) }),
        ui.button('Match again', { size: 'sm', icon: 'redo', onClick: once(ui, async () => { const r = await send(ctx, 'post', `/recs/${encodeURIComponent(recId)}/match`, {}, 'Matching'); ui.toast(`${plural(r.matched || 0, 'line')} matched`, 'success'); apply(r); }) }),
        ui.button('Edit statement', { size: 'sm', variant: 'ghost', onClick: () => editRec(ctx, d, apply) })),
      open.length ? ui.listGroup({ header: `On the statement, not in the books · ${open.length}`, footer: 'Record bank fees, interest and transfers against an account; ignore duplicates.' },
        open.map((x) => ui.listRow({
          icon: x.cents > 0 ? 'download' : 'upload', tone: x.cents > 0 ? 'green' : 'red', multiline: true,
          title: x.description || 'Statement line', subtitle: ui.fmtDate(x.date), value: fmt(ui, x.cents),
          onClick: done ? null : () => recordSheet(ctx, d, x, apply), chevron: !done,
          swipe: done ? [] : [{ label: 'Ignore', icon: 'x', tone: 'neutral', onClick: once(ui, async () => { await send(ctx, 'post', `/bank-lines/${encodeURIComponent(x.id)}/ignore`, { ignored: true }, 'Ignoring'); load(); }) }],
        }))) : null,
      lineGroup(isCard ? 'Payments and credits' : 'Deposits and money in', moneyIn),
      lineGroup(isCard ? 'Charges' : 'Cheques and money out', moneyOut),
      !d.lines.length ? ui.empty({ icon: 'list', title: 'Nothing in the books on this account up to the statement date', compact: true }) : null,
      ignored.length ? ui.listGroup({ header: `Ignored · ${ignored.length}` }, ignored.map((x) => ui.listRow({ icon: 'x', tone: 'gray', title: x.description || 'Statement line', subtitle: ui.fmtDate(x.date), value: fmt(ui, x.cents),
        onClick: done ? null : once(ui, async () => { await send(ctx, 'post', `/bank-lines/${encodeURIComponent(x.id)}/ignore`, { ignored: false }, 'Restoring'); load(); }) }))) : null,
      done
        ? ui.actionBar({ label: 'All accounts', icon: 'chevron-left', href: '#/ledger/bank' }, { label: 'Reopen', icon: 'undo', onClick: once(ui, async () => {
          const why = await ui.promptDialog('Reopen this reconciliation? Only the latest one reopens. Why?', { title: 'Reopen', okLabel: 'Reopen' });
          if (why == null || why.trim().length < 3) return;
          await call('post', '/reopen', { reason: why.trim() }, 'Reopening');
        }) })
        : ui.actionBar({ label: s.balanced ? 'Finish' : `Off by ${fmt(ui, Math.abs(s.differenceCents))}`, icon: 'check', onClick: once(ui, async () => {
          if (!s.balanced) { ui.toast('Tick or record lines until the difference is zero.', 'info', 4000); return; }
          await call('post', '/finish', {}, 'Finishing');
          ui.toast('Reconciled', 'success');
        }), dataset: { primary: 'ledger-rec-finish' } }, { label: 'Cancel', icon: 'x', onClick: once(ui, async () => {
          if (!(await ui.confirmDialog('Cancel this reconciliation? Its ticks are dropped; imported statement lines stay.', { title: 'Cancel reconciliation', okLabel: 'Cancel it' }))) return;
          await send(ctx, 'del', `/recs/${encodeURIComponent(recId)}`, undefined, 'Cancelling');
          ctx.nav('#/ledger/bank');
        }) }));
  }
  load();
}

function editRec(ctx, d, apply) {
  const { ui } = ctx;
  const { h } = ui;
  const date = h('input', { type: 'date', name: 'statementDate', value: d.rec.statementDate });
  const bal = h('input', { type: 'text', name: 'statementBalance', inputmode: 'decimal', value: (d.rec.statementCents / 100).toFixed(2) });
  const save = once(ui, async () => {
    const cents = parseMoney(bal.value);
    if (!date.value || cents == null) { ui.toast('Enter the date and balance.', 'error'); return; }
    apply(await send(ctx, 'patch', `/recs/${encodeURIComponent(d.rec.id)}`, { statementDate: date.value, statementCents: cents }, 'Saving'));
    s.close();
  });
  const s = ui.openSheet({
    title: 'Statement', dialog: true,
    body: h('div', { class: 'form-grid' }, h('label', { class: 'field' }, h('span', null, 'Statement date'), date), h('label', { class: 'field' }, h('span', null, 'Ending balance'), bal)),
    actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button('Save', { variant: 'primary', onClick: save })],
  });
}

/** A statement line the books don't have: post it against an account (fees, interest, a deposit of cheques). */
function recordSheet(ctx, d, x, apply) {
  const { ui } = ctx;
  const { h } = ui;
  get(ctx, '/accounts').then((r) => {
    const accounts = (r.accounts || []).filter((a) => a.active !== false && a.id !== d.account.id);
    const guess = x.cents < 0 ? accounts.find((a) => a.key === 'exp.fees') : accounts.find((a) => a.key === 'undeposited');
    const sel = h('select', { name: 'account', 'aria-label': 'Account' }, h('option', { value: '' }, 'Choose an account'), accountOptions(h, accounts, guess?.id || ''));
    const memo = h('input', { type: 'text', name: 'memo', value: x.description || '', maxlength: 300 });
    const go = once(ui, async () => {
      if (!sel.value) { ui.toast('Choose the account.', 'error'); return; }
      apply(await send(ctx, 'post', `/recs/${encodeURIComponent(d.rec.id)}/record`, { bankLineId: x.id, accountId: sel.value, memo: memo.value.trim() || undefined }, 'Recording'));
      ui.toast('Recorded and ticked', 'success');
      s.close();
    });
    const s = ui.openSheet({
      title: 'Record this line', subtitle: `${ui.fmtDate(x.date)} · ${fmt(ui, x.cents)}`,
      body: h('div', { class: 'stack' },
        h('label', { class: 'field' }, h('span', null, x.cents < 0 ? 'What it was for' : 'Where it came from'), sel),
        h('label', { class: 'field' }, h('span', null, 'Memo'), memo),
        note(ui, x.cents > 0 ? 'A deposit of cheques and cash you received: choose Undeposited funds. A Stripe payout: Stripe clearing.' : 'Bank fees: Bank and card fees. A transfer to savings or a loan payment: that account.', { tone: 'info' })),
      actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button('Record', { variant: 'primary', onClick: go })],
    });
  }).catch((e) => ui.toast(errorText(e, 'Loading the chart'), 'error'));
}

/** Pick a statement file, preview it, import it into the account, then match. */
async function importStatement(ctx, d, after) {
  const { ui } = ctx;
  const { h } = ui;
  const file = await ui.pickFile(STATEMENT_TYPES);
  if (!file) return;
  if (file.size > MAX_FILE) { ui.toast('That file is over 10 MB. Export one statement period.', 'error', 5000); return; }
  let lines;
  try {
    const buf = await file.arrayBuffer();
    const text = /\.(ofx|qfx|qbo)$/i.test(file.name) ? new TextDecoder().decode(buf) : null;
    lines = statementLines(text != null ? { text } : { rows: await rowsFromBuffer(buf) });
  } catch (e) { ui.toast(e.message || 'That file could not be read.', 'error', 6000); return; }
  let flip = false;
  const flipBox = h('input', { type: 'checkbox', name: 'flip', onChange: (e) => { flip = e.target.checked; drawTotals(); } });
  const totals = h('div');
  const drawTotals = () => {
    const t = statementTotals(flip ? lines.map((l) => ({ ...l, cents: -l.cents })) : lines);
    ui.clear(totals).append(summary(ui, [
      { label: 'Lines', value: String(t.count), hint: t.from ? `${ui.fmtDate(t.from)} to ${ui.fmtDate(t.to)}` : null },
      { label: d.account.type === 'liability' ? 'Payments in' : 'Money in', value: fmt(ui, t.inCents) },
      { label: d.account.type === 'liability' ? 'Charges out' : 'Money out', value: fmt(ui, t.outCents) },
    ], { label: `Preview of ${file.name}` }));
  };
  drawTotals();
  const go = once(ui, async () => {
    const body = { lines: (flip ? lines.map((l) => ({ ...l, cents: -l.cents })) : lines).map((l) => ({ date: l.date, cents: l.cents, description: l.description || '', ref: l.ref || null })) };
    const r = await send(ctx, 'post', `/bank/${encodeURIComponent(d.account.id)}/import`, body, 'Importing the statement');
    ui.toast(`${plural(r.added, 'line')} added${r.skipped ? `, ${r.skipped} already there` : ''}`, 'success');
    s.close();
    await after();
  });
  const s = ui.openSheet({
    title: 'Import statement', subtitle: file.name, wide: true,
    body: h('div', { class: 'stack' }, totals,
      h('label', { class: 'lg-all' }, flipBox, d.account.type === 'liability' ? 'Charges show as positive in this file (flip the signs)' : 'Money out shows as positive in this file (flip the signs)'),
      note(ui, 'Lines already imported are skipped, so importing the same file twice is safe. Nothing posts until you record a line.', { tone: 'info' })),
    actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button(`Import ${plural(lines.length, 'line')}`, { variant: 'primary', onClick: go })],
  });
}

// ---- sales tax returns --------------------------------------------------------------------------------

export function taxTab(body, ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  if (!env.status.enabled) { body.append(notOnYet(ctx)); return; }
  const host = h('div', null, loadingRow(ui));
  body.append(host);
  Promise.all([get(ctx, '/tax'), get(ctx, '/bank')]).then(([t, bank]) => {
    if (!env.live()) return;
    drawTax(host, ctx, env, t, bank.accounts || []);
  }).catch((e) => { if (env.live()) ui.clear(host).append(note(ui, errorText(e, 'Loading tax returns'), { tone: 'warning' })); });
}

function drawTax(host, ctx, env, t, accounts) {
  const { ui } = ctx;
  const { h } = ui;
  const kinds = t.kinds.filter((k) => k.used || k.id === 'gst' || k.owingCents);
  const periods = taxPeriods(ui.today(), env.status.fiscalYearStart || '01-01');
  const st = { kind: kinds[0]?.id || 'gst', from: periods[1].from, to: periods[1].to };
  const kindSel = h('select', { class: 'mx-inline', name: 'kind', 'aria-label': 'Return', onChange: (e) => { st.kind = e.target.value; preview(); } },
    kinds.map((k) => h('option', { value: k.id, selected: k.id === st.kind }, k.label)));
  const fromIn = dateInput(ui, 'from', st.from, 'From', (v) => { st.from = v; preview(); });
  const toIn = dateInput(ui, 'to', st.to, 'To', (v) => { st.to = v; preview(); });
  const presets = h('div', { class: 'lg-pay-tools' }, periods.map((p) => ui.button(p.label, { size: 'sm', variant: 'ghost', onClick: () => { st.from = p.from; st.to = p.to; fromIn.value = p.from; toIn.value = p.to; preview(); } })));
  const out = h('div');
  let seq = 0;
  async function preview() {
    const mine = ++seq;
    if (!st.from || !st.to) return;
    if (st.from > st.to) { ui.clear(out).append(note(ui, 'The From date is after the To date.', { tone: 'warning' })); return; }
    ui.clear(out).append(loadingRow(ui));
    try {
      const r = await get(ctx, `/tax/preview?kind=${st.kind}&from=${st.from}&to=${st.to}`);
      if (mine !== seq || !env.live()) return;
      drawPreview(r);
    } catch (e) { if (mine === seq && env.live()) ui.clear(out).append(note(ui, errorText(e, 'Working out the return'), { tone: 'warning' })); }
  }
  function drawPreview(r) {
    const filedOn = h('input', { type: 'date', name: 'filedOn', value: ui.today() });
    const ref = h('input', { type: 'text', name: 'reference', maxlength: 100, placeholder: 'From CRA or the province', autocomplete: 'off' });
    const lock = h('input', { type: 'checkbox', name: 'lockBooks', checked: true });
    const canFile = st.to < ui.today();
    const file = once(ui, async () => {
      if (!canFile) { ui.toast('File a return once its period has ended.', 'info'); return; }
      if (!(await ui.confirmDialog(`Record the ${r.label} return for ${ui.fmtDate(r.from)} to ${ui.fmtDate(r.to)}: ${r.netCents < 0 ? `refund of ${fmt(ui, -r.netCents)}` : `${fmt(ui, r.netCents)} to pay`}? It posts to the ledger${lock.checked ? ` and closes the books through ${ui.fmtDate(r.to)}` : ''}.`, { title: 'File return', okLabel: 'Record it', danger: false }))) return;
      const res = await send(ctx, 'post', '/tax/returns', { kind: st.kind, from: st.from, to: st.to, filedOn: filedOn.value || undefined, reference: ref.value.trim() || undefined, lockBooks: lock.checked }, 'Recording the return');
      ui.toast(`${r.label} return recorded${res.booksThrough ? `; books closed through ${ui.fmtDate(res.booksThrough)}` : ''}`, 'success', 4000);
      env.redraw();
    });
    put(ui.clear(out),
      h('div', { class: 'table-wrap lg-table' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, r.kind === 'gst' ? 'Line' : ''), h('th', { scope: 'col' }, r.label), h('th', { class: 'right', scope: 'col' }, 'Amount'))),
        h('tbody', null, r.lines.map((l, i) => h('tr', { class: i === r.lines.length - 1 ? 'lg-grand' : 'lg-row' }, h('td', null, l.line), h('td', null, l.label), h('td', { class: ['right', 'num', l.cents < 0 ? 'lg-neg' : null] }, fmt(ui, l.cents))))))),
      r.earlierCents ? note(ui, `Includes ${fmt(ui, r.earlierCents)} from before ${ui.fmtDate(r.from)} that no return has taken yet (a late entry, or the first return). This return picks it up.`, { tone: 'warning' }) : null,
      ui.listGroup({ header: 'Filing', footer: 'Fishtape works the return out and records it. File it yourself (CRA My Business Account or NETFILE; the province’s site for PST) and type the confirmation number here.' },
        ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Filed on', accessory: filedOn }),
        ui.listRow({ icon: 'edit', tone: 'gray', title: 'Confirmation number', accessory: ref }),
        ui.listRow({ icon: 'lock', tone: 'orange', title: `Close the books through ${ui.fmtDate(r.to)}`, subtitle: 'Nothing in the period can change after it is filed', accessory: lock })),
      ui.button(canFile ? 'File this return' : 'The period has not ended', { variant: 'primary', icon: 'check', disabled: !canFile, onClick: file }));
  }
  const owing = t.kinds.filter((k) => k.owingCents);
  put(ui.clear(host),
    owing.length ? summary(ui, owing.map((k) => ({ label: `${k.label} filed, not paid`, value: fmt(ui, k.owingCents), tone: k.owingCents > 0 ? 'warning' : 'success', hint: k.owingCents < 0 ? 'refund due' : `to ${k.agency}` })), { label: 'Owing on filed returns' }) : null,
    card(ui, { header: 'New return' },
      ui.listGroup({},
        ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Return', accessory: kindSel }),
        ui.listRow({ icon: 'calendar', tone: 'gray', title: 'From', accessory: fromIn }),
        ui.listRow({ icon: 'calendar', tone: 'gray', title: 'To', accessory: toIn })),
      presets,
      out),
    t.returns.length ? ui.listGroup({ header: `Filed · ${t.returns.length}`, footer: 'Tap a return to record its payment, print it, or undo the latest one.' },
      t.returns.map((r) => ui.listRow({
        icon: 'file-text', tone: r.paidOn || !r.netCents ? 'green' : 'orange', multiline: true,
        title: `${r.label} · ${ui.fmtDate(r.from)} to ${ui.fmtDate(r.to)}`,
        subtitle: [`Filed ${ui.fmtDate(r.filedOn)}`, r.reference ? `#${r.reference}` : null, r.paidOn ? `${r.netCents < 0 ? 'refund received' : 'paid'} ${ui.fmtDate(r.paidOn)}` : r.netCents ? 'not paid' : null].filter(Boolean).join(' · '),
        value: fmt(ui, r.netCents), onClick: () => returnSheet(ctx, env, r, t.returns, accounts), dataset: { taxReturn: r.id },
      }))) : null);
  preview();
}

function returnSheet(ctx, env, r, all, accounts) {
  const { ui } = ctx;
  const { h } = ui;
  const latest = !all.some((x) => x.kind === r.kind && x.from > r.from);
  const date = h('input', { type: 'date', name: 'paidOn', value: ui.today() });
  const acct = h('select', { name: 'payFrom', 'aria-label': 'Paid from' }, accountOptions(h, accounts, defaultBank(accounts)?.id || '', BANKISH));
  const pay = once(ui, async () => {
    await send(ctx, 'post', `/tax/returns/${encodeURIComponent(r.id)}/pay`, { date: date.value || ui.today(), accountId: acct.value }, 'Recording the payment');
    ui.toast(r.netCents < 0 ? 'Refund recorded' : 'Payment recorded', 'success');
    s.close(); env.redraw();
  });
  const undo = once(ui, async () => {
    const why = await ui.promptDialog('Undo this return? Its ledger entries are reversed (the books lock stays where it is). Why?', { title: 'Undo return', okLabel: 'Undo' });
    if (why == null || why.trim().length < 3) return;
    await send(ctx, 'post', `/tax/returns/${encodeURIComponent(r.id)}/undo`, { reason: why.trim() }, 'Undoing');
    ui.toast('Return undone', 'success');
    s.close(); env.redraw();
  });
  const company = ctx.store.settings()?.company || {};
  const printIt = () => printAlone(ui, h('div', { class: 'doc-sheet' },
    h('div', { class: 'doc-top' }, h('div', { class: 'doc-brand' }, company.name || ''),
      h('div', { class: 'doc-title' }, h('div', { class: 'doc-kind' }, `${r.label} return`), h('div', { class: 'doc-small' }, `${r.from} to ${r.to}`))),
    h('table', { class: 'doc-lines' }, h('tbody', null, (r.figures?.lines || []).map((l) => h('tr', null, h('td', null, l.line), h('td', null, l.label), h('td', { class: 'right' }, ui.fmtMoney(l.cents)))))),
    h('p', { class: 'doc-small' }, [`Filed ${r.filedOn}`, r.reference ? `confirmation ${r.reference}` : null, r.paidOn ? `paid ${r.paidOn}` : null].filter(Boolean).join(' · '))));
  const s = ui.openSheet({
    title: `${r.label} return`, subtitle: `${ui.fmtDate(r.from)} to ${ui.fmtDate(r.to)}`, wide: true,
    body: h('div', { class: 'stack' },
      ui.listGroup({}, (r.figures?.lines || []).map((l) => ui.listRow({ title: [l.line, l.label].filter(Boolean).join(' · '), value: fmt(ui, l.cents), chevron: false }))),
      !r.paidOn && r.netCents ? ui.listGroup({ header: r.netCents < 0 ? 'Refund received' : 'Payment' },
        ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Date', accessory: date }),
        ui.listRow({ icon: 'dollar-sign', tone: 'green', title: r.netCents < 0 ? 'Into' : 'Paid from', accessory: acct })) : null),
    actions: [
      latest ? ui.button('Undo', { variant: 'danger', icon: 'undo', onClick: undo }) : null,
      h('span', { class: 'grow' }),
      ui.button('Print', { icon: 'printer', onClick: printIt }),
      !r.paidOn && r.netCents ? ui.button(r.netCents < 0 ? 'Record refund' : 'Record payment', { variant: 'primary', icon: 'check', onClick: pay }) : null],
  });
}

// ---- year end -----------------------------------------------------------------------------------------

/** Setup → Year end: close a finished fiscal year, reopen the latest close. */
export function yearEndBlock(ctx, env) {
  const { ui } = ctx;
  const { h } = ui;
  const out = h('div', null, loadingRow(ui));
  get(ctx, '/yearend').then(async (y) => {
    if (!env.live()) return;
    const live = (y.closes || []).filter((c) => !c.reversedBy);
    const latest = live[0] || null;
    const open = (y.ends || []).filter((d) => !live.some((c) => c.date === d) && (!latest || d > latest.date));
    const next = open.length ? open[open.length - 1] : null; // the oldest year not closed, after the latest close
    let pv = null;
    if (next) { try { pv = await get(ctx, `/yearend/preview?through=${next}`); } catch { pv = null; } }
    if (!env.live()) return;
    const lock = h('input', { type: 'checkbox', name: 'lockBooks', checked: true });
    const close = once(ui, async () => {
      if (!(await ui.confirmDialog(`Close the year ending ${ui.fmtDate(next)}? ${pv ? `Its ${pv.netCents < 0 ? 'loss' : 'profit'} of ${fmt(ui, Math.abs(pv.netCents))} moves to retained earnings, dated ${ui.fmtDate(next)}.` : ''}${lock.checked ? ' The books close through that day.' : ''}`, { title: 'Year-end close', okLabel: 'Close the year', danger: false }))) return;
      await send(ctx, 'post', '/yearend', { through: next, lockBooks: lock.checked }, 'Closing the year');
      ui.toast('Year closed', 'success');
      env.redraw();
    });
    const reopen = (c) => once(ui, async () => {
      const why = await ui.promptDialog(`Reopen the year ending ${ui.fmtDate(c.date)}? The closing entry is reversed on the same day (the books lock stays). Why? (at least 10 characters)`, { title: 'Reopen the year', okLabel: 'Reopen' });
      if (why == null) return;
      if (why.trim().length < 10) { ui.toast('Say why in a few more words.', 'error'); return; }
      await send(ctx, 'post', `/yearend/${encodeURIComponent(c.id)}/reopen`, { reason: why.trim() }, 'Reopening');
      ui.toast('Year reopened', 'success');
      env.redraw();
    });
    put(ui.clear(out),
      ui.listGroup({ header: 'Year end', footer: 'Closing moves the year’s income and expenses into retained earnings. The year’s profit and loss still shows them; the balance sheet starts the new year clean.' },
        next ? ui.listRow({ icon: 'calendar', tone: 'blue', title: `Year ending ${ui.fmtDate(next)}`, subtitle: pv ? `${pv.netCents < 0 ? 'Loss' : 'Profit'} to close: ${fmt(ui, Math.abs(pv.netCents))}` : null, chevron: false }) : null,
        next ? ui.listRow({ icon: 'lock', tone: 'orange', title: 'Also close the books through that day', accessory: lock }) : null,
        next ? ui.listRow({ icon: 'check', tone: 'green', title: 'Close the year', onClick: close }) : ui.listRow({ icon: 'check', tone: 'gray', title: latest ? `Closed through ${ui.fmtDate(latest.date)}` : 'No finished fiscal year to close yet', chevron: false }),
        live.map((c, i) => ui.listRow({ icon: 'book', tone: 'gray', title: `Closed ${ui.fmtDate(c.date)}`, subtitle: [c.by, c.netCents < 0 ? `loss ${fmt(ui, -c.netCents)}` : `profit ${fmt(ui, c.netCents)}`].filter(Boolean).join(' · '), value: i === 0 ? 'Reopen' : null, onClick: i === 0 ? reopen(c) : null }))));
  }).catch((e) => { if (env.live()) ui.clear(out).append(note(ui, errorText(e, 'Loading the year end'), { tone: 'warning' })); });
  return out;
}


