// Purchasing (#/purchasing): supplier bills and paid receipts (with a photo or PDF of the bill),
// supplier refunds as negative receipts, suppliers, and purchase orders, including POs made from
// the crew's material requests (modules/materials.js calls purchaseOrderSheet). Office only (the
// `invoices` permission): field crews never receive these records, so they never see a cost.
// Works with or without QuickBooks; when it is connected the sync sends bills, receipts and POs
// (docs/integrations/quickbooks.md 4.10), and a bill that doesn't add up waits until it does.
import {
  BILL_KINDS, KIND_LABEL, BILL_STATUS_LABEL, PO_STATUS_LABEL, PAID_WITH, PAID_WITH_LABEL, COST_TYPES, COST_TYPE_LABEL, TAX_IDS,
  RECEIPT_MAX_CHARS, RECEIPT_PHOTO_BYTES, MAX_LINES,
  vendorName, vendorActive, vendorChoices, vendorProblems, dueFromTerms,
  lineAmountCents, billTotals, isRefund, withSign, billStatusOf, billOutstanding, billProblems, suggestTaxes, newBill, enteredStatus,
  switchKind, newBillLine, editLine, receiptType, receiptProblem, purchasingAllowed,
  poLineCents, poTotalCents, poOpen, newPurchaseOrder, poProblems, poText, poBilled, billFromPo, orderableRequest, ordersFromRequests,
  purchasingSummary, billMatches, nextPoNumber, parsePoNumber, poLineLocked, removePoLine, requestAfterPoCancel,
  recordEditor, recordTooBig, tooBigMessage, blankBill, blankPurchaseOrder,
  billLineWarnings, openReceiptLines, receiveLines, committedByJob, supplierCreditFrom,
} from '../lib/purchasing.js';
import { moneyFormatter } from '../lib/money.js';
import { TAX_USES, TAX_USE_LABEL, billLineTaxUse, billLineCosts, RESALE_RST_MESSAGE } from '../lib/rst.js';
import { priceVariances } from '../lib/costing.js';
import { activeCostCodes, costCodeLabel } from '../lib/cost-codes.js';
import { isLocked, locksFrom, zoneFor, REVERSAL_ACTION } from '../lib/closing.js';
import { applyMove } from './inventory.js';
import { PROVINCES } from '../lib/tax.js';
import { pickItems } from '../lib/doc-view.js';
import { downscaleImage } from '../lib/safety-capture.js';
import { requestName, qtyText } from '../lib/materials.js';
import { qboBadge, allowedFor, qboStatusCache, billPaidBy } from '../lib/qbo-ui.js';
import { jobFocus, onJobFocus, rankJobs, focusFilter } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { rankByUse } from '../lib/usage-rank.js';
import { supplierMailSection, openEmailSheet, openAddressSheet } from '../lib/supplier-mail-ui.js';

// A shopping cart (icons.js has none).
const CART = '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.6 12.1a1 1 0 001 .9h9.7a1 1 0 001-.8L21 7H6"/>';

export default {
  id: 'purchasing',
  title: 'Purchasing',
  icon: CART,
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    ensureStyles();
    const [section, id] = ctx.params;
    if (section === 'bills' && id === 'new') { createBill(ctx); return; }
    if (section === 'bills' && id) return renderBill(root, ctx, id);
    if (section === 'vendors' && id) return renderVendor(root, ctx, id);
    if (section === 'vendors') return renderVendors(root, ctx);
    if (section === 'orders' && id === 'new') { createOrder(ctx); return; }
    if (section === 'orders' && id) return renderOrder(root, ctx, id);
    if (section === 'orders') return renderOrders(root, ctx);
    return renderBills(root, ctx);
  },
};

/**
 * The module's stylesheet. index.html links it; this covers an index.html cached before it did
 * (same origin, so the CSP and the service worker treat it alike).
 */
export function ensureStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/purchasing.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/purchasing.css';
  document.head.append(link);
}

/** Can this person use purchasing here (role, Settings → Modules switch and plan)? */
export function canPurchase(ctx) {
  const { store, auth, app } = ctx;
  return purchasingAllowed({ canInvoices: auth.can('invoices'), settings: store.settings(), entitlements: auth.synced ? app?.session?.me?.entitlements || null : null });
}

// ---------- shared ----------

const vendorMap = (store) => new Map(store.list('vendors').map((v) => [v.id, v]));
const jobMap = (store) => new Map(store.list('jobs').map((j) => [j.id, j]));
const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
// Job pickers: most-used jobs first (lib/job-focus.js), the rest newest number first.
const sortedJobs = (store) => rankJobs(store.list('jobs').sort((a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true })));
const kindLabel = (b) => (isRefund(b) ? 'Refund' : b.kind === 'receipt' ? 'Receipt' : 'Bill');
const statusBadge = (ui, st, labels) => ui.badge(labels[st] || st, ui.STATUS_TONE[st] || 'neutral');
const billLabel = (b, vendors) => [vendorName(vendors.get(b.vendorId)), b.number].filter(Boolean).join(' ') || 'Bill';
const strip = ({ id, createdAt, updatedAt, ...rest }) => { void id; void createdAt; void updatedAt; return rest; };

/** A money <input> that may be blank (null). */
function moneyInput(ui, { name, value, label, onValue, placeholder = '', readonly = false }) {
  const input = ui.h('input', { class: 'input num', name, type: 'number', step: '0.01', inputmode: 'decimal', placeholder, readonly,
    value: value == null ? '' : ui.centsToInput(value), 'aria-label': label });
  input.addEventListener('input', () => onValue(input.value.trim() === '' ? null : ui.parseMoney(input.value)));
  return input;
}

/** Add or edit a supplier in a side sheet. Calls onSaved(record). */
export function vendorSheet(ctx, vendor, onSaved) {
  const { store, ui } = ctx;
  const v = vendor || {};
  ensureStyles();
  ui.formSheet({
    title: vendor ? `Edit ${vendorName(vendor)}` : 'New supplier',
    submitLabel: vendor ? 'Save' : 'Add supplier',
    fields: vendorFields(v),
    onSubmit: (vals) => {
      const rec = cleanVendor({ ...v, ...vals });
      const problems = vendorProblems(rec, store.list('vendors'));
      if (problems.length) { ui.toast(problems[0], 'error', 4000); return false; }
      const saved = vendor ? store.update('vendors', vendor.id, strip(rec), { summary: rec.name }) : store.add('vendors', rec);
      ui.toast(vendor ? 'Supplier saved' : `${saved.name} added`, 'success');
      onSaved?.(saved);
    },
  });
}

function vendorFields(v) {
  return [
    { label: 'Name', name: 'name', value: v.name || '', required: true, placeholder: 'e.g. Nedco Winnipeg' },
    { label: 'Company name', name: 'companyName', value: v.companyName || '' },
    { label: 'Email', name: 'email', type: 'email', value: v.email || '' },
    { label: 'Phone', name: 'phone', type: 'tel', value: v.phone || '' },
    { label: 'Address', name: 'address', type: 'textarea', rows: 2, value: v.address || '', span: true },
    { label: 'Your account number', name: 'accountNumber', value: v.accountNumber || '', hint: 'Your account with this supplier' },
    { label: 'Terms', name: 'terms', value: v.terms || '', placeholder: 'Net 30', hint: '"Net 30" sets a bill’s due date' },
    { label: 'Subcontractor on the T5018 slip', name: 't5018', type: 'checkbox', value: Boolean(v.t5018), span: true },
    { label: 'Electrical or mechanical subtrade whose work you resell (their bills are resale, no RST cost)', name: 'meSubtrade', type: 'checkbox', value: Boolean(v.meSubtrade), span: true },
    { label: 'Active', name: 'active', type: 'checkbox', value: v.active !== false, span: true },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 3, value: v.notes || '', span: true },
  ];
}

function cleanVendor(v) {
  const out = { ...v };
  for (const k of ['name', 'companyName', 'email', 'phone', 'address', 'accountNumber', 'terms', 'notes']) out[k] = String(out[k] ?? '').trim();
  out.name = out.name.slice(0, 100); out.companyName = out.companyName.slice(0, 100);
  out.t5018 = Boolean(out.t5018);
  out.meSubtrade = Boolean(out.meSubtrade);
  out.active = out.active !== false;
  return out;
}

/** <select> of suppliers with "New supplier…" at the end; onPick(vendorId) after a pick or an add. */
function vendorSelect(ctx, { value, onPick, name = 'vendorId', disabled = false }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const sel = h('select', { name, disabled, 'aria-label': 'Supplier' });
  const fill = (cur) => {
    ui.clear(sel).append(h('option', { value: '' }, '— pick a supplier —'),
      // Suppliers this person files bills and orders with most come first.
      ...rankByUse('vendors', vendorChoices(store.list('vendors'), cur)).map((v) => h('option', { value: v.id, selected: v.id === cur }, vendorName(v) + (vendorActive(v) ? '' : ' (inactive)'))),
      h('option', { value: '__new' }, 'New supplier…'));
    sel.value = cur || '';
  };
  fill(value);
  sel.addEventListener('change', () => {
    if (sel.value !== '__new') { onPick(sel.value || null); return; }
    const prev = value;
    sel.value = prev || '';
    vendorSheet(ctx, null, (v) => { value = v.id; fill(v.id); onPick(v.id); });
  });
  return sel;
}

// ---------- bills and receipts: list ----------

const BILL_TABS = [
  { id: 'all', label: 'All' }, { id: 'open', label: 'To pay' }, { id: 'overdue', label: 'Overdue' },
  { id: 'receipt', label: 'Receipts' }, { id: 'draft', label: 'Drafts' }, { id: 'paid', label: 'Paid' }, { id: 'void', label: 'Void' },
];
function inBillTab(tab, b, today) {
  const st = billStatusOf(b, today);
  if (tab === 'all') return true;
  if (tab === 'open') return billOutstanding(b);
  if (tab === 'overdue') return st === 'overdue';
  if (tab === 'receipt') return b.kind === 'receipt' && b.status !== 'void';
  return b.status === tab;
}

/**
 * Purchasing home (#/purchasing): what is owed on top (a status card), Purchase orders and Suppliers
 * as rows, then search, a filter row and the bills and receipts as an inset list. "New bill" is the
 * action bar; a new receipt is its small secondary button.
 */
function renderBills(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  let tab = BILL_TABS.some((t) => t.id === query.tab) ? query.tab : 'all';
  // Opens on the "Working on" job (lib/job-focus.js); "Show all" lifts it until the focus changes.
  let showAll = false;
  const listJob = () => (showAll ? '' : jobFocus(store, auth));
  let q = '';
  const host = h('div');
  const listHost = h('div');
  const money = moneyFormatter(store.settings());
  // Made once: it asks the server, so it must not reload on every store change.
  const emailHost = supplierMailSection(ctx);

  const draw = () => {
    ui.clear(host);
    const today = ui.today();
    const all = store.list('bills', focusFilter(listJob()), { omit: ['receipt'] });
    const sum = purchasingSummary(all, today);
    const counts = Object.fromEntries(BILL_TABS.map((t) => [t.id, all.filter((b) => inBillTab(t.id, b, today)).length]));
    const openOrders = store.count('purchaseOrders', (p) => poOpen(p));
    const vendors = store.count('vendors', (v) => vendorActive(v));
    host.append(...[
      focusNote(ctx, listJob(), () => { showAll = true; draw(); }),
      ui.statusCard({
        tone: sum.overdue ? 'warning' : 'neutral', icon: sum.overdue ? 'alert' : 'dollar', eyebrow: 'To pay', label: 'To pay',
        title: money(sum.toPayCents, { whole: true }),
        meta: [`${sum.toPay} bill${sum.toPay === 1 ? '' : 's'}`, sum.overdue ? `${money(sum.overdueCents, { whole: true })} overdue (${sum.overdue})` : 'none overdue',
          `${money(sum.monthCents, { whole: true })} spent this month`].join(' · '),
        action: sum.overdue && tab !== 'overdue' ? ui.button('Show overdue', { icon: 'alert', onClick: () => { tab = 'overdue'; draw(); } }) : null,
        dataset: { puToPay: String(sum.toPayCents) },
      }),
      ui.listGroup({ className: 'pu-sections' },
        ctx.on('parts') ? ui.listRow({ icon: 'box', tone: 'blue', title: 'Parts & prices', subtitle: 'Drop in any supplier’s invoice, see what each part cost', href: '#/parts' }) : null,
        ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Purchase orders', value: openOrders ? `${openOrders} open` : null, href: '#/purchasing/orders' }),
        ui.listRow({ icon: 'users', tone: 'purple', title: 'Suppliers', value: vendors ? String(vendors) : null, href: '#/purchasing/vendors' })),
      // Supplier invoices that came in by email and need a job, and the company's address for them.
      emailHost,
      h('div', { class: 'pu-filter' }, ui.tabs(BILL_TABS.map((t) => ({ id: t.id, label: counts[t.id] ? `${t.label} ${counts[t.id]}` : t.label })), tab, (t) => { tab = t; draw(); })),
      listHost,
    ].filter(Boolean));
    drawList();

    function drawList() {
      const vmap = vendorMap(store), jobs = jobMap(store);
      const rows = all.filter((b) => inBillTab(tab, b, today) && billMatches(b, q, { vendors: vmap, jobs }))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt).localeCompare(String(a.createdAt)));
      ui.clear(listHost);
      if (!rows.length) {
        listHost.append(ui.empty({ icon: CART, compact: Boolean(all.length), title: all.length ? (q ? 'No bills match' : 'Nothing here') : 'No bills or receipts yet',
          text: all.length ? 'Try another filter, a supplier, a number or a job.' : 'Enter supplier bills to pay later, and receipts for what was paid on the spot. Snap a photo of each one.',
          action: all.length ? null : ui.button('New bill', { variant: 'primary', icon: 'plus', href: '#/purchasing/bills/new' }) }));
        return;
      }
      listHost.append(ui.listGroup({ header: `${rows.length} ${rows.length === 1 ? 'bill or receipt' : 'bills and receipts'}`, className: 'pu-bills' }, rows.map((b) => {
        const st = billStatusOf(b, today);
        const t = billTotals(b);
        const job = b.jobId ? jobs.get(b.jobId) : null;
        const refund = isRefund(b);
        return ui.listRow({
          icon: refund ? 'undo' : b.kind === 'receipt' ? 'receipt' : 'file-text', tone: st === 'overdue' ? 'red' : refund ? 'purple' : b.kind === 'receipt' ? 'teal' : 'blue',
          title: vendorName(vmap.get(b.vendorId)) || 'No supplier yet',
          subtitle: [kindLabel(b), b.number, job?.number, b.kind === 'bill' && b.dueDate && billOutstanding(b) ? `due ${ui.fmtDate(b.dueDate, { month: 'short', day: 'numeric' })}` : ui.fmtDate(b.date, { month: 'short', day: 'numeric' })].filter(Boolean).join(' · '),
          value: money(t.totalCents),
          badge: h('span', { class: 'pu-status' }, statusBadge(ui, st, BILL_STATUS_LABEL), t.mismatch ? ui.badge("Doesn't add up", 'warning') : null, qboBadge(ctx, 'bills', b.id, { record: b })),
          href: '#/purchasing/bills/' + b.id, dataset: { bill: b.id },
        });
      })));
    }
    drawListRef = drawList;
  };
  let drawListRef = () => {};

  root.append(ui.page({
    title: 'Purchasing', subtitle: 'Supplier bills, receipts and purchase orders', className: 'is-reading pu-page',
    search: ui.searchField({ placeholder: 'Supplier, number, job', label: 'Search bills and receipts', onInput: (v) => { q = v; drawListRef(); } }),
  }, host,
  ui.actionBar({ label: 'New bill', icon: 'plus', href: '#/purchasing/bills/new' }, { label: '', icon: 'receipt', title: 'New receipt', href: '#/purchasing/bills/new?kind=receipt' })));
  draw();
  // Settings → Supplier invoices by email lands here with the address open.
  if (query.supplierMail === 'address') openAddressSheet(ctx);
  const offs = ['bills', 'vendors', 'purchaseOrders'].map((c) => store.on(c, draw));
  offs.push(onJobFocus(() => { showAll = false; draw(); }));
  return () => offs.forEach((f) => f());
}

function createBill(ctx) {
  const { store, ui, query, auth } = ctx;
  const kind = query.kind === 'receipt' ? 'receipt' : 'bill';
  const po = query.poId ? store.get('purchaseOrders', query.poId) : null;
  const rec = po
    ? billFromPo(po, { bills: store.list('bills', null, { omit: ['receipt'] }), settings: store.settings(), today: ui.today() })
    : newBill({ kind, settings: store.settings(), today: ui.today(), vendorId: query.vendorId || null, jobId: query.jobId || jobFocus(store, auth) || null });
  if (!po && rec.vendorId && rec.kind === 'bill') rec.dueDate = dueFromTerms(store.get('vendors', rec.vendorId)?.terms, rec.date) || rec.dueDate;
  const created = store.add('bills', rec);
  // fresh: backing out before filling anything in deletes it again (renderBill).
  location.replace('#/purchasing/bills/' + created.id + (po ? '' : '?fresh=1'));
}

/** A shared "too big to sync" toast, at most every few seconds while the user keeps typing. */
function tooBigToast(ui, coll) {
  let last = 0;
  return () => { if (Date.now() - last > 8000) { last = Date.now(); ui.toast(tooBigMessage(coll), 'error', 6000); } };
}

// ---------- bills and receipts: one ----------

function renderBill(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const found = store.get('bills', id);
  if (!found) {
    root.append(ui.page({ title: 'Bill not found', back: { href: '#/purchasing', label: 'Purchasing' } }, ui.empty({ icon: CART, title: 'This bill no longer exists', action: ui.button('Purchasing', { href: '#/purchasing' }) })));
    return;
  }
  const doc = found;
  doc.lines = Array.isArray(doc.lines) ? doc.lines : [];
  doc.taxes = Array.isArray(doc.taxes) ? doc.taxes : [];
  const money = moneyFormatter(store.settings());
  let refund = isRefund(doc);
  const sign = () => ((doc.kind === 'receipt' && refund) || doc.reversesId ? -1 : 1);
  // A bill posted in a closed period is read-only (Books → Closing date): it changes by a supplier credit.
  const locked = () => isLocked(locksFrom(store.settings(), store.list('payrollRuns')), 'bills', doc, { zone: zoneFor(store.settings().company?.province) });
  const readOnly = () => doc.status === 'void' || locked();
  // Saves only the fields typed into; status and kind go through setStatus and the kind switch, and
  // a status that changes elsewhere (QuickBooks marks it paid, another office user voids it) is
  // taken in here rather than written back over.
  let wasReadOnly = readOnly();
  const ed = recordEditor(store, 'bills', id, doc, {
    summary: () => billLabel(doc, vendorMap(store)),
    onTooBig: tooBigToast(ui, 'bills'),
    onPulled: (fields) => {
      if (fields.includes('kind') || readOnly() !== wasReadOnly) drawAll();
      else { drawTitle(); drawStatus(); }
    },
    onRemoved: () => { ui.toast('This bill was deleted on another device', 'info', 4000); nav('#/purchasing'); },
  });
  const changed = (...fields) => { ed.touch(...fields); drawTotals(); drawStatus(); };
  const title = () => (doc.number ? `${kindLabel(doc)} ${doc.number}` : `New ${kindLabel(doc).toLowerCase()}`);
  const drawTitle = () => { const t = root.querySelector('.page-head h1'); if (t) t.textContent = title(); };

  // ---- header ----
  const headerHost = h('div');
  const drawHeader = () => {
    const jobs = sortedJobs(store);
    const field = (label, control, span) => h('label', { class: ['field', span ? 'span-2' : null] }, h('span', null, label), control);
    // Each control saves the field it is named for.
    const input = (name, type, value, onVal, extra = {}) => {
      const el = h('input', { name, type, value: value ?? '', readonly: readOnly(), ...extra });
      el.addEventListener(type === 'date' ? 'change' : 'input', () => { onVal(el.value); changed(name); });
      return el;
    };
    const select = (name, value, options, onVal) => {
      const el = h('select', { name, disabled: readOnly() }, options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value ?? '') }, o.label)));
      el.addEventListener('change', () => { onVal(el.value); changed(name); });
      return el;
    };
    // The kind switch saves at once, on its own (it sets the status too).
    const kind = h('select', { name: 'kind', disabled: readOnly() }, BILL_KINDS.map((k) => h('option', { value: k, selected: k === doc.kind }, KIND_LABEL[k])));
    kind.addEventListener('change', () => {
      const patch = switchKind(doc, kind.value);
      if (!Object.keys(patch).length) return;
      ed.write(patch, { summary: `${billLabel(doc, vendorMap(store))} → ${doc.kind === 'receipt' ? 'bill' : 'receipt'}` });
      if (doc.kind !== 'receipt') refund = false;
      drawAll();
    });
    const vendor = vendorSelect(ctx, { value: doc.vendorId, disabled: readOnly(), onPick: (v) => {
      doc.vendorId = v;
      const due = doc.kind === 'bill' && doc.status === 'draft' ? dueFromTerms(store.get('vendors', v)?.terms, doc.date) : null;
      if (due) doc.dueDate = due;
      drawHeader();
      changed('vendorId', 'dueDate');
    } });
    // QuickBooks links a bill only to its own supplier's orders.
    const pos = store.list('purchaseOrders').filter((p) => p.id === doc.purchaseOrderId || (p.status !== 'cancelled' && (!doc.vendorId || p.vendorId === doc.vendorId)));
    const total = moneyInput(ui, { name: 'totalCents', label: 'Total on the bill', value: doc.totalCents == null ? null : Math.abs(doc.totalCents), placeholder: 'as printed', readonly: readOnly(),
      onValue: (c) => { doc.totalCents = c == null ? null : sign() * Math.abs(c); changed('totalCents'); } });
    ui.clear(headerHost).append(h('div', { class: 'form-grid' },
      field('Kind', kind),
      field('Supplier', vendor),
      field(doc.kind === 'receipt' ? 'Receipt number' : 'Supplier’s invoice number', input('number', 'text', doc.number, (v) => { doc.number = v.slice(0, 40); drawTitle(); }, { maxlength: '40' })),
      field('Date', input('date', 'date', doc.date, (v) => { doc.date = v || null; })),
      doc.kind === 'bill'
        ? field('Due date', input('dueDate', 'date', doc.dueDate, (v) => { doc.dueDate = v || null; }))
        : field('Paid with', select('paidWith', doc.paidWith || 'card', PAID_WITH.map((p) => ({ value: p, label: PAID_WITH_LABEL[p] })), (v) => { doc.paidWith = v; })),
      field('Job', select('jobId', doc.jobId || '', [{ value: '', label: '— no job (overhead) —' }, ...jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))], (v) => { doc.jobId = v || null; })),
      field('Purchase order', select('purchaseOrderId', doc.purchaseOrderId || '', [{ value: '', label: '— none —' }, ...pos.map((p) => ({ value: p.id, label: `${p.number}${p.vendorId !== doc.vendorId ? ` · ${vendorName(store.get('vendors', p.vendorId))}` : ''}` }))], (v) => {
        doc.purchaseOrderId = v || null;
        // No supplier yet: the order's supplier it is.
        const p = v ? store.get('purchaseOrders', v) : null;
        if (p?.vendorId && !doc.vendorId) { doc.vendorId = p.vendorId; ed.touch('vendorId'); drawHeader(); }
      })),
      field('Tax province', select('taxProvince', doc.taxProvince || store.settings().company?.province || 'ON', PROVINCES.map((p) => ({ value: p.code, label: p.name })), (v) => { doc.taxProvince = v; })),
      field('Total on the bill', total),
      doc.kind === 'receipt'
        ? h('label', { class: 'field check span-2' }, h('input', { type: 'checkbox', name: 'refund', checked: refund, disabled: readOnly(), onChange: (e) => {
          refund = e.target.checked;
          Object.assign(doc, withSign(doc, refund ? -1 : 1));
          drawTitle(); drawHeader(); drawLines(); drawTaxes(); changed('lines', 'taxes', 'totalCents');
        } }), h('span', null, 'Refund or credit from the supplier (money back)'))
        : null));
  };

  // ---- lines ----
  const linesHost = h('div', { class: 'lines pu-lines' });
  const drawLines = () => {
    ui.clear(linesHost);
    const jobs = sortedJobs(store);
    if (!doc.lines.length) linesHost.append(h('div', { class: 'lines-empty muted' }, 'No lines yet. Copy them from the bill: what you bought, how many, and the cost.'));
    doc.lines.forEach((l, i) => {
      const amount = moneyInput(ui, { name: 'amountCents', label: `Line ${i + 1} amount`, value: Math.abs(lineAmountCents(l)), readonly: readOnly(), onValue: (c) => set({ amountCents: sign() * Math.abs(c || 0) }) });
      const set = (patch) => {
        doc.lines[i] = editLine(doc.lines[i], patch);
        if ('qty' in patch || 'unitCents' in patch) amount.value = ui.centsToInput(Math.abs(lineAmountCents(doc.lines[i])));
        changed('lines');
      };
      const desc = h('input', { class: 'input', name: 'description', value: l.description || '', placeholder: 'What was bought', maxlength: '4000', readonly: readOnly(), 'aria-label': `Line ${i + 1} description` });
      desc.addEventListener('input', () => set({ description: desc.value }));
      const qty = h('input', { class: 'input num', name: 'qty', type: 'number', step: 'any', min: '0', inputmode: 'decimal', value: l.qty ?? 1, readonly: readOnly(), 'aria-label': `Line ${i + 1} quantity` });
      qty.addEventListener('input', () => set({ qty: Number(qty.value) || 0 }));
      const unit = moneyInput(ui, { name: 'unitCents', label: `Line ${i + 1} unit cost`, value: Math.abs(Number(l.unitCents) || 0), readonly: readOnly(), onValue: (c) => set({ unitCents: sign() * Math.abs(c || 0) }) });
      const cost = h('select', { name: 'costType', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} cost type` }, COST_TYPES.map((c) => h('option', { value: c, selected: (l.costType || 'material') === c }, COST_TYPE_LABEL[c])));
      cost.addEventListener('change', () => set({ costType: cost.value }));
      const job = h('select', { name: 'lineJobId', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} job` },
        h('option', { value: '' }, doc.jobId ? 'Bill’s job' : 'No job'), jobs.map((j) => h('option', { value: j.id, selected: l.jobId === j.id }, j.number || j.title)));
      job.addEventListener('change', () => { set({ jobId: job.value || null }); drawLines(); });
      // Release 1 (3.5, 6): resale or own use (the default lives in lib/rst.js), cost code, truck.
      const vendor = store.get('vendors', doc.vendorId);
      const use = h('select', { name: 'taxUse', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} tax use`, title: 'Resale: material you install and charge RST on. Own use: tools, the shop, trucks, warranty work.' },
        TAX_USES.map((u) => h('option', { value: u, selected: billLineTaxUse(l, { vendor }) === u }, `${TAX_USE_LABEL[u]}${!l.taxUse && billLineTaxUse(l, { vendor }) === u ? ' (default)' : ''}`)));
      use.addEventListener('change', () => { set({ taxUse: use.value }); drawLines(); });
      const codes = activeCostCodes(store.list('costCodes'));
      const cc = codes.length ? h('select', { name: 'costCodeId', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} cost code` },
        h('option', { value: '' }, 'No cost code'), codes.map((c) => h('option', { value: c.id, selected: l.costCodeId === c.id }, costCodeLabel(c)))) : null;
      cc?.addEventListener('change', () => set({ costCodeId: cc.value || null }));
      const trucks = store.list('equipment', (q) => q.active !== false || q.id === l.equipmentId);
      const truck = trucks.length ? h('select', { name: 'equipmentId', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} truck or equipment` },
        h('option', { value: '' }, 'Not for a truck'), trucks.map((q) => h('option', { value: q.id, selected: l.equipmentId === q.id }, q.name || 'Truck'))) : null;
      truck?.addEventListener('change', () => { set({ equipmentId: truck.value || null }); drawLines(); });
      const lineCost = billLineCosts(doc, { vendor })[i];
      const warnings = billLineWarnings(l);
      const po = l.poLine?.purchaseOrderId ? store.get('purchaseOrders', l.poLine.purchaseOrderId) : null;
      linesHost.append(h('div', { class: 'line-row pu-line', dataset: { line: String(i) } },
        h('div', { class: 'line-desc' }, desc, h('div', { class: 'line-meta' }, cost, job, use, cc, truck,
          l.itemId ? h('span', { class: 'muted' }, 'price book') : null,
          po ? h('a', { class: 'muted', href: '#/purchasing/orders/' + po.id }, `${po.number} line ${l.poLine.index + 1}${po.lines?.[l.poLine.index]?.quoteRef ? ` (quote ${po.lines[l.poLine.index].quoteRef})` : ''}`) : null),
        warnings.map((w) => h('div', { class: 'pu-line-warn', dataset: { warn: 'truck-job' } }, ui.icon('alert', 14), ` ${w}`)),
        lineCost?.flagged ? h('div', { class: 'pu-line-warn', dataset: { warn: 'resale-rst' } }, ui.icon('alert', 14), ` ${RESALE_RST_MESSAGE} (${money(lineCost.rstCents)})`,
          readOnly() ? null : ui.button('Write off to cost', { size: 'sm', variant: 'ghost', onClick: () => set({ resaleCreditWrittenOff: { by: String(ctx.auth.who().name || 'office').slice(0, 120), at: new Date().toISOString() } }) })) : null,
        lineCost?.writtenOff ? h('div', { class: 'muted pu-note' }, `RST credit written off to cost (${money(lineCost.rstCents)}).`) : null),
        h('label', { class: 'line-qty' }, h('span', { class: 'line-label' }, 'Qty'), qty),
        h('label', { class: 'line-unit' }, h('span', { class: 'line-label' }, 'Unit cost'), unit),
        h('label', { class: 'line-amt' }, h('span', { class: 'line-label' }, 'Amount'), amount),
        readOnly() ? h('div') : h('div', { class: 'line-actions' }, ui.button('', { size: 'sm', variant: 'ghost danger', icon: 'trash', title: `Remove line ${i + 1}`, onClick: () => { doc.lines.splice(i, 1); drawLines(); changed('lines'); } }))));
    });
    if (readOnly()) return;
    const full = doc.lines.length >= MAX_LINES;
    linesHost.append(h('div', { class: 'row lines-add' },
      ui.button('Add line', { size: 'sm', icon: 'plus', disabled: full, onClick: () => { doc.lines.push(newBillLine({ jobId: null })); drawLines(); changed('lines'); [...linesHost.querySelectorAll('.pu-line input[name=description]')].at(-1)?.focus(); } }),
      ui.button('From the price book', { size: 'sm', icon: 'box', disabled: full, onClick: () => pickItems(store, (it) => {
        if (doc.lines.length >= MAX_LINES) return;
        const unitCents = sign() * Math.abs(Number(it.costCents) || 0);
        doc.lines.push(newBillLine({ description: it.name, itemId: it.id, unitCents, amountCents: unitCents }));
        drawLines(); changed('lines');
      }) })));
  };

  // ---- taxes ----
  const taxesHost = h('div', { class: 'stack pu-taxes' });
  const drawTaxes = () => {
    ui.clear(taxesHost);
    doc.taxes.forEach((t, i) => {
      const id = h('select', { name: 'taxId', disabled: readOnly(), 'aria-label': `Tax ${i + 1}` }, TAX_IDS.map((x) => h('option', { value: x, selected: t.id === x }, x)));
      id.addEventListener('change', () => { doc.taxes[i] = { ...doc.taxes[i], id: id.value, label: id.value }; changed('taxes'); });
      const cents = moneyInput(ui, { name: 'taxCents', label: `Tax ${i + 1} amount`, value: Math.abs(Number(t.cents) || 0), readonly: readOnly(), onValue: (c) => { doc.taxes[i] = { ...doc.taxes[i], cents: sign() * Math.abs(c || 0) }; changed('taxes'); } });
      taxesHost.append(h('div', { class: 'pu-tax-row', dataset: { tax: String(i) } }, id, cents,
        readOnly() ? null : ui.button('', { size: 'sm', variant: 'ghost danger', icon: 'x', title: `Remove tax ${i + 1}`, onClick: () => { doc.taxes.splice(i, 1); drawTaxes(); changed('taxes'); } })));
    });
    if (!doc.taxes.length) taxesHost.append(h('p', { class: 'muted pu-note' }, 'No tax on this bill.'));
    if (readOnly()) return;
    taxesHost.append(h('div', { class: 'row' },
      ui.button('Add tax', { size: 'sm', icon: 'plus', disabled: doc.taxes.length >= 4, onClick: () => { const used = new Set(doc.taxes.map((t) => t.id)); const next = TAX_IDS.find((x) => !used.has(x)) || 'GST'; doc.taxes.push({ id: next, label: next, cents: 0 }); drawTaxes(); changed('taxes'); } }),
      ui.button(`Work out (${doc.taxProvince || store.settings().company?.province || 'ON'})`, { size: 'sm', variant: 'ghost', title: 'Fill in the province’s rates on the lines; check them against the bill', onClick: () => {
        const prov = doc.taxProvince || store.settings().company?.province || 'ON';
        doc.taxes = suggestTaxes(prov, doc.date || ui.today(), billTotals({ lines: doc.lines }).linesCents);
        drawTaxes(); changed('taxes');
      } })),
      h('p', { class: 'muted pu-note' }, 'Enter the taxes exactly as printed on the bill.'));
  };

  // ---- totals ----
  const totalsHost = h('div', { class: 'totals' });
  const drawTotals = () => {
    const t = billTotals(doc);
    const row = (label, v, cls) => h('div', { class: ['totals-row', cls] }, h('span', null, label), h('span', { class: 'num' }, v));
    h(ui.clear(totalsHost), null,
      row('Lines', money(t.linesCents)),
      ...doc.taxes.map((x) => row(x.label || x.id, money(Number(x.cents) || 0))),
      row('Adds up to', money(t.computedCents), 'strong'),
      t.typed ? row('Total on the bill', money(t.totalCents), 'grand') : row('Total', money(t.totalCents), 'grand'),
      t.typed && t.diffCents ? row('Difference', money(t.diffCents), t.mismatch ? 'pu-diff bad' : 'pu-diff') : null,
      t.mismatch ? h('div', { class: 'pu-mismatch', role: 'status', dataset: { mismatch: '1' } }, ui.icon('alert', 16),
        h('div', null, h('strong', null, 'Bill total doesn’t add up'),
          h('div', null, 'It is saved, but it won’t go to QuickBooks until the lines and taxes match the printed total (within 2 cents).'),
          readOnly() ? null : ui.button(`Use ${money(t.computedCents)} as the total`, { size: 'sm', variant: 'ghost', onClick: () => { doc.totalCents = t.computedCents; drawHeader(); changed('totalCents'); } })))
        : null);
  };

  // ---- status ----
  const statusHost = h('div', { class: 'stack' });
  const barHost = h('div');
  // With QuickBooks connected a bill's paid status comes only from QuickBooks (4.10): no Mark paid,
  // also while sync is paused or waits for a reconnect, and for any bill linked to QuickBooks.
  let paidBy = null;
  if (allowedFor(ctx, { plan: false })) {
    Promise.all([qboStatusCache.status(), qboStatusCache.recordState('bills', id).catch(() => null)]).then(([s, r]) => {
      paidBy = billPaidBy(s, r?.state || null);
      if (paidBy) drawStatus();
    }).catch(() => {});
  }
  const setStatus = (status, extra = {}) => {
    ed.write({ status, ...extra }, { summary: `${billLabel(doc, vendorMap(store))} → ${status}` });
    drawAll();
  };
  const drawStatus = () => {
    const st = billStatusOf(doc, ui.today());
    const problems = billProblems(doc, { money, po: doc.purchaseOrderId ? store.get('purchaseOrders', doc.purchaseOrderId) : null });
    const blocking = problems.filter((p) => p.block);
    const enter = () => {
      if (blocking.length) { ui.toast(blocking[0].message, 'error', 4000); return; }
      setStatus(enteredStatus(doc));
      ui.toast(doc.kind === 'receipt' ? 'Receipt saved' : 'Bill entered: it is on the To pay list', 'success');
    };
    // Price variances (6.3): lines above the PO or the price book, until the office marks them checked.
    const variances = ['open', 'paid'].includes(doc.status) ? priceVariances(doc, { purchaseOrders: store.list('purchaseOrders'), items: store.list('items'), tolerancePct: Number(store.settings().costing?.priceVariancePct ?? 2) }) : [];
    const isLockedNow = locked();
    const credit = () => {
      const draft = supplierCreditFrom(doc, { settings: store.settings(), today: ui.today() });
      const b = store.add('bills', draft);
      ui.toast('Supplier credit drafted: trim it to what the supplier credited, then enter it', 'info', 4000);
      nav('#/purchasing/bills/' + b.id);
    };
    // The one big action: enter a draft; mark an open bill paid (only without QuickBooks, 4.10).
    const primary = doc.status === 'draft' ? { label: doc.kind === 'receipt' ? 'Save receipt' : 'Enter bill', icon: 'check', onClick: enter, dataset: { primary: 'enter' } }
      : doc.kind === 'bill' && doc.status === 'open' && !paidBy ? { label: 'Mark paid', icon: 'dollar', onClick: () => { setStatus('paid', { payment: { date: ui.today(), method: 'manual' } }); ui.toast('Marked paid', 'success'); }, dataset: { primary: 'paid' } }
        : null;
    ui.clear(barHost);
    if (primary) barHost.append(ui.actionBar(primary));
    const po = doc.purchaseOrderId ? store.get('purchaseOrders', doc.purchaseOrderId) : null;
    const job = doc.jobId ? store.get('jobs', doc.jobId) : null;
    const nReq = (doc.materialRequestIds || []).length;
    const card = h('div', { class: 'card pu-card stack' },
      h('div', { class: 'row' }, h('strong', null, 'Status'), h('span', { class: 'grow' }), isLockedNow ? h('span', { class: 'pu-lock', title: 'In a closed period' }, ui.icon('lock', 14)) : null, qboBadge(ctx, 'bills', id, { record: doc }), statusBadge(ui, st, BILL_STATUS_LABEL)),
      problems.length && doc.status !== 'void' ? h('ul', { class: 'pu-problems' }, problems.map((p) => h('li', { class: p.block ? 'block' : 'warn', dataset: { problem: p.code } }, p.message))) : null,
      variances.length ? h('div', { class: 'pu-variances', dataset: { variances: String(variances.length) } },
        h('strong', null, doc.varianceAck ? 'Price variances (checked)' : 'Priced above the order or the price book'),
        h('ul', { class: 'pu-problems' }, variances.map((v) => h('li', { class: doc.varianceAck ? 'ok' : 'warn' },
          `Line ${v.lineIndex + 1}: ${money(v.billUnitCents)} against ${money(v.refUnitCents)} (${v.refKind === 'po' ? `PO${v.quoteRef ? `, quote ${v.quoteRef}` : ''}` : 'price book'}), ${v.overPct}% over, ${money(v.overCents)}`))),
        doc.varianceAck ? h('div', { class: 'muted pu-note' }, `Checked by ${doc.varianceAck.by || 'the office'}${doc.varianceAck.note ? `: ${doc.varianceAck.note}` : ''}`)
          : ui.button('Checked', { size: 'sm', onClick: async () => {
            const note = await ui.promptDialog('What did you find? (optional)', { title: 'Mark the prices checked', okLabel: 'Checked' });
            if (note === null) return;
            ed.write({ varianceAck: { by: String(ctx.auth.who().name || 'office').slice(0, 120), at: new Date().toISOString(), note: String(note || '').slice(0, 500) } }, { summary: 'price variance checked' });
            drawStatus();
          } })) : null,
      isLockedNow ? h('p', { class: 'muted pu-note' }, 'This bill is in a closed period (Books → Closing date). It changes by a supplier credit dated today.') : null,
      // Only for a company with QuickBooks: without it, Mark paid is the whole story.
      doc.kind === 'bill' && ['open', 'paid'].includes(doc.status) && paidBy ? h('p', { class: 'muted pu-note', dataset: { qboPaid: '1' } }, paidBy === 'quickbooks'
        ? 'Pay this bill in QuickBooks: it is marked paid here when the payment comes back.'
        : 'Pay this bill in QuickBooks: it is marked paid here when QuickBooks sync runs again.') : null,
      // Paid in a payment run (Accounting → Pay bills): the cheque is the payment; voiding it reopens the bill.
      doc.status === 'paid' && doc.payment?.paymentId ? h('p', { class: 'muted pu-note', dataset: { paidByRun: '1' } },
        `Paid by ${doc.payment.method === 'cheque' && doc.payment.number ? `cheque ${doc.payment.number}` : 'EFT'}${doc.payment.date ? ` on ${ui.fmtDate(doc.payment.date)}` : ''}. To undo it, void the payment in Accounting → Pay bills.`)
        : doc.kind === 'bill' && doc.status === 'paid' && doc.payment?.date ? h('p', { class: 'muted pu-note' }, `Paid on ${ui.fmtDate(doc.payment.date)}${PAID_WITH_LABEL[doc.payment.method] ? ` by ${PAID_WITH_LABEL[doc.payment.method].toLowerCase()}${doc.payment.number ? ` ${doc.payment.number}` : ''}` : doc.payment.number ? `, reference ${doc.payment.number}` : ''}.`) : null);
    // What else can be done, and where it leads: rows under the status (Void and Delete go last, in red).
    const rows = [
      doc.kind === 'bill' && doc.status === 'paid' && !paidBy && !doc.payment?.paymentId ? ui.listRow({ icon: 'undo', tone: 'gray', title: 'Mark unpaid', onClick: () => setStatus('open', { payment: null }) }) : null,
      isLockedNow && ['open', 'paid'].includes(doc.status) && !doc.reversesId ? ui.listRow({ icon: 'undo', tone: 'blue', title: REVERSAL_ACTION.bills, onClick: credit }) : null,
      doc.status === 'void' && !isLockedNow ? ui.listRow({ icon: 'undo', tone: 'gray', title: 'Restore', subtitle: 'Back to a draft', onClick: () => setStatus('draft') }) : null,
      doc.reversesId && store.get('bills', doc.reversesId) ? ui.listRow({ icon: 'file-text', tone: 'gray', title: 'The bill it credits', href: '#/purchasing/bills/' + doc.reversesId }) : null,
      po ? ui.listRow({ icon: 'file-text', tone: 'blue', title: `Purchase order ${po.number}`, href: '#/purchasing/orders/' + po.id }) : null,
      job ? ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open job', value: job.number || null, href: '#/jobs/' + job.id }) : null,
      nReq ? ui.listRow({ icon: 'truck', tone: 'teal', title: `Covers ${nReq} material request${nReq === 1 ? '' : 's'}`, href: '#/materials' }) : null,
    ].filter(Boolean);
    h(ui.clear(statusHost), null, card, rows.length ? ui.listGroup({ className: 'pu-side-actions' }, rows) : null);
  };
  const voidIt = async () => {
    if (!(await ui.confirmDialog(`Void this ${doc.kind}? It stays on record but no longer counts.`, { okLabel: 'Void' }))) return;
    setStatus('void');
  };

  // ---- the bill itself: photo or PDF ----
  const receiptHost = h('div', { class: 'stack' });
  const attach = (receipt) => {
    const problem = receiptProblem(receipt);
    if (problem) { ui.toast(problem, 'error', 4500); return; }
    if (recordTooBig('bills', { ...store.get('bills', id), ...doc, receipt })) { ui.toast(tooBigMessage('bills'), 'error', 6000); return; }
    doc.receipt = receipt;
    ed.touch('receipt'); ed.flush();
    drawReceipt();
    ui.toast('Attached', 'success');
  };
  const fromFile = async (file) => {
    if (!file) return;
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        if (file.size > RECEIPT_MAX_CHARS * 0.74) { ui.toast('That PDF is too big. Attach one under about 1.8 MB, or a photo of the bill.', 'error', 4500); return; }
        const dataUrl = await readAsDataUrl(file);
        attach({ dataUrl: dataUrl.replace(/^data:[^;,]*/, 'data:application/pdf'), name: file.name.slice(0, 200), takenAt: new Date().toISOString() });
      } else {
        const p = await downscaleImage(file, RECEIPT_PHOTO_BYTES);
        attach({ dataUrl: p.dataUrl, name: (file.name || 'photo.jpg').slice(0, 200), takenAt: new Date().toISOString() });
      }
    } catch (e) {
      console.error(e);
      ui.toast('Couldn’t read that file', 'error');
    }
  };
  const drawReceipt = () => {
    ui.clear(receiptHost).append(h('h3', null, doc.kind === 'receipt' ? 'The receipt' : 'The bill'));
    // A bill filed from a supplier's email: where it came from, and whether its material is billed on.
    if (doc.source?.kind === 'email') {
      const billable = doc.lines.length > 0 && doc.lines.every((l) => l.billable === true);
      receiptHost.append(h('div', { class: 'pu-from-email', dataset: { fromEmail: '1' } },
        h('p', { class: 'muted pu-note' }, ['From the supplier’s email', doc.source.po ? `PO “${doc.source.po}”` : null, doc.source.branch].filter(Boolean).join(' · ')),
        doc.source.supplierEmailId ? ui.button('Email', { size: 'sm', icon: 'mail', onClick: () => openEmailSheet(ctx, doc.source.supplierEmailId) }) : null,
        h('label', { class: 'field check' }, h('input', { type: 'checkbox', name: 'billable', checked: billable, disabled: readOnly(), onChange: (e) => {
          doc.lines = doc.lines.map((l) => ({ ...l, billable: e.target.checked }));
          changed('lines');
        } }), h('span', null, 'Bill this material to the customer (T&M invoice, at cost plus markup)'))));
    }
    const r = doc.receipt;
    const type = r ? receiptType(r.dataUrl) : null;
    if (type === 'application/pdf') {
      receiptHost.append(h('div', { class: 'pu-receipt pdf', dataset: { receipt: 'pdf' } }, ui.icon('file-text', 28),
        h('div', { class: 'grow' }, h('div', null, r.name || 'Bill.pdf'), h('div', { class: 'muted' }, ui.fmtDateTime(r.takenAt))),
        ui.button('Download', { size: 'sm', icon: 'download', onClick: () => ui.download(r.name || 'bill.pdf', dataUrlBlob(r.dataUrl), 'application/pdf') })));
    } else if (type) {
      receiptHost.append(h('figure', { class: 'pu-receipt', dataset: { receipt: 'image' } }, h('img', { src: r.dataUrl, alt: `Photo of the ${doc.kind}` }),
        h('figcaption', { class: 'muted' }, ui.fmtDateTime(r.takenAt))));
    } else {
      receiptHost.append(h('p', { class: 'muted pu-note' }, 'No photo yet. Keep the bill with its record: snap it, or attach the supplier’s PDF.'));
    }
    if (readOnly()) return;
    receiptHost.append(h('div', { class: 'row' },
      ui.button(r ? 'Retake photo' : 'Take photo', { size: 'sm', icon: 'image', onClick: () => pickCapture().then(fromFile) }),
      ui.button('Attach file', { size: 'sm', icon: 'upload', onClick: () => ui.pickFile('image/jpeg,image/png,application/pdf').then(fromFile) }),
      r ? ui.button('Remove', { size: 'sm', variant: 'ghost danger', onClick: async () => {
        if (!(await ui.confirmDialog('Remove the attached photo or PDF?', { okLabel: 'Remove' }))) return;
        doc.receipt = null; ed.touch('receipt'); ed.flush(); drawReceipt();
      } }) : null));
  };

  const remove = async () => {
    if (locked()) { ui.toast(`This ${doc.kind} is in a closed period. Use "${REVERSAL_ACTION.bills}" instead.`, 'error', 4500); return; }
    if (!(await ui.confirmDialog(`Delete this ${doc.kind}? Voiding keeps a record; deleting doesn’t.`, { okLabel: 'Delete' }))) return;
    ed.stop();
    store.remove('bills', id);
    ui.toast('Deleted');
    nav('#/purchasing');
  };

  // ---- void banner and notes (read-only follows the status) ----
  const voidHost = h('div');
  const drawVoid = () => {
    ui.clear(voidHost);
    if (doc.status === 'void') voidHost.append(h('div', { class: 'card money-void' }, ui.badge('void', 'neutral'), ' Void and read-only. Restore it to change it.'));
    else if (readOnly()) voidHost.append(h('div', { class: 'card money-void', dataset: { locked: '1' } }, ui.icon('lock', 16), ` In a closed period: read-only. Use "${REVERSAL_ACTION.bills}" to change it.`));
  };
  const notesHost = h('section', { class: 'card pu-card' });
  const drawNotes = () => {
    const t = h('textarea', { name: 'notes', rows: 3, maxlength: '2000', readonly: readOnly() }, doc.notes || '');
    t.addEventListener('input', () => { doc.notes = t.value; changed('notes'); });
    ui.clear(notesHost).append(h('label', { class: 'field' }, h('span', null, 'Notes (office only)'), t));
  };
  // Delete goes last, as a red row (a void keeps the record; deleting doesn't).
  const dangerHost = h('div');
  const drawDanger = () => {
    ui.clear(dangerHost).append(ui.listGroup({ className: 'pu-danger', footer: doc.status === 'draft' ? null : `Voiding keeps the ${doc.kind} on record; deleting doesn’t.` },
      doc.status !== 'void' && doc.status !== 'draft' && !locked() ? ui.listRow({ title: `Void ${kindLabel(doc).toLowerCase()}`, danger: true, onClick: voidIt }) : null,
      ui.listRow({ title: `Delete ${kindLabel(doc).toLowerCase()}`, danger: true, onClick: remove, dataset: { puDelete: id } })));
  };
  const drawAll = () => {
    wasReadOnly = readOnly();
    drawTitle(); drawVoid(); drawHeader(); drawLines(); drawTaxes(); drawNotes(); drawTotals(); drawStatus(); drawReceipt(); drawDanger();
  };

  drawAll();
  const vendors = vendorMap(store);
  root.append(ui.page({
    title: title(),
    subtitle: [vendorName(vendors.get(doc.vendorId)), doc.date ? ui.fmtDate(doc.date) : null].filter(Boolean).join(' · ') || null,
    back: { href: '#/purchasing', label: 'Purchasing' }, className: 'pu-doc-page',
  },
  h('div', { class: 'doc-layout' },
    h('div', { class: 'stack' },
      voidHost,
      h('section', { class: 'card pu-card', 'aria-label': 'Details' }, headerHost),
      h('section', { class: 'card pu-card' }, h('h3', null, 'Lines'), linesHost),
      h('section', { class: 'card pu-card' }, h('h3', null, 'Taxes'), taxesHost),
      notesHost,
      h('div', { class: 'pu-danger-host' }, dangerHost)),
    h('aside', { class: 'doc-side stack' },
      h('section', { class: 'pu-status-card', 'aria-label': 'Status' }, statusHost),
      h('section', { class: 'card pu-card pu-after' }, h('h3', null, 'Totals'), totalsHost),
      h('section', { class: 'card pu-card pu-after' }, receiptHost))),
  barHost));
  return () => {
    ed.stop();
    // "New bill" and straight back out: nothing was filled in, so nothing is kept.
    if (ctx.query.fresh && blankBill(store.get('bills', id))) store.remove('bills', id);
  };
}

/**
 * Fast field capture (quick-actions wheel → Receipt): open the camera, attach the photo to a new
 * paid receipt, then a small sheet to pick the job and type the amount — two taps from anywhere.
 * "Add details" hands off to the full editor. It writes the same `bills` record the editor uses,
 * so the receipt shows in Purchasing and rolls into the job's costs (lib/costing.js).
 */
export async function quickReceipt(ctx) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  const file = await pickCapture();
  if (!file) return; // camera cancelled
  let photo;
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
      if (file.size > RECEIPT_MAX_CHARS * 0.74) { ui.toast('That PDF is too big — snap a photo of the receipt instead.', 'error', 4500); return; }
      const d = await readAsDataUrl(file);
      photo = { dataUrl: d.replace(/^data:[^;,]*/, 'data:application/pdf'), name: (file.name || 'bill.pdf').slice(0, 200), takenAt: new Date().toISOString() };
    } else {
      const p = await downscaleImage(file, RECEIPT_PHOTO_BYTES);
      photo = { dataUrl: p.dataUrl, name: (file.name || 'photo.jpg').slice(0, 200), takenAt: new Date().toISOString() };
    }
  } catch (e) { console.error(e); ui.toast('Couldn’t read that photo', 'error'); return; }

  const rec = newBill({ kind: 'receipt', settings: store.settings(), today: ui.today() });
  rec.receipt = photo;
  if (recordTooBig('bills', rec)) { ui.toast(tooBigMessage('bills'), 'error', 6000); return; }
  const created = store.add('bills', rec); // kept as a draft until Save (or Discard removes it)

  const jobs = sortedJobs(store);
  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', null, label), control, hint ? h('span', { class: 'hint' }, hint) : null);
  const jobSel = h('select', { 'aria-label': 'Job' },
    h('option', { value: '' }, '— no job (overhead) —'),
    jobs.map((j) => h('option', { value: j.id, selected: j.id === jobFocus(store, auth) }, jobLabel(j))));
  const amountInp = h('input', { type: 'number', inputmode: 'decimal', step: '0.01', min: '0', placeholder: '0.00', 'aria-label': 'Amount' });
  const isImg = receiptType(photo.dataUrl) !== 'application/pdf';

  const save = (openEditor) => {
    const dollars = parseFloat(amountInp.value);
    const cents = Number.isFinite(dollars) && dollars > 0 ? Math.round(dollars * 100) : null;
    const jobId = jobSel.value || null;
    const patch = { jobId, status: enteredStatus(created) };
    if (cents != null) {
      patch.lines = [newBillLine({ description: 'Receipt', qty: 1, unitCents: cents, amountCents: cents, jobId })];
      patch.totalCents = cents;
    }
    store.update('bills', created.id, patch);
    sheet.close();
    if (openEditor) { nav('purchasing/' + created.id); return; }
    const j = jobId ? jobs.find((x) => x.id === jobId) : null;
    ui.toast(j ? `Receipt saved to ${j.number || j.title || 'job'}` : 'Receipt saved to Purchasing', 'success');
  };
  const discard = () => { store.remove('bills', created.id); sheet.close(); };

  const sheet = ui.openSheet({
    title: 'Receipt captured',
    body: h('div', { class: 'stack qr-quick' },
      isImg
        ? h('figure', { class: 'qr-snap' }, h('img', { src: photo.dataUrl, alt: 'Receipt photo' }))
        : h('div', { class: 'qr-snap pdf' }, ui.icon('file-text', 28), h('span', null, photo.name)),
      field('Job', jobSel, 'Allocate to a job, or leave as overhead.'),
      field('Amount', amountInp, 'Optional — adds to the job’s costs. More fields under Add details.')),
    actions: [
      ui.button('Discard', { variant: 'ghost danger', onClick: discard }),
      h('span', { class: 'grow' }),
      ui.button('Add details', { variant: 'ghost', onClick: () => save(true) }),
      ui.button('Save', { variant: 'primary', icon: 'check', onClick: () => save(false) }),
    ],
  });
}

/** Open the camera (rear camera on phones and iPads) for one photo. Resolves a File or null. */
function pickCapture() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.className = 'pu-file';
    let settled = false;
    const done = (f) => { if (settled) return; settled = true; input.remove(); resolve(f || null); };
    input.addEventListener('change', () => done(input.files?.[0]));
    input.addEventListener('cancel', () => done(null));
    document.body.append(input);
    input.click();
  });
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function dataUrlBlob(dataUrl) {
  const [head, b64] = String(dataUrl).split(',');
  const type = /^data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

// ---------- suppliers ----------

function renderVendors(root, ctx) {
  const { store, ui, nav, query } = ctx;
  const { h } = ui;
  let q = '', showInactive = false;
  const host = h('div');
  const money = moneyFormatter(store.settings());
  const add = () => vendorSheet(ctx, null, (v) => nav('#/purchasing/vendors/' + v.id));
  const segHost = h('div');
  const draw = () => {
    ui.clear(host);
    const bills = store.list('bills', null, { omit: ['receipt'] });
    const owed = new Map();
    for (const b of bills) if (billOutstanding(b)) owed.set(b.vendorId, (owed.get(b.vendorId) || 0) + billTotals(b).totalCents);
    const n = q.trim().toLowerCase();
    const all = store.list('vendors');
    const inactive = all.filter((v) => !vendorActive(v)).length;
    ui.clear(segHost).append(inactive ? ui.segmented([{ id: 'active', label: 'Active', count: all.length - inactive }, { id: 'all', label: 'All', count: all.length }], showInactive ? 'all' : 'active',
      (id) => { showInactive = id === 'all'; draw(); }, { label: 'Which suppliers', className: 'pu-seg' }) : '');
    const rows = all.filter((v) => (showInactive || vendorActive(v)) && (!n || [v.name, v.companyName, v.email, v.phone, v.accountNumber].some((s) => String(s || '').toLowerCase().includes(n))))
      .sort((a, b) => vendorName(a).localeCompare(vendorName(b)));
    if (!rows.length) {
      host.append(ui.empty({ icon: 'users', title: all.length ? 'No match' : 'No suppliers yet', text: all.length ? 'Try a name, an email, a phone or an account number.' : 'Add the wholesalers and subcontractors you buy from.',
        action: all.length ? null : ui.button('New supplier', { variant: 'primary', icon: 'plus', onClick: add }) }));
      return;
    }
    host.append(ui.listGroup({ header: `${rows.length} supplier${rows.length === 1 ? '' : 's'}`, className: 'pu-vendors' }, rows.map((v) => {
      const phone = String(v.phone || '').replace(/[^\d+]/g, '');
      return ui.listRow({
        leading: h('span', { class: 'avatar pu-avatar', 'aria-hidden': 'true' }, ui.initials(vendorName(v))),
        title: vendorName(v),
        subtitle: [vendorActive(v) ? null : 'Inactive', v.accountNumber ? `acct ${v.accountNumber}` : null, v.phone, v.email].filter(Boolean).join(' · ') || null,
        value: owed.get(v.id) ? money(owed.get(v.id)) : null,
        badge: qboBadge(ctx, 'vendors', v.id, { record: v }),
        href: '#/purchasing/vendors/' + v.id, dataset: { vendor: v.id },
        swipe: [phone ? { label: 'Call', icon: 'phone', tone: 'success', onClick: () => { location.href = 'tel:' + phone; } } : null,
          v.email ? { label: 'Email', icon: 'mail', tone: 'info', onClick: () => { location.href = 'mailto:' + v.email; } } : null],
      });
    })), h('p', { class: 'ios-group-footer pu-hint' }, 'The amount is what is still to pay on their bills.'));
  };
  root.append(ui.page({ title: 'Suppliers', subtitle: 'Wholesalers and subcontractors', back: { href: '#/purchasing', label: 'Purchasing' }, className: 'is-reading pu-page',
    search: ui.searchField({ placeholder: 'Name, email, phone, account', label: 'Search suppliers', onInput: (v) => { q = v; draw(); } }) },
  segHost, host, ui.actionBar({ label: 'New supplier', icon: 'plus', onClick: add })));
  draw();
  if (query.new) setTimeout(add, 30);
  const offs = ['vendors', 'bills'].map((c) => store.on(c, () => { if (!document.querySelector('.sheet, .dialog')) draw(); }));
  return () => offs.forEach((f) => f());
}

function renderVendor(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const host = h('div');
  const money = moneyFormatter(store.settings());
  const draw = () => {
    ui.clear(host);
    const v = store.get('vendors', id);
    if (!v) {
      host.append(ui.page({ title: 'Supplier not found', back: { href: '#/purchasing/vendors', label: 'Suppliers' } }, ui.empty({ icon: 'users', title: 'This supplier no longer exists', action: ui.button('Suppliers', { href: '#/purchasing/vendors' }) })));
      return;
    }
    const bills = store.list('bills', (b) => b.vendorId === id, { omit: ['receipt'] }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const orders = store.list('purchaseOrders', (p) => p.vendorId === id).sort((a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true }));
    const open = bills.filter(billOutstanding);
    const owed = open.reduce((s, b) => s + billTotals(b).totalCents, 0);
    const today = ui.today();
    const phone = String(v.phone || '').replace(/[^\d+]/g, '');
    const remove = async () => {
      if (bills.length || orders.length) {
        ui.toast(`${vendorName(v)} has ${bills.length} bill${bills.length === 1 ? '' : 's'} and ${orders.length} order${orders.length === 1 ? '' : 's'}. Untick Active instead; everything stays on record.`, 'error', 5000);
        return;
      }
      if (!(await ui.confirmDialog(`Delete ${vendorName(v)}?`, { okLabel: 'Delete' }))) return;
      store.remove('vendors', id);
      nav('#/purchasing/vendors');
    };
    const edit = () => vendorSheet(ctx, store.get('vendors', id));
    host.append(ui.page({
      title: vendorName(v), subtitle: [v.companyName && v.companyName !== v.name ? v.companyName : null, vendorActive(v) ? null : 'Inactive'].filter(Boolean).join(' · ') || null,
      back: { href: '#/purchasing/vendors', label: 'Suppliers' }, className: 'is-reading pu-page pu-vendor-page',
      trailing: [ui.navButton({ text: 'Edit', label: `Edit ${vendorName(v)}`, onClick: edit })],
    },
    ui.statusCard({ tone: owed ? 'accent' : 'neutral', icon: 'dollar', eyebrow: 'To pay', title: money(owed), label: 'To pay',
      meta: owed ? `${open.length} open bill${open.length === 1 ? '' : 's'}${v.terms ? ` · terms ${v.terms}` : ''}` : `Nothing owing${v.terms ? ` · terms ${v.terms}` : ''}`,
      children: h('div', { class: 'pu-vendor-qbo' }, qboBadge(ctx, 'vendors', id, { record: v })) }),
    ui.listGroup({ className: 'pu-vendor-info' },
      phone ? ui.listRow({ icon: 'phone', tone: 'green', title: v.phone, subtitle: 'Call', href: 'tel:' + phone }) : null,
      v.email ? ui.listRow({ icon: 'mail', tone: 'blue', title: v.email, subtitle: 'Email', href: 'mailto:' + v.email }) : null,
      v.address ? ui.listRow({ icon: 'map-pin', tone: 'red', title: v.address, subtitle: 'Address', multiline: true }) : null,
      ui.listRow({ icon: 'id-card', tone: 'gray', title: 'Your account number', value: v.accountNumber || '—' }),
      ui.listRow({ icon: 'calendar', tone: 'orange', title: 'Terms', value: v.terms || '—' }),
      v.t5018 ? ui.listRow({ icon: 'file-text', tone: 'gray', title: 'Subcontractor on the T5018 slip' }) : null,
      v.meSubtrade ? ui.listRow({ icon: 'zap', tone: 'amber', title: 'Electrical or mechanical subtrade', subtitle: 'Their bills are resale, no RST cost', multiline: true }) : null,
      v.notes ? ui.listRow({ icon: 'pen', tone: 'gray', title: v.notes, subtitle: 'Notes', multiline: true }) : null,
      !phone && !v.email ? ui.listRow({ icon: 'edit', tone: 'gray', title: 'Add a phone and an email', onClick: edit }) : null),
    ctx.on('parts') && bills.length ? ui.listGroup({}, ui.listRow({ icon: 'box', tone: 'blue', title: 'Parts bought here', subtitle: 'Every part and what you paid', href: `#/parts/prices?supplier=${encodeURIComponent(id)}` })) : null,
    ui.listGroup({ header: 'Bills and receipts', className: 'pu-vendor-bills', footer: bills.length ? (bills.length > 30 ? `The latest 30 of ${bills.length}.` : null) : 'None yet.' },
      bills.slice(0, 30).map((b) => ui.listRow({
        icon: b.kind === 'receipt' ? 'receipt' : 'file-text', tone: b.kind === 'receipt' ? 'teal' : 'blue',
        title: `${kindLabel(b)} ${b.number || ''}`.trim(), subtitle: ui.fmtDate(b.date), value: money(billTotals(b).totalCents),
        badge: statusBadge(ui, billStatusOf(b, today), BILL_STATUS_LABEL), href: '#/purchasing/bills/' + b.id,
      }))),
    ui.listGroup({ header: 'Purchase orders', className: 'pu-vendor-orders', footer: orders.length ? (orders.length > 30 ? `The latest 30 of ${orders.length}.` : null) : 'None yet.' },
      orders.slice(0, 30).map((p) => ui.listRow({
        icon: 'file-text', tone: 'gray', title: p.number || 'Purchase order', subtitle: ui.fmtDate(p.date), value: money(poTotalCents(p)),
        badge: statusBadge(ui, p.status || 'draft', PO_STATUS_LABEL), href: '#/purchasing/orders/' + p.id,
      }))),
    ui.listGroup({ className: 'pu-danger' }, ui.listRow({ title: 'Delete supplier', danger: true, onClick: remove })),
    ui.actionBar({ label: 'New bill', icon: 'plus', href: `#/purchasing/bills/new?vendorId=${encodeURIComponent(id)}` },
      { label: '', icon: 'file-text', title: 'New purchase order', href: `#/purchasing/orders/new?vendorId=${encodeURIComponent(id)}` })));
  };
  root.append(host);
  draw();
  const offs = ['vendors', 'bills', 'purchaseOrders'].map((c) => store.on(c, () => { if (!document.querySelector('.sheet, .dialog')) draw(); }));
  return () => offs.forEach((f) => f());
}

// ---------- purchase orders: list ----------

const PO_TABS = [{ id: 'all', label: 'All' }, { id: 'open', label: 'Open' }, { id: 'draft', label: 'Drafts' }, { id: 'closed', label: 'Closed' }, { id: 'cancelled', label: 'Cancelled' }];
const inPoTab = (tab, p) => (tab === 'all' ? true : tab === 'open' ? poOpen(p) : (p.status || 'draft') === tab);

function renderOrders(root, ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  let tab = 'open', q = '';
  // Opens on the "Working on" job (lib/job-focus.js); "Show all" lifts it until the focus changes.
  let showAll = false;
  const listJob = () => (showAll ? '' : jobFocus(store, auth));
  const host = h('div');
  const listHost = h('div');
  const money = moneyFormatter(store.settings());
  const draw = () => {
    ui.clear(host);
    const all = store.list('purchaseOrders', focusFilter(listJob()));
    if (!all.some((p) => inPoTab(tab, p)) && tab === 'open' && all.length) tab = 'all';
    host.append(...[
      focusNote(ctx, listJob(), () => { showAll = true; draw(); }),
      h('div', { class: 'pu-filter' }, ui.tabs(PO_TABS.map((t) => ({ id: t.id, label: `${t.label} ${all.filter((p) => inPoTab(t.id, p)).length || ''}`.trim() })), tab, (t) => { tab = t; draw(); })),
      listHost,
    ].filter(Boolean));
    drawList();
  };
  const drawList = () => {
    const vendors = vendorMap(store), jobs = jobMap(store);
    const bills = store.list('bills', null, { omit: ['receipt'] });
    const all = store.list('purchaseOrders', focusFilter(listJob()));
    const n = q.trim().toLowerCase();
    const rows = all.filter((p) => inPoTab(tab, p) && (!n || [p.number, vendorName(vendors.get(p.vendorId)), jobs.get(p.jobId)?.number, ...(p.lines || []).map((l) => l.description)].some((s) => String(s || '').toLowerCase().includes(n))))
      .sort((a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true }));
    // Committed cost per job (r1-get-paid.md 6.1): on order, not received or billed yet.
    const committed = [...committedByJob(all, bills)].map(([jobId, cents]) => ({ jobId, cents, job: jobs.get(jobId) })).sort((a, b) => b.cents - a.cents);
    ui.clear(listHost);
    if (!rows.length) {
      listHost.append(ui.empty({ icon: 'file-text', compact: Boolean(all.length), title: all.length ? (n ? 'No orders match' : 'Nothing here') : 'No purchase orders yet',
        text: all.length ? 'Try another filter, a number, a supplier or an item.' : 'Make one here, or from the crew’s material requests (Material requests → To order → Create purchase order).',
        action: all.length ? null : ui.button('New purchase order', { variant: 'primary', icon: 'plus', href: '#/purchasing/orders/new' }) }));
    } else {
      listHost.append(ui.listGroup({ header: `${rows.length} order${rows.length === 1 ? '' : 's'}`, className: 'pu-orders' }, rows.map((p) => {
        const billed = poBilled(p, bills).billedCents;
        const job = p.jobId ? jobs.get(p.jobId) : null;
        return ui.listRow({
          icon: 'file-text', tone: p.status === 'cancelled' ? 'gray' : p.status === 'closed' ? 'green' : p.status === 'draft' ? 'gray' : 'blue',
          title: `${p.number || 'PO'} · ${vendorName(vendors.get(p.vendorId)) || 'No supplier yet'}`,
          subtitle: [job?.number, p.expectedDate ? `needed ${ui.fmtDate(p.expectedDate, { month: 'short', day: 'numeric' })}` : ui.fmtDate(p.date, { month: 'short', day: 'numeric' }), billed ? `${money(billed)} billed` : null].filter(Boolean).join(' · '),
          value: money(poTotalCents(p)),
          badge: h('span', { class: 'pu-status' }, statusBadge(ui, p.status || 'draft', PO_STATUS_LABEL), qboBadge(ctx, 'purchaseOrders', p.id, { record: p })),
          href: '#/purchasing/orders/' + p.id, dataset: { order: p.id },
        });
      })));
    }
    if (committed.length) {
      listHost.append(ui.listGroup({ header: 'Committed by job', className: 'pu-committed', footer: 'On open orders, not received or billed yet. Shown beside job cost, never added to it.' },
        committed.slice(0, 12).map((c) => ui.listRow({ icon: 'briefcase', tone: 'orange', title: jobLabel(c.job), value: money(c.cents), href: `#/reports/jobs/${c.jobId}` }))));
      listHost.lastElementChild.dataset.committed = String(committed.length);
    }
  };
  root.append(ui.page({ title: 'Purchase orders', subtitle: 'What you have ordered from suppliers', back: { href: '#/purchasing', label: 'Purchasing' }, className: 'is-reading pu-page',
    search: ui.searchField({ placeholder: 'Number, supplier, item', label: 'Search purchase orders', onInput: (v) => { q = v; drawList(); } }) },
  host, ui.actionBar({ label: 'New purchase order', icon: 'plus', href: '#/purchasing/orders/new' })));
  draw();
  const offs = ['purchaseOrders', 'bills', 'vendors'].map((c) => store.on(c, draw));
  offs.push(onJobFocus(() => { showAll = false; draw(); }));
  return () => offs.forEach((f) => f());
}

/**
 * Reserve the next PO number: the settings counter, but past any number a PO on this device
 * already has (lib nextPoNumber), with one settings write.
 */
export function takePoNumber(store) {
  const s = store.settings();
  const { number, next } = nextPoNumber(s, store.list('purchaseOrders'));
  store.update('settings', 'settings', { nextNumbers: { ...s.nextNumbers, po: next } }, { silent: true });
  return number;
}

/** Give back the number of a PO that was deleted unused, when it was the last one handed out. */
function returnPoNumber(store, number) {
  const n = parsePoNumber(number);
  const s = store.settings();
  if (n == null || s.nextNumbers?.po !== n + 1 || store.list('purchaseOrders').some((p) => parsePoNumber(p.number) >= n)) return;
  store.update('settings', 'settings', { nextNumbers: { ...s.nextNumbers, po: n } }, { silent: true });
}

function createOrder(ctx) {
  const { store, ui, query, auth } = ctx;
  const vendor = query.vendorId ? store.get('vendors', query.vendorId) : null;
  const rec = newPurchaseOrder({ number: takePoNumber(store), vendorId: vendor?.id || null, jobId: query.jobId || jobFocus(store, auth) || null, today: ui.today() });
  const job = rec.jobId ? store.get('jobs', rec.jobId) : null;
  if (job?.address) rec.shipTo = job.address;
  const created = store.add('purchaseOrders', rec);
  // fresh: backing out before filling anything in deletes it again (renderOrder).
  location.replace('#/purchasing/orders/' + created.id + '?fresh=1');
}

// ---------- purchase orders: one ----------

function renderOrder(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const found = store.get('purchaseOrders', id);
  if (!found) {
    root.append(ui.page({ title: 'Order not found', back: { href: '#/purchasing/orders', label: 'Orders' } }, ui.empty({ icon: 'file-text', title: 'This purchase order no longer exists', action: ui.button('Purchase orders', { href: '#/purchasing/orders' }) })));
    return;
  }
  const doc = found;
  doc.lines = Array.isArray(doc.lines) ? doc.lines : [];
  const money = moneyFormatter(store.settings());
  const readOnly = () => ['closed', 'cancelled'].includes(doc.status);
  // Saves only the fields typed into; status goes through setStatus, and QuickBooks closing the
  // order (or another office user) is taken in here rather than written back over: POs only push,
  // so writing 'open' back would reopen the order in QuickBooks.
  let wasReadOnly = readOnly();
  const ed = recordEditor(store, 'purchaseOrders', id, doc, {
    summary: () => doc.number,
    onTooBig: tooBigToast(ui, 'purchaseOrders'),
    onPulled: () => { if (readOnly() !== wasReadOnly) drawAll(); else { drawLines(); drawSide(); } },
    onRemoved: () => { ui.toast(`${doc.number || 'This order'} was deleted on another device`, 'info', 4000); nav('#/purchasing/orders'); },
  });
  const changed = (...fields) => { ed.touch(...fields); drawSide(); };

  const headerHost = h('div');
  const drawHeader = () => {
    const jobs = sortedJobs(store);
    const field = (label, control, span) => h('label', { class: ['field', span ? 'span-2' : null] }, h('span', null, label), control);
    const input = (name, type, value, onVal, extra = {}) => {
      const el = h(type === 'textarea' ? 'textarea' : 'input', { name, ...(type === 'textarea' ? { rows: 2 } : { type, value: value ?? '' }), readonly: readOnly(), ...extra }, type === 'textarea' ? value || '' : null);
      el.addEventListener(type === 'date' ? 'change' : 'input', () => { onVal(el.value); changed(name); });
      return el;
    };
    const job = h('select', { name: 'jobId', disabled: readOnly() }, h('option', { value: '' }, '— no job (shop stock) —'), jobs.map((j) => h('option', { value: j.id, selected: doc.jobId === j.id }, jobLabel(j))));
    job.addEventListener('change', () => {
      doc.jobId = job.value || null;
      const j = doc.jobId ? store.get('jobs', doc.jobId) : null;
      if (j?.address && !doc.shipTo) { doc.shipTo = j.address; drawHeader(); }
      changed('jobId', 'shipTo');
    });
    ui.clear(headerHost).append(h('div', { class: 'form-grid' },
      field('Number', input('number', 'text', doc.number, (v) => { doc.number = v.slice(0, 40); }, { maxlength: '40' })),
      field('Supplier', vendorSelect(ctx, { value: doc.vendorId, disabled: readOnly(), onPick: (v) => { doc.vendorId = v; changed('vendorId'); } })),
      field('Date', input('date', 'date', doc.date, (v) => { doc.date = v || null; })),
      field('Needed by', input('expectedDate', 'date', doc.expectedDate, (v) => { doc.expectedDate = v || null; })),
      field('Job', job),
      field('Ship to', input('shipTo', 'textarea', doc.shipTo, (v) => { doc.shipTo = v.slice(0, 500); }, { maxlength: '500' })),
      field('Notes for the supplier', input('notes', 'textarea', doc.notes, (v) => { doc.notes = v.slice(0, 2000); }, { maxlength: '2000' }), true)));
  };

  const linesHost = h('div', { class: 'lines pu-lines' });
  const drawLines = () => {
    ui.clear(linesHost);
    const jobs = sortedJobs(store);
    const items = new Map(store.list('items').map((i) => [i.id, i]));
    const requests = new Map(store.list('materialRequests').map((r) => [r.id, r]));
    const bills = store.list('bills', null, { omit: ['receipt'] });
    if (!doc.lines.length) linesHost.append(h('div', { class: 'lines-empty muted' }, 'No lines yet. Add what you are ordering, or make the order from the crew’s material requests.'));
    doc.lines.forEach((l, i) => {
      const amount = h('div', { class: 'line-amount num' }, money(poLineCents(l)));
      const set = (patch) => { doc.lines[i] = { ...doc.lines[i], ...patch }; amount.textContent = money(poLineCents(doc.lines[i])); changed('lines'); };
      const desc = h('input', { class: 'input', name: 'description', value: l.description || '', placeholder: 'What to order', maxlength: '4000', readonly: readOnly(), 'aria-label': `Line ${i + 1} description` });
      desc.addEventListener('input', () => set({ description: desc.value }));
      const qty = h('input', { class: 'input num', name: 'qty', type: 'number', step: 'any', min: '0', inputmode: 'decimal', value: l.qty ?? 1, readonly: readOnly(), 'aria-label': `Line ${i + 1} quantity` });
      qty.addEventListener('input', () => set({ qty: Number(qty.value) || 0 }));
      const unit = h('input', { class: 'input pu-unit', name: 'unit', value: l.unit || '', placeholder: 'ea', maxlength: '30', readonly: readOnly(), 'aria-label': `Line ${i + 1} unit` });
      unit.addEventListener('input', () => set({ unit: unit.value }));
      const cost = moneyInput(ui, { name: 'unitCents', label: `Line ${i + 1} unit cost`, value: l.unitCents ?? null, placeholder: '0.00', readonly: readOnly(), onValue: (c) => set({ unitCents: c == null ? 0 : Math.abs(c) }) });
      const job = h('select', { name: 'lineJobId', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} job` },
        h('option', { value: '' }, doc.jobId ? 'Order’s job' : 'No job'), jobs.map((j) => h('option', { value: j.id, selected: l.jobId === j.id }, j.number || j.title)));
      job.addEventListener('change', () => set({ jobId: job.value || null }));
      const reqs = (l.materialRequestIds || []).map((rid) => requests.get(rid)).filter(Boolean);
      // Release 1 (6.3, 6.6): a wholesaler's job quote, the cost code, and what has arrived.
      const quote = h('input', { class: 'input pu-unit', name: 'quoteRef', value: l.quoteRef || '', placeholder: 'Quote no.', maxlength: '60', readonly: readOnly(), 'aria-label': `Line ${i + 1} quote reference`, title: 'The wholesaler’s job quote this price comes from' });
      quote.addEventListener('input', () => set({ quoteRef: quote.value.trim() || null }));
      const codes = activeCostCodes(store.list('costCodes'));
      const cc = codes.length ? h('select', { name: 'costCodeId', class: 'line-kind', disabled: readOnly(), 'aria-label': `Line ${i + 1} cost code` },
        h('option', { value: '' }, 'No cost code'), codes.map((c) => h('option', { value: c.id, selected: l.costCodeId === c.id }, costCodeLabel(c)))) : null;
      cc?.addEventListener('change', () => set({ costCodeId: cc.value || null }));
      const got = Number(l.receivedQty) || 0;
      linesHost.append(h('div', { class: 'line-row pu-line pu-po-line', dataset: { line: String(i) } },
        h('div', { class: 'line-desc' }, desc, h('div', { class: 'line-meta' }, job, unit, cc, quote,
          got ? h('span', { class: got >= (Number(l.qty) || 0) ? 'muted' : 'pu-partial', dataset: { received: String(got) } }, `received ${got} of ${Number(l.qty) || 0}`) : null,
          l.itemId && items.get(l.itemId) ? h('span', { class: 'muted' }, 'price book') : null,
          reqs.length ? h('span', { class: 'muted', title: reqs.map((r) => `${qtyText(r)} ${requestName(r, items)}`).join('\n') }, `${reqs.length} material request${reqs.length === 1 ? '' : 's'}`) : null)),
        h('label', { class: 'line-qty' }, h('span', { class: 'line-label' }, 'Qty'), qty),
        h('label', { class: 'line-unit' }, h('span', { class: 'line-label' }, 'Unit cost'), cost),
        h('div', { class: 'line-amt' }, h('span', { class: 'line-label' }, 'Amount'), amount),
        // Bills point at PO lines by position: once placed, an order's lines are only added to.
        readOnly() || poLineLocked(doc, bills, i) ? h('div') : h('div', { class: 'line-actions' }, ui.button('', { size: 'sm', variant: 'ghost danger', icon: 'trash', title: `Remove line ${i + 1}`, onClick: () => {
          const out = removePoLine(doc, i, store.list('bills', null, { omit: ['receipt'] }));
          if (out.error) { ui.toast(out.error, 'error', 4500); drawLines(); return; }
          doc.lines = out.lines; drawLines(); changed('lines');
        } }))));
    });
    if (readOnly()) return;
    const full = doc.lines.length >= MAX_LINES;
    linesHost.append(h('div', { class: 'row lines-add' },
      ui.button('Add line', { size: 'sm', icon: 'plus', disabled: full, onClick: () => { doc.lines.push({ itemId: null, description: '', qty: 1, unit: 'ea', unitCents: 0, jobId: null, materialRequestIds: [] }); drawLines(); changed('lines'); } }),
      ui.button('From the price book', { size: 'sm', icon: 'box', disabled: full, onClick: () => pickItems(store, (it) => {
        if (doc.lines.length >= MAX_LINES) return;
        doc.lines.push({ itemId: it.id, description: it.name, qty: 1, unit: it.unit || 'ea', unitCents: Math.abs(Number(it.costCents) || 0), jobId: null, materialRequestIds: [] });
        drawLines(); changed('lines');
      }) })));
  };

  const sideHost = h('div', { class: 'stack' });
  const barHost = h('div');
  const setStatus = (status, extra = {}) => {
    ed.write({ status, ...extra }, { summary: `${doc.number} → ${status}` });
    drawAll();
  };
  const reqIds = () => [...new Set(doc.lines.flatMap((l) => l.materialRequestIds || []))];
  const cancel = async () => {
    const ids = reqIds();
    const back = store.list('materialRequests', (r) => ids.includes(r.id) && r.status === 'ordered');
    if (!(await ui.confirmDialog(`Cancel ${doc.number}?${back.length ? ` Its ${back.length} material request${back.length === 1 ? ' goes' : 's go'} back on the To order list.` : ''}`, { okLabel: 'Cancel order', title: 'Cancel the order?' }))) return;
    for (const r of back) store.update('materialRequests', r.id, requestAfterPoCancel(r), { summary: `back to order: ${doc.number} cancelled` });
    setStatus('cancelled');
  };
  // Restoring a cancelled order puts its requests back on it, unless one has been ordered since.
  const restore = () => {
    const ids = reqIds();
    const elsewhere = requestOrders(store);
    const again = store.list('materialRequests', (r) => ids.includes(r.id) && orderableRequest(r) && !elsewhere.has(r.id));
    const at = new Date().toISOString();
    for (const r of again) store.update('materialRequests', r.id, { status: 'ordered', orderedAt: at }, { summary: `ordered on ${doc.number}` });
    setStatus('draft');
    const gone = ids.length - again.length;
    if (gone) ui.toast(`${gone} of its material request${gone === 1 ? ' is' : 's are'} no longer waiting to be ordered: check the lines before placing it.`, 'info', 5000);
  };
  const enterBill = () => {
    ed.flush();
    const bills = store.list('bills', null, { omit: ['receipt'] });
    const draft = billFromPo(doc, { bills, settings: store.settings(), today: ui.today() });
    if (!draft.lines.length) { ui.toast('Everything on this order has been billed', 'info', 3500); return; }
    draft.dueDate = dueFromTerms(store.get('vendors', doc.vendorId)?.terms, draft.date) || draft.dueDate;
    const b = store.add('bills', draft);
    nav('#/purchasing/bills/' + b.id);
  };
  const copyText = async () => {
    ed.flush();
    const text = poText(doc, { vendor: store.get('vendors', doc.vendorId), company: store.settings().company?.name || '', jobs: jobMap(store), money });
    try { await navigator.clipboard.writeText(text); ui.toast('Copied: paste it into an email or the supplier’s order form', 'success', 3500); } catch { ui.download(`${doc.number || 'purchase-order'}.txt`, text, 'text/plain'); }
  };
  const drawSide = () => {
    const st = doc.status || 'draft';
    const problems = poProblems(doc);
    const billed = poBilled(doc, store.list('bills', null, { omit: ['receipt'] }));
    const total = poTotalCents(doc);
    const row = (label, v, cls) => h('div', { class: ['totals-row', cls] }, h('span', null, label), h('span', { class: 'num' }, v));
    const place = () => { if (problems.length) { ui.toast(problems[0], 'error', 4000); return; } setStatus('open'); ui.toast(`${doc.number} placed`, 'success'); };
    // The one big action: place a draft; enter the supplier's bill for an open order.
    ui.clear(barHost);
    const copy = { label: '', icon: 'copy', title: 'Copy for the supplier', onClick: copyText };
    if (st === 'draft') barHost.append(ui.actionBar({ label: 'Place order', icon: 'check', onClick: place, dataset: { primary: 'place' } }, copy));
    else if (poOpen(doc)) barHost.append(ui.actionBar({ label: 'Enter bill', icon: 'receipt', onClick: enterBill, dataset: { primary: 'bill' } }, copy));
    h(ui.clear(sideHost), null,
      h('section', { class: 'pu-status-card', 'aria-label': 'Status' },
        h('div', { class: 'card pu-card stack' },
          h('div', { class: 'row' }, h('strong', null, 'Status'), h('span', { class: 'grow' }), qboBadge(ctx, 'purchaseOrders', doc.id, { record: doc }), statusBadge(ui, st, PO_STATUS_LABEL)),
          st === 'draft' && problems.length ? h('ul', { class: 'pu-problems' }, problems.map((p) => h('li', { class: 'block' }, p))) : null),
        ui.listGroup({ className: 'pu-side-actions' },
          st === 'open' ? ui.listRow({ icon: 'send', tone: 'blue', title: 'Mark sent', onClick: () => setStatus('sent', { sentAt: new Date().toISOString() }) }) : null,
          poOpen(doc) && openReceiptLines([doc]).length ? ui.listRow({ icon: 'truck', tone: 'teal', title: 'Mark received', subtitle: 'What arrived, line by line', onClick: () => {
            ed.flush();
            receiveSheet(ctx, { poId: doc.id, onDone: () => { const cur = store.get('purchaseOrders', id); if (cur) doc.lines = cur.lines || []; drawLines(); drawSide(); } });
          } }) : null,
          poOpen(doc) ? ui.listRow({ icon: 'check', tone: 'green', title: 'Close', subtitle: 'Everything is in and billed', onClick: () => setStatus('closed', { closedAt: new Date().toISOString() }) }) : null,
          st === 'closed' ? ui.listRow({ icon: 'undo', tone: 'gray', title: 'Reopen', onClick: () => setStatus('open', { closedAt: null }) }) : null,
          st === 'cancelled' ? ui.listRow({ icon: 'undo', tone: 'gray', title: 'Restore', subtitle: 'Back to a draft', onClick: restore }) : null,
          ui.listRow({ icon: 'copy', tone: 'gray', title: 'Copy for the supplier', subtitle: 'To paste into an email or their order form', onClick: copyText }),
          doc.jobId ? ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open job', value: store.get('jobs', doc.jobId)?.number || null, href: '#/jobs/' + doc.jobId }) : null)),
      h('section', { class: 'card pu-card pu-after' }, h('h3', null, 'Totals'), h('div', { class: 'totals' },
        row('Order (before tax)', money(total), 'grand'),
        row('Billed so far', money(billed.billedCents)),
        billed.billIds.length ? h('div', { class: 'stack pu-billed' }, billed.billIds.map((bid) => {
          const b = store.get('bills', bid);
          return b ? h('a', { href: '#/purchasing/bills/' + bid }, `${kindLabel(b)} ${b.number || ui.fmtDate(b.date)} · ${money(billTotals(b).totalCents)}`) : null;
        })) : null)));
    drawDanger();
  };

  const remove = async () => {
    if (doc.status !== 'draft') { ui.toast('Only a draft can be deleted. Cancel the order instead; it stays on record.', 'error', 4000); return; }
    if (!(await ui.confirmDialog(`Delete ${doc.number}?`, { okLabel: 'Delete' }))) return;
    ed.stop();
    store.remove('purchaseOrders', id);
    nav('#/purchasing/orders');
  };

  const bannerHost = h('div');
  const drawBanner = () => {
    ui.clear(bannerHost);
    if (readOnly()) bannerHost.append(h('div', { class: 'card money-void' }, statusBadge(ui, doc.status, PO_STATUS_LABEL), ' This order is read-only.'));
  };
  // Only a draft can be deleted (a placed order is cancelled and stays on record): a red row, last.
  const dangerHost = h('div');
  const drawDanger = () => {
    ui.clear(dangerHost);
    const st = doc.status || 'draft';
    if (!['draft', 'open', 'sent'].includes(st)) return;
    dangerHost.append(ui.listGroup({ className: 'pu-danger', footer: st === 'draft' ? null : 'A cancelled order stays on record; its material requests go back on the To order list.' },
      ui.listRow({ title: 'Cancel order', danger: true, onClick: cancel }),
      st === 'draft' ? ui.listRow({ title: 'Delete purchase order', danger: true, onClick: remove, dataset: { puDelete: id } }) : null));
  };
  const drawAll = () => { wasReadOnly = readOnly(); drawBanner(); drawHeader(); drawLines(); drawSide(); };

  drawAll();
  root.append(ui.page({
    title: doc.number || 'Purchase order',
    subtitle: [vendorName(store.get('vendors', doc.vendorId)), doc.date ? ui.fmtDate(doc.date) : null].filter(Boolean).join(' · ') || null,
    back: { href: '#/purchasing/orders', label: 'Orders' }, className: 'pu-doc-page',
  },
  h('div', { class: 'doc-layout' },
    h('div', { class: 'stack' },
      bannerHost,
      h('section', { class: 'card pu-card', 'aria-label': 'Details' }, headerHost),
      h('section', { class: 'card pu-card' }, h('h3', null, 'Lines'), linesHost),
      h('div', { class: 'pu-danger-host' }, dangerHost)),
    h('aside', { class: 'doc-side' }, sideHost)),
  barHost));
  return () => {
    ed.stop();
    // "New purchase order" and straight back out: nothing was filled in, so nothing is kept.
    const cur = store.get('purchaseOrders', id);
    if (ctx.query.fresh && blankPurchaseOrder(cur)) { store.remove('purchaseOrders', id); returnPoNumber(store, cur.number); }
  };
}

// ---------- receiving (r1-get-paid.md 6.6; Materials, Inventory and the PO screen) ----------

/**
 * "Receive": what arrived against open purchase orders, without prices. Signed in, it goes through
 * the server's receiving route (it needs a connection): the PO's received quantity, a receive move at
 * the PO price, the location's stock and the item's moving average, written by the server. In the
 * demo it is recorded on this device (no average cost). `poId`, `jobId` or `locationId` narrow the list.
 */
export function receiveSheet(ctx, { poId = null, jobId = null, locationId = null, onDone = null } = {}) {
  ensureStyles();
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const locs = store.list('locations').sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const load = async () => {
    if (auth.synced) {
      const q = jobId ? `?jobId=${encodeURIComponent(jobId)}` : locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
      return (await ctx.app.api.get(`/api/v1/receiving${q}`)).lines;
    }
    return openReceiptLines(store.list('purchaseOrders'), { jobId, stockOnly: Boolean(locationId) && !jobId });
  };
  load().then((all) => {
    const lines = all.filter((l) => !poId || l.poId === poId);
    if (!lines.length) { ui.toast('Nothing is waiting to be received', 'info'); return; }
    const qty = new Map();
    const dest = h('select', { name: 'destination' },
      h('option', { value: '' }, 'Onto the job on the order'),
      locs.map((l) => h('option', { value: l.id, selected: (locationId || (!jobId && lines.every((x) => !x.jobId) ? locs.find((x) => x.kind === 'shop')?.id : null)) === l.id }, `Into ${l.name}`)));
    const rows = lines.map((l) => {
      const input = h('input', { class: 'input num', type: 'number', step: 'any', min: '0', inputmode: 'decimal', value: '', placeholder: String(l.remaining), 'aria-label': `${l.description} received` });
      qty.set(l, input);
      return h('div', { class: 'rcv-line', dataset: { po: l.poId, line: String(l.index) } },
        h('div', null, h('strong', null, l.description || 'Material'), h('div', { class: 'muted pu-note' }, `${l.number} line ${l.index + 1}${l.supplier ? ` · ${l.supplier}` : ''} · received ${l.received} of ${l.ordered} ${l.unit || ''}`)),
        input);
    });
    const sheet = ui.openSheet({
      title: 'Receive material',
      body: h('div', { class: 'stack' },
        auth.synced ? null : h('p', { class: 'muted pu-note' }, 'Demo: recorded on this device only.'),
        h('label', { class: 'field' }, h('span', null, 'Where it goes'), dest),
        h('p', { class: 'muted pu-note' }, 'Type what arrived. Leave a line empty if it did not come. Material for a job can go straight onto the job; stock goes into a location.'),
        h('div', { class: 'rcv-lines' }, rows)),
      actions: [h('span', { class: 'grow' }), ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }), ui.button('Receive', { variant: 'primary', icon: 'check', onClick: () => submit() })],
    });
    async function submit() {
      const picked = lines.map((l) => ({ l, q: Number(qty.get(l).value) })).filter((x) => x.q > 0);
      if (!picked.length) { ui.toast('Type what arrived on at least one line', 'error'); return; }
      const toLocationId = dest.value || null;
      const byPo = new Map();
      for (const x of picked) { if (!byPo.has(x.l.poId)) byPo.set(x.l.poId, []); byPo.get(x.l.poId).push(x); }
      try {
        for (const [id, list] of byPo) {
          if (auth.synced) {
            await ctx.app.api.post(`/api/v1/receiving/${encodeURIComponent(id)}`, { lines: list.map((x) => ({ index: x.l.index, qty: x.q })), ...(toLocationId ? { toLocationId } : jobId ? { jobId } : {}) });
          } else {
            receiveLocally(store, id, list, { toLocationId, jobId, today: ui.today() });
          }
        }
      } catch (e) {
        ui.toast(e.code === 'offline' ? 'Receiving needs a connection. Try again when you are online.' : e.message || 'Could not record the receipt', 'error', 5000);
        return;
      }
      sheet.close();
      if (auth.synced) await ctx.app.sync?.syncNow?.().catch(() => {});
      ui.toast('Received', 'success');
      onDone?.();
    }
  }).catch((e) => ui.toast(e.code === 'offline' ? 'Receiving needs a connection. Try again when you are online.' : e.message || 'Could not load the orders', 'error', 5000));
}

/** Demo mode: the same receipt on this device (PO quantities, receive moves, stock). */
function receiveLocally(store, poId, list, { toLocationId, jobId, today }) {
  const po = store.get('purchaseOrders', poId);
  if (!po) return;
  const { lines, error } = receiveLines(po, list.map((x) => ({ index: x.l.index, qty: x.q })));
  if (error) throw new Error(error);
  for (const x of list) {
    const pl = po.lines[x.l.index];
    if (toLocationId && pl.itemId) {
      const r = applyMove(store, { type: 'receive', itemId: pl.itemId, toLocationId, qty: x.q, date: today, note: `${po.number || 'PO'} line ${x.l.index + 1}` });
      if (r.move) store.update('stockMoves', r.move.id, { use: 'receive', poId, poLineIndex: x.l.index }, { silent: true });
    } else {
      store.add('stockMoves', { itemId: pl.itemId || null, fromLocationId: null, toLocationId: null, jobId: jobId || pl.jobId || po.jobId || null, qty: x.q, use: 'receive', poId, poLineIndex: x.l.index, date: today, note: `${po.number || 'PO'} line ${x.l.index + 1}` });
    }
  }
  store.update('purchaseOrders', poId, { lines }, { summary: `${po.number} received` });
}

// ---------- purchase orders from material requests (modules/materials.js) ----------

/**
 * The "Create purchase order" sheet for selected material requests: pick the supplier for all of
 * them, or one per request; one PO is made per supplier, numbered PO-, and the requests are marked
 * ordered. Calls onDone(orders) after creating them.
 */
export function purchaseOrderSheet(ctx, requests, { onDone } = {}) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  ensureStyles();
  const list = requests.filter(orderableRequest);
  if (!list.length) { ui.toast('Pick requests that are waiting or to order', 'error'); return; }
  const items = new Map(store.list('items').map((i) => [i.id, i]));
  const jobs = jobMap(store);
  const chosen = new Map(list.map((r) => [r.id, '']));
  const rowsHost = h('div', { class: 'list pu-po-requests' });
  const drawRows = () => {
    ui.clear(rowsHost);
    for (const r of list) {
      const sel = vendorSelect(ctx, { value: chosen.get(r.id) || null, name: `vendor-${r.id}`, onPick: (v) => { chosen.set(r.id, v || ''); } });
      rowsHost.append(h('div', { class: 'list-row', dataset: { request: r.id } },
        h('span', { class: 'qty num' }, qtyText(r)),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, requestName(r, items)), h('div', { class: 'meta' }, jobLabel(jobs.get(r.jobId)))),
        h('label', { class: 'field pu-vendor-pick' }, h('span', { class: 'sr-only' }, 'Supplier'), sel)));
    }
  };
  const all = vendorSelect(ctx, { value: null, name: 'vendorAll', onPick: (v) => { for (const r of list) chosen.set(r.id, v || ''); drawRows(); } });
  drawRows();
  const sheet = ui.openSheet({
    title: `Purchase order · ${list.length} request${list.length === 1 ? '' : 's'}`, wide: true,
    body: h('div', { class: 'stack' },
      h('label', { class: 'field' }, h('span', null, 'Supplier for all'), all),
      h('p', { class: 'muted pu-note' }, 'Or pick a supplier per line: one purchase order is made for each supplier. Same items for the same job are added up. The requests are marked ordered.'),
      rowsHost),
    actions: [
      h('span', { class: 'grow' }),
      ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }),
      ui.button('Create purchase order', { variant: 'primary', icon: 'check', onClick: () => {
        if ([...chosen.values()].some((v) => !v)) { ui.toast('Pick a supplier for every request', 'error'); return; }
        const groups = ordersFromRequests(list, (r) => chosen.get(r.id), { items, today: ui.today() });
        // They are placed (open) at once, so they must be complete: a request with no quantity stops it.
        const vendorsNow = vendorMap(store);
        for (const g of groups) {
          const problems = poProblems(g.order);
          if (problems.length) { ui.toast(`${vendorName(vendorsNow.get(g.vendorId))}: ${problems[0]}`, 'error', 4500); return; }
        }
        const at = new Date().toISOString();
        const me = auth.current?.()?.id || null;
        const made = [];
        for (const g of groups) {
          const job = g.order.jobId ? jobs.get(g.order.jobId) : null;
          const po = store.add('purchaseOrders', { ...g.order, number: takePoNumber(store), shipTo: job?.address || '' });
          for (const rid of g.requestIds) store.update('materialRequests', rid, { status: 'ordered', orderedAt: at, handledBy: me }, { summary: `ordered on ${po.number}` });
          made.push(po);
        }
        sheet.close();
        const vendors = vendorMap(store);
        ui.toast(made.map((p) => `${p.number} for ${vendorName(vendors.get(p.vendorId))}`).join(', '), 'success', 4000);
        onDone?.(made);
        if (made.length === 1) nav('#/purchasing/orders/' + made[0].id);
      } }),
    ],
  });
  return sheet;
}

/** The PO numbers that cover each material request: Map requestId -> 'PO-5001'. */
export function requestOrders(store) {
  const out = new Map();
  for (const p of store.list('purchaseOrders')) {
    if (p.status === 'cancelled') continue;
    for (const l of p.lines || []) for (const rid of l.materialRequestIds || []) out.set(rid, p.number);
  }
  return out;
}
