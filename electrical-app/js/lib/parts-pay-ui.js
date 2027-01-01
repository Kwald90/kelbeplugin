// Parts & prices: To pay (#/parts/pay). Every supplier invoice not paid yet, by supplier. Tap to tick one, a
// supplier, the next 50 or everything that shows, then mark them paid together; undo right after, or later under
// Paid. Only the record changes: no money moves. With QuickBooks connected, QuickBooks says what is paid.
import { toCSV } from './csv.js';
import { isLocked, locksFrom, zoneFor } from './closing.js';
import { moneyFormatter } from './money.js';
import { plural } from './money-ui.js';
import { PAY_CSV, SORTS, bySupplier, canUnpay, dueChanges, filterRows, groupRows, matchNumbers, nextRows, paidPatch, payCsvRow, payRows, rangeOf, sumOf, unpaidPatch } from './parts-pay.js';
import { billHref, shortDate } from './parts-ui.js';
import { PAID_WITH, PAID_WITH_LABEL, billOutstanding, billTotals } from './purchasing.js';
import { allowedFor, billPaidBy, qboStatusCache } from './qbo-ui.js';

const SOME = 50; // the "next 50" button
const STEP = 50; // rows a supplier shows before "show more"
/** Kept while the app is open, so looking at one invoice and coming back keeps the ticks. */
const KEEP = { view: 'open', q: '', vendorId: '', when: 'all', sort: 'old', picked: new Set(), last: null };
const TERMS = ['Net 10', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'Net 90', 'End of month', 'End of next month'];

/** "Cheque 1042", "Credit card", or null when nobody said. */
export const paidHow = (ui, p) => [PAID_WITH_LABEL[p?.method] || null, p?.number || p?.reference].filter(Boolean).join(' ') || null;

/**
 * Who says a bill is paid: asks once whether QuickBooks does. Resolves { all: 'quickbooks' | 'quickbooks_later' | null,
 * of(id) } ; of() is the same for one bill (linked to QuickBooks while the company is not connected).
 */
export async function whoSaysPaid(ctx) {
  if (!allowedFor(ctx, { plan: false })) return { all: null, of: () => null };
  try {
    const s = await qboStatusCache.status();
    const all = billPaidBy(s, null);
    const states = all || s?.available === false ? {} : await qboStatusCache.records('bills').catch(() => ({}));
    return { all, of: (id) => all || billPaidBy(s, states[id] || null) };
  } catch { return { all: null, of: () => null }; }
}

/** Write it on each bill that is still to pay. Returns what was marked, for Undo. */
function markPaid(ctx, ids, pay) {
  const { store } = ctx, done = [];
  let cents = 0;
  for (const id of ids) {
    const b = store.get('bills', id);
    if (!b || !billOutstanding(b)) continue;
    store.update('bills', id, paidPatch(pay), { summary: `${b.number || 'Invoice'} marked paid` });
    done.push(id); cents += billTotals(b).totalCents;
  }
  return { ids: done, cents, ...pay };
}
function markUnpaid(ctx, ids) {
  const { store } = ctx;
  let n = 0;
  for (const id of ids) {
    const b = store.get('bills', id);
    if (!canUnpay(b)) continue;
    store.update('bills', id, unpaidPatch(), { summary: `${b.number || 'Invoice'} marked unpaid` });
    n++;
  }
  return n;
}

/** When and how they were paid. onDone({ ids, cents, date, method, number }). */
export function paySheet(ctx, rows, onDone) {
  const { ui, store } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings()), sums = bySupplier(rows), one = rows.length === 1;
  const sheet = ui.formSheet({
    title: one ? `Mark ${rows[0].number || 'this invoice'} paid` : `Mark ${rows.length} invoices paid`, submitLabel: one ? 'Mark paid' : `Mark ${rows.length} paid`,
    fields: [
      { label: 'Paid on', name: 'date', type: 'date', value: ui.today(), required: true, max: ui.today() },
      { label: 'Paid with', name: 'method', type: 'select', value: '', options: [{ value: '', label: 'Not said' }, ...PAID_WITH.map((m) => ({ value: m, label: PAID_WITH_LABEL[m] }))] },
      { label: 'Cheque or reference number', name: 'number', placeholder: 'If you want to keep it', span: true },
    ],
    extra: h('div', { class: 'pt-paysum' }, h('ul', null, sums.slice(0, 8).map((s) => h('li', null, h('span', null, s.supplier), h('span', { class: 'muted' }, plural(s.count, 'invoice')), h('strong', { class: 'num' }, money(s.cents)))),
      sums.length > 8 ? h('li', null, h('span', null, `${sums.length - 8} more suppliers`), h('span'), h('strong', { class: 'num' }, money(sums.slice(8).reduce((t, s) => t + s.cents, 0)))) : null,
      sums.length > 1 ? h('li', { class: 'is-total' }, h('span', null, 'Together'), h('span', { class: 'muted' }, plural(rows.length, 'invoice')), h('strong', { class: 'num' }, money(sumOf(rows)))) : null),
    h('p', { class: 'muted' }, 'This only marks them here. Fishtape doesn’t send any money.')),
    onSubmit: (v) => { onDone(markPaid(ctx, rows.map((r) => r.id), { date: v.date, method: v.method || null, number: v.number })); },
  });
  sheet.el?.classList?.add('pt-paysheet');
}

/** Mark one invoice paid from its own page, after asking QuickBooks' part. */
export async function payOne(ctx, billId) {
  const { ui, store } = ctx;
  const who = (await whoSaysPaid(ctx)).of(billId);
  if (who) { ui.toast('Pay this one in QuickBooks. It shows as paid here when QuickBooks says so.', 'info', 5000); return; }
  const [row] = payRows({ bills: [store.get('bills', billId)], vendors: store.list('vendors'), today: ui.today() });
  if (row) paySheet(ctx, [row], (r) => ui.toast(r.ids.length ? 'Marked paid' : 'It was already paid', 'success'));
}
export async function unpayOne(ctx, billId) {
  const { ui } = ctx;
  if ((await whoSaysPaid(ctx)).of(billId)) { ui.toast('QuickBooks says this one is paid. Change it there.', 'info', 5000); return; }
  if (markUnpaid(ctx, [billId])) ui.toast('Back on the To pay list', 'success');
}

/** A supplier's terms, and the due dates of their unpaid invoices that don't have one of their own. */
function termsSheet(ctx, vendorId) {
  const { ui, store } = ctx;
  const v = store.get('vendors', vendorId);
  if (!v) return;
  const s = store.settings(), locks = locksFrom(s, store.list('payrollRuns')), zone = zoneFor(s.company?.province);
  const old = v.terms || '', options = [...new Set([...TERMS, old].filter(Boolean))];
  ui.formSheet({
    title: `When are they due?`, submitLabel: 'Save',
    fields: [{ label: `Terms at ${v.name || v.companyName || 'this supplier'}`, name: 'terms', type: 'select', value: old || 'Net 30', options: [{ value: '', label: 'On the invoice date' }, ...options.map((t) => ({ value: t, label: /^net \d+$/i.test(t) ? `${t} (days after the invoice date)` : t }))], span: true, hint: 'Used for new invoices, and for unpaid ones with no due date of their own.' }],
    onSubmit: (f) => {
      const changes = dueChanges(store.list('bills', null, { omit: ['receipt'] }), { vendorId, terms: f.terms, oldTerms: old, locked: (b) => isLocked(locks, 'bills', b, { zone }) });
      if (f.terms !== old) store.update('vendors', vendorId, { terms: f.terms }, { summary: `${v.name || 'Supplier'}: terms ${f.terms || 'none'}` });
      for (const c of changes) store.update('bills', c.id, { dueDate: c.dueDate }, { summary: 'due date from the supplier’s terms' });
      ui.toast(changes.length ? `Due date set on ${plural(changes.length, 'invoice')}` : 'Saved', 'success');
    },
  });
}

export function payView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings()), today = ui.today();
  const top = h('div'), tools = h('div'), list = h('div', { class: 'pt-paylist' }), bar = h('div', { class: 'pt-bar' });
  const el = h('div', { class: 'pt-pay' }, top, tools, list, bar);
  const shown = new Map(); // supplier (or payment) -> rows it shows
  let all = [], rows = [], groups = [], onPage = new Map(), heads = [], who = { all: null, of: () => null }, lastTick = null, shift = false, busy = false, gone = false, timer = null;
  const paid = () => KEEP.view === 'paid';
  const can = (r) => !r.locked && !who.of(r.id);
  const picks = () => all.filter((r) => KEEP.picked.has(r.id) && can(r));

  const read = () => payRows({ bills: store.list('bills', null, { omit: ['receipt'] }), vendors: store.list('vendors'), today, paid: paid() });
  const set = (list_, on) => { for (const r of list_) if (can(r)) { if (on) KEEP.picked.add(r.id); else KEEP.picked.delete(r.id); } };

  /** Ticks, group boxes and the bar follow what is picked, without drawing the list again. */
  function sync() {
    for (const [id, x] of onPage) { const on = KEEP.picked.has(id); x.row.classList.toggle('is-picked', on); x.box.checked = on; }
    for (const x of heads) { const free = x.rows.filter(can), n = free.filter((r) => KEEP.picked.has(r.id)).length; x.box.checked = n > 0 && n === free.length; x.box.indeterminate = n > 0 && n < free.length; x.box.disabled = !free.length; }
    drawBar();
  }
  function drawBar() {
    const p = picks(), hidden = p.filter((r) => !rows.includes(r)).length;
    ui.clear(bar);
    el.classList.toggle('has-bar', p.length > 0);
    if (!p.length) return;
    bar.append(h('div', { class: 'pt-paybar' },
      h('p', { class: 'pt-paybar-note', role: 'status' }, h('strong', null, `${p.length} ticked`), h('span', { class: 'num' }, money(sumOf(p))), hidden ? h('span', null, `${hidden} not showing`) : null),
      ui.actionBar(paid() ? { label: `Mark ${p.length} unpaid`, icon: 'undo', onClick: unpay, dataset: { pay: 'undo' } } : { label: `Mark ${p.length} paid`, icon: 'check', onClick: pay, dataset: { pay: 'go' } },
        { label: 'Clear', onClick: () => { KEEP.picked.clear(); sync(); } })));
  }
  function pay() {
    const p = picks();
    paySheet(ctx, p, (r) => {
      KEEP.picked.clear(); KEEP.last = r.ids.length ? r : null;
      if (r.ids.length < p.length) ui.toast(`${p.length - r.ids.length} changed meanwhile and were left alone`, 'warning', 4000);
      draw(); top.scrollIntoView({ block: 'nearest' });
    });
  }
  async function unpay() {
    const p = picks();
    if (p.length > 1 && !(await ui.confirmDialog(`${plural(p.length, 'invoice')}, ${money(sumOf(p))}, will be back on the To pay list.`, { title: 'Mark them unpaid?', okLabel: 'Mark unpaid', danger: false }))) return;
    busy = true;
    const n = markUnpaid(ctx, p.map((r) => r.id));
    busy = false; KEEP.picked.clear(); KEEP.last = null;
    ui.toast(`${plural(n, 'invoice')} back on the To pay list`, 'success'); draw();
  }
  function undo() {
    const n = markUnpaid(ctx, KEEP.last.ids);
    KEEP.last = null;
    ui.toast(`Undone. ${plural(n, 'invoice')} back on the list`, 'success'); draw();
  }
  function pasteSheet() {
    ui.formSheet({
      title: 'Tick from a list', submitLabel: 'Tick them',
      fields: [{ label: 'Paste the invoice numbers', name: 'numbers', type: 'textarea', rows: 8, span: true, required: true, placeholder: 'One on each line', hint: 'From a supplier’s statement or an email. Dates and amounts beside them don’t matter.' }],
      onSubmit: (v) => {
        const m = matchNumbers(v.numbers, all, payRows({ bills: store.list('bills', null, { omit: ['receipt'] }), vendors: store.list('vendors'), today, paid: true }));
        const hit = all.filter((r) => m.found.includes(r.id));
        set(hit, true);
        if (hit.some((r) => !rows.includes(r))) { KEEP.q = ''; KEEP.vendorId = ''; KEEP.when = 'all'; }
        draw();
        const left = [...m.missing.map((t) => [t, 'Not in Fishtape']), ...m.unclear.map((t) => [t, 'More than one invoice has this number']), ...m.paid.map((t) => [t, 'Already paid'])];
        if (left.length) {
          const s = ui.openSheet({ title: `${hit.length} ticked, ${left.length} not`, body: ui.listGroup({}, left.slice(0, 100).map(([t, why]) => ui.listRow({ title: t, subtitle: why, multiline: true }))) });
          s.el?.classList?.add('pt-grouped');
        } else ui.toast(`${plural(hit.length, 'invoice')} ticked, ${money(sumOf(hit))}`, 'success');
      },
    });
  }

  function drawTop() {
    const open = paid() ? payRows({ bills: store.list('bills', null, { omit: ['receipt'] }), vendors: [], today }) : all, late = open.filter((r) => r.overdue);
    const L = KEEP.last;
    ui.clear(top).append(...[
      L ? ui.statusCard({ tone: 'success', icon: 'check', eyebrow: 'Marked paid', title: `${plural(L.ids.length, 'invoice')}, ${money(L.cents)}`, meta: [shortDate(ui, L.date), paidHow(ui, L)].filter(Boolean).join(' · '), action: ui.button('Undo', { icon: 'undo', onClick: undo }), secondary: ui.button('OK', { variant: 'ghost', onClick: () => { KEEP.last = null; drawTop(); } }), dataset: { payDone: String(L.ids.length) } })
        : ui.statusCard({ tone: late.length ? 'warning' : open.length ? 'neutral' : 'success', icon: open.length ? 'dollar' : 'check', eyebrow: 'To pay', title: open.length ? money(sumOf(open)) : 'Nothing to pay', meta: open.length ? [plural(open.length, 'invoice'), late.length ? `${money(sumOf(late))} overdue (${late.length})` : 'none overdue'].join(' · ') : 'Every filed invoice is marked paid.', dataset: { payOpen: String(open.length) } }),
      who.all ? h('p', { class: 'ios-group-footer', dataset: { payQbo: '1' } }, 'QuickBooks keeps track of what is paid. Pay these there, and they show as paid here by themselves.') : null].filter(Boolean));
  }
  function drawTools() {
    const pick = (label, value, options, on) => { const s = h('select', { class: 'pt-payfilter', 'aria-label': label, onChange: () => { on(s.value); shown.clear(); drawList(); } }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t))); return s; };
    const vendors = [...new Map(all.map((r) => [r.vendorId || 'none', r.supplier]))].sort((a, b) => a[1].localeCompare(b[1]));
    const months = [...new Set(all.map((r) => r.date.slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))].sort().reverse();
    const name = (m) => ui.fmtDate(`${m}-01`, { month: 'long', year: 'numeric' });
    if (KEEP.vendorId && !vendors.some(([id]) => id === KEEP.vendorId)) KEEP.vendorId = '';
    if (/:/.test(KEEP.when) && !months.includes(KEEP.when.split(':')[1])) KEEP.when = 'all';
    ui.clear(tools).append(
      ui.segmented([{ id: 'open', label: 'To pay' }, { id: 'paid', label: 'Paid' }], KEEP.view, (v) => { KEEP.view = v; KEEP.picked.clear(); KEEP.when = 'all'; KEEP.vendorId = ''; shown.clear(); lastTick = null; draw(); }, { label: 'Which invoices', className: 'pt-payview' }),
      h('div', { class: 'pt-paytools' }, ui.searchField({ placeholder: 'Number, supplier, amount', label: 'Search invoices', value: KEEP.q, onInput: (v) => { KEEP.q = v; shown.clear(); drawList(); } }),
        pick('Supplier', KEEP.vendorId, [['', 'All suppliers'], ...vendors], (v) => { KEEP.vendorId = v; }),
        pick('When', KEEP.when, [['all', 'Any date'], ...(paid() ? [] : [['overdue', 'Overdue'], ['week', 'Due in 7 days']]), ...months.map((m) => [`before:${m}`, `Up to the end of ${name(m)}`]), ...months.map((m) => [`month:${m}`, `Only ${name(m)}`])], (v) => { KEEP.when = v; }),
        pick('Order', KEEP.sort, SORTS.filter((s) => !paid() || s.id !== 'due').map((s) => [s.id, s.label]), (v) => { KEEP.sort = v; })));
  }
  const rowEl = (r) => {
    const free = can(r);
    const box = h('input', { type: 'checkbox', checked: KEEP.picked.has(r.id), disabled: !free, 'aria-label': `${r.supplier} ${r.number}, ${money(r.cents)}`, onChange: (e) => {
      const on = e.target.checked, ids = groups.flatMap((g) => g.rows.map((x) => x.id));
      const many = shift && lastTick ? new Set(rangeOf(ids, lastTick, r.id)) : new Set([r.id]);
      set(rows.filter((x) => many.has(x.id)), on); lastTick = r.id; sync();
    } });
    const sub = paid() ? [shortDate(ui, r.date), r.supplier] : [shortDate(ui, r.date), r.due && r.due !== r.date ? `due ${shortDate(ui, r.due)}` : null, r.po ? `PO ${r.po}` : null];
    const row = h('div', { class: ['pt-payrow', KEEP.picked.has(r.id) ? 'is-picked' : null, free ? null : 'is-fixed'], role: 'listitem', dataset: { payRow: r.id } },
      h('label', { class: 'pt-payrow-main' }, h('span', { class: 'pt-tick' }, free ? box : ui.icon('lock', 16)),
        h('span', { class: 'pt-payrow-text' }, h('span', { class: 'pt-payrow-no' }, r.number || 'No number', r.overdue ? ui.badge('Overdue', 'danger') : null), h('span', { class: 'pt-payrow-sub' }, sub.filter(Boolean).join(' · '))),
        h('span', { class: 'pt-payrow-amt num' }, money(r.cents), r.usCents == null ? null : h('small', null, `US ${money(r.usCents)}`))),
      h('a', { class: 'pt-payrow-open', href: billHref(r.id), title: 'Open this invoice', 'aria-label': `Open ${r.number || 'this invoice'}` }, ui.icon('chevron-right', 18)));
    row.addEventListener('click', (e) => { shift = e.shiftKey; }, true);
    if (free) onPage.set(r.id, { row, box });
    return row;
  };
  function drawList() {
    rows = filterRows(all, { q: KEEP.q, vendorId: KEEP.vendorId, when: KEEP.when, today });
    groups = groupRows(rows, { sort: KEEP.sort, paid: paid() });
    onPage = new Map(); heads = [];
    ui.clear(list);
    if (!all.length) { list.append(paid() ? ui.empty({ icon: 'check', title: 'Nothing is marked paid yet', text: 'Tick invoices under To pay and mark them paid. They show here, by payment.' }) : ui.empty({ icon: 'file-text', title: 'Nothing to pay', text: 'Filed supplier invoices show here until they are marked paid.', action: ui.button('Invoices', { href: '#/parts' }) })); drawBar(); return; }
    if (!rows.length) { list.append(ui.empty({ compact: true, icon: 'search', title: 'No invoices match', text: 'Try another word, supplier or date.', action: ui.button('Show all', { onClick: () => { Object.assign(KEEP, { q: '', vendorId: '', when: 'all' }); drawTools(); drawList(); } }) })); drawBar(); return; }
    const ordered = groups.flatMap((g) => g.rows), free = ordered.filter(can);
    list.append(h('div', { class: 'pt-payquick' }, h('span', { class: 'muted' }, `${plural(rows.length, 'invoice')}, ${money(sumOf(rows))}`),
      who.all ? null : h('span', { class: 'row' },
        free.length ? ui.button(`Tick all ${free.length}`, { size: 'sm', onClick: () => { set(free, true); sync(); } }) : null,
        free.length > SOME ? ui.button(`Next ${SOME}`, { size: 'sm', title: `Tick the next ${SOME} that are not ticked`, onClick: () => { const n = nextRows(free, KEEP.picked, SOME); set(n, true); sync(); if (n.length) ui.toast(`${n.length} more ticked`); } }) : null,
        paid() ? null : ui.button('From a list', { size: 'sm', icon: 'file-text', onClick: pasteSheet })),
      ui.button('CSV', { size: 'sm', variant: 'ghost', icon: 'download', title: 'Download this list as a spreadsheet', onClick: () => ui.download(`${paid() ? 'Paid' : 'To pay'} ${today}.csv`, `\uFEFF${toCSV([PAY_CSV, ...ordered.map(payCsvRow)])}`, 'text/csv;charset=utf-8') })));
    for (const g of groups) {
      const n = shown.get(g.key) || STEP, v = !paid() && g.vendorId ? store.get('vendors', g.vendorId) : null;
      const title = paid() ? [g.paidOn ? `Paid ${shortDate(ui, g.paidOn)}` : 'Paid', paidHow(ui, g)].filter(Boolean).join(', ') : g.supplier;
      const box = h('input', { type: 'checkbox', 'aria-label': `Tick all of ${title}`, onChange: (e) => { set(g.rows, e.target.checked); sync(); } });
      heads.push({ rows: g.rows, box });
      list.append(h('section', { class: 'ios-group pt-paygroup', 'aria-label': title, dataset: { payGroup: g.key } },
        h('div', { class: 'pt-payhead' }, h('label', { class: 'pt-payhead-main' }, h('span', { class: 'pt-tick' }, who.all ? null : box), h('span', { class: 'pt-payrow-text' }, h('span', { class: 'pt-payhead-name' }, title), h('span', { class: 'pt-payrow-sub' }, [plural(g.rows.length, 'invoice'), g.overdue ? `${g.overdue} overdue` : null].filter(Boolean).join(' · '))), h('span', { class: 'pt-payrow-amt num' }, money(g.cents))),
          v ? h('button', { type: 'button', class: 'pt-text-btn', onClick: () => termsSheet(ctx, v.id), 'aria-label': `Terms at ${g.supplier}: ${v.terms || 'not set'}` }, v.terms || 'Set terms') : null),
        h('div', { class: 'ios-list', role: 'list' }, g.rows.slice(0, n).map(rowEl),
          g.rows.length > n ? ui.listRow({ title: `Show ${Math.min(STEP, g.rows.length - n)} more`, subtitle: `${g.rows.length - n} left`, icon: 'chevron-down', tone: 'gray', chevron: false, onClick: () => { shown.set(g.key, n + STEP); drawList(); } }) : null)));
    }
    sync();
  }
  function draw() {
    all = read();
    const ids = new Set(all.map((r) => r.id));
    for (const id of KEEP.picked) if (!ids.has(id)) KEEP.picked.delete(id);
    drawTop(); drawTools(); drawList();
  }
  draw();
  whoSaysPaid(ctx).then((w) => { who = w; if (!gone && (w.all || all.some((r) => w.of(r.id)))) { for (const r of all) if (w.of(r.id)) KEEP.picked.delete(r.id); draw(); } });
  // One redraw for many changes at once (fifty marked paid, a sync), and never under someone typing.
  const later = () => { if (busy) return; clearTimeout(timer); timer = setTimeout(() => { if (gone) return; if (tools.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { all = read(); drawTop(); drawList(); } else draw(); }, 200); };
  const offs = ['bills', 'vendors'].map((c) => store.on(c, later));
  return { el, off: () => { gone = true; clearTimeout(timer); offs.forEach((f) => f()); } };
}
