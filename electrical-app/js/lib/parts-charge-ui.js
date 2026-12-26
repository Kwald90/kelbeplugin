// Parts & prices: bill a customer for what a project bought (#/parts/charge/:jobId), at cost plus a
// markup, and add bought parts to any invoice (pickBought, the "Parts bought" button in Invoices).
// The invoice is a draft in Invoices, with the company's logo, taxes and terms, and stays editable there.
import { jobLabel } from './job-focus.js';
import { note, plural, summary } from './money-ui.js';
import { chargeInvoice, chargeLine, chargeRows, lineTotal, partLine, sellCents, toMarkup } from './parts-charge.js';
import { fmtUnitPrice, partMatches, unitLabel } from './parts.js';
import { jobHref, partsOf, planHas, qtyUnit, searchSheet, sources, vendorNames } from './parts-ui.js';
import { newDocTax } from './tax.js';
import { jobRates } from './tm.js';

/** May this person make customer invoices here (the switch, the plan and the role)? */
export const canCharge = (ctx) => ctx.on('invoices') && planHas(ctx, 'invoices') && ctx.auth.can('invoices');

function markupField(ui, value, onChange) {
  const { h } = ui;
  const input = h('input', { type: 'text', inputmode: 'decimal', class: 'input pt-fact', name: 'markup', value: String(value), 'aria-label': 'Markup percent', autocomplete: 'off' });
  input.addEventListener('input', () => { const v = toMarkup(input.value); input.toggleAttribute('aria-invalid', v == null); if (v != null) onChange(v); });
  return ui.listRow({ title: 'Markup', subtitle: 'Added to what you paid', accessory: h('span', { class: 'pt-pct' }, input, h('span', { 'aria-hidden': 'true' }, '%')), chevron: false });
}

export function renderCharge(root, ctx, param) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const jobId = param === 'none' ? null : param, job = jobId ? store.get('jobs', jobId) : null;
  const host = h('div');
  const back = { href: jobHref(jobId), label: 'Project' };
  root.append(ui.page({ title: 'Bill the customer', subtitle: job ? jobLabel(job) : null, back, className: 'pt-charge is-reading' }, host));
  if (!job || !canCharge(ctx)) { host.append(ui.empty({ icon: 'briefcase', title: job ? 'Customer invoices are off' : 'Project not found', text: job ? 'Customer invoices aren’t in your plan or are turned off in Settings.' : 'It may have been deleted.', action: ui.button('Parts & prices', { href: '#/parts/jobs' }) })); return undefined; }

  const { rows, billed } = chargeRows(jobId, sources(store), store.list('invoices'));
  if (!rows.length) {
    host.append(ui.empty({ icon: 'check', title: billed ? 'Everything here is billed' : 'Nothing bought for this project yet', text: billed ? `${plural(billed, 'purchase')} on this project ${billed === 1 ? 'is' : 'are'} on an invoice already. Void that invoice to bill them again.` : 'File a supplier invoice on this project first.', action: ui.button(billed ? 'Invoices' : 'Add an invoice', { variant: 'primary', href: billed ? '#/invoices' : '#/parts' }) }));
    return undefined;
  }
  let markup = jobRates(job, store.settings()).markupPct, clientId = job.clientId || null, style = 'each', busy = false;
  const on = new Set(rows.filter((r) => r.costCents > 0).map((r) => r.key));
  const picked = () => rows.filter((r) => on.has(r.key));
  const tiles = h('div'), list = h('ul', { class: 'pt-lines' }), bar = h('div'), who = h('div'), allBox = h('input', { type: 'checkbox', 'aria-label': 'All parts' });

  const totals = () => { const p = picked(), cost = p.reduce((s, r) => s + r.costCents, 0), price = p.reduce((s, r) => s + lineTotal(chargeLine(r, markup)), 0); return { n: p.length, cost, price }; };
  const drawTotals = () => {
    const t = totals();
    ui.clear(tiles).append(summary(ui, [{ label: 'You paid', value: ui.fmtMoney(t.cost), hint: 'before tax' }, { label: 'Markup', value: ui.fmtMoney(markup ? t.price - t.cost : 0), hint: markup ? `${markup}%` : 'at cost, prices to the cent' }, { label: 'Customer pays', value: ui.fmtMoney(t.price), hint: 'plus tax', tone: 'accent', dataset: { tile: 'price' } }]));
    allBox.checked = t.n === rows.length; allBox.indeterminate = t.n > 0 && t.n < rows.length;
    ui.clear(bar).append(ui.actionBar({ label: t.n ? `Make the invoice, ${ui.fmtMoney(t.price)}` : 'Pick what to bill', icon: 'receipt', disabled: !t.n || t.price <= 0 || busy, onClick: make }));
  };
  const drawRows = () => ui.clear(list).append(...rows.map((r) => {
    const l = chargeLine(r, markup), tick = h('input', { type: 'checkbox', checked: on.has(r.key), 'aria-label': `Bill ${r.name}` });
    const li = h('li', { class: ['pt-line', 'pt-charge-line', on.has(r.key) ? null : 'is-out'], dataset: { charge: r.key } }, h('label', { class: 'pt-tick' }, tick),
      h('div', { class: 'pt-line-main' }, h('div', { class: 'pt-line-top' }, h('span', { class: 'pt-line-name' }, r.name), h('span', { class: 'pt-line-amt' }, ui.fmtMoney(lineTotal(l))),
        h('span', { class: 'pt-line-sub' }, [r.kind === 'other' ? 'Freight or other' : qtyUnit(r.qty, r.unit), l.qty === 1 && r.qty !== 1 ? 'one amount' : `${ui.fmtMoney(l.unitCents)}${r.unit && r.kind !== 'other' ? ` / ${unitLabel(r.unit)}` : ''}`, `you paid ${ui.fmtMoney(r.costCents)}`].join(' · ')))));
    tick.addEventListener('change', () => { if (tick.checked) on.add(r.key); else on.delete(r.key); li.classList.toggle('is-out', !tick.checked); drawTotals(); });
    return li;
  }));
  allBox.addEventListener('change', () => { on.clear(); if (allBox.checked) for (const r of rows) on.add(r.key); drawRows(); drawTotals(); });
  const drawWho = () => {
    const c = clientId ? store.get('clients', clientId) : null;
    ui.clear(who).append(ui.listGroup({ header: 'Invoice', footer: job.clientId ? null : 'The customer is saved on the project too.' },
      ui.listRow({ title: 'Customer', value: c?.name || 'Pick the customer', onClick: pickClient, dataset: { chargeClient: '1' } }),
      markupField(ui, markup, (v) => { markup = v; drawRows(); drawTotals(); }),
      (() => { const s = h('select', { class: 'mx-inline', 'aria-label': 'What the customer sees' }, [['each', 'Each part and its price'], ['one', 'One amount for materials']].map(([v, t]) => h('option', { value: v, selected: v === style }, t))); s.addEventListener('change', () => { style = s.value; }); return ui.listRow({ title: 'Shows', accessory: s, chevron: false }); })()));
  };
  async function pickClient() {
    const id = await searchSheet(ui, { title: 'Which customer?', placeholder: 'Name, phone or email', emptyText: 'Try another word, or add the customer.', search: (q) => {
      const n = q.toLowerCase(), found = store.list('clients').filter((c) => !n || [c.name, c.phone, c.email].some((x) => String(x || '').toLowerCase().includes(n))).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).slice(0, 100);
      return [...(ctx.auth.can('clients') ? [{ id: '+', title: 'New customer', icon: 'plus', tone: 'green' }] : []), ...found.map((c) => ({ id: c.id, title: c.name || 'No name', subtitle: c.address || c.email || null, icon: 'user', tone: 'blue' }))];
    } });
    if (id === '+') { const { openClientSheet } = await import('../modules/clients.js'); openClientSheet(ctx, null, { onSaved: (c) => { clientId = c.id; drawWho(); } }); return; }
    if (id) { clientId = id; drawWho(); }
  }
  async function make() {
    if (busy) return;
    if (!clientId) { ui.toast('Pick the customer first', 'warning'); pickClient(); return; }
    busy = true;
    const { termsDays, termsFields } = await import('../modules/invoices.js');
    const s = store.settings(), client = store.get('clients', clientId), today = ui.today();
    if (!job.clientId) store.update('jobs', job.id, { clientId }, { summary: `${job.number || 'Job'}: customer` });
    const made = chargeInvoice(picked(), { markupPct: markup, oneLine: style === 'one' ? `Materials for ${job.title || job.number || 'the project'}` : '' });
    const inv = store.add('invoices', { number: store.nextNumber('invoice'), clientId, jobId: job.id, estimateId: null, status: 'draft', title: job.title || '', ...made, ...newDocTax(s, today, { job, client }), issueDate: today, dueDate: ui.today(termsDays(client, job)), notes: '', ...termsFields(s) });
    ui.toast(`${inv.number} is a draft. Check it, then send or print it.`, 'success', 4000);
    nav(`#/invoices/${inv.id}`);
  }
  drawWho(); drawRows(); drawTotals();
  host.append(...[tiles, who, billed ? note(ui, `${plural(billed, 'purchase')} already on an invoice ${billed === 1 ? 'is' : 'are'} left out.`) : null,
    h('section', { class: 'ios-group', 'aria-label': 'Parts to bill' }, h('div', { class: 'ios-group-header' }, h('h2', null, `Parts (${rows.length})`), h('label', { class: 'pt-all' }, allBox, 'All')), list, h('p', { class: 'ios-group-footer' }, 'The customer never sees what you paid.')),
    h('div', { class: 'pt-bar' }, bar)].filter(Boolean));
  return undefined;
}

/** Pick from everything ever bought, at its last price plus a markup. onPick(line) for each tap. */
export function pickBought(ctx, { job = null, onPick }) {
  const { ui, store } = ctx;
  const { h } = ui;
  const parts = partsOf(ctx).filter((p) => p.last?.price > 0), names = vendorNames(store);
  let markup = jobRates(job, store.settings()).markupPct, q = '';
  const list = h('div');
  const draw = () => {
    const rows = parts.filter((p) => partMatches(p, q, { vendorNames: names })).slice(0, 80);
    ui.clear(list).append(rows.length ? ui.listGroup({ footer: parts.length > 80 && !q ? 'The latest 80. Type to find any other.' : null }, rows.map((p) => ui.listRow({ icon: 'plus', tone: 'green', title: p.name, subtitle: `${p.partNos[0] ? `${p.partNos[0]} · ` : ''}you paid ${fmtUnitPrice(p.last.price)}${p.unit ? ` / ${unitLabel(p.unit)}` : ''}${names.get(p.last.vendorId) || p.last.supplier ? ` at ${names.get(p.last.vendorId) || p.last.supplier}` : ''}`, value: ui.fmtMoney(sellCents(p, markup)), chevron: false, dataset: { bought: p.key }, onClick: () => { onPick(partLine(p, markup)); ui.toast(`${p.name} added`, 'success', 1400); } })))
      : ui.empty({ compact: true, icon: 'search', title: parts.length ? 'No part matches' : 'No parts bought yet', text: parts.length ? 'Try part of the name, a part number or a supplier.' : 'File a supplier invoice in Parts & prices first.' }));
  };
  draw();
  const s = ui.openSheet({ title: 'Parts bought', subtitle: 'At the last price you paid, plus your markup', detent: 'large',
    body: h('div', { class: 'stack' }, ui.listGroup({}, markupField(ui, markup, (v) => { markup = v; draw(); })), ui.searchField({ placeholder: 'Part, number or supplier', onInput: (v) => { q = v; draw(); } }), list),
    actions: [ui.button('Done', { variant: 'primary', onClick: () => s.close() })], initialFocus: matchMedia('(pointer: coarse)').matches ? null : 'input[type=search]' });
  s.el?.classList?.add('pt-grouped');
  return s;
}
