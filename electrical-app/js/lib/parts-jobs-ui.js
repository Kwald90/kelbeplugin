// Parts & prices: what each job bought (#/parts/jobs) and one job's breakdown (#/parts/jobs/:id):
// its cost, the parts used with their prices, the suppliers and the invoices. Worked out from the filed
// invoices line by line, so an invoice split across jobs counts on each for its share.
import { toCSV } from './csv.js';
import { isOpenJob, jobLabel } from './job-focus.js';
import { canCharge } from './parts-charge-ui.js';
import { plural, summary } from './money-ui.js';
import { fmtUnitPrice, jobParts, jobShelfRows, jobTotals, jobsWithParts, unitLabel } from './parts.js';
import { reportData, reportNode } from './parts-report.js';
import { itemPath } from './shelf.js';
import { NO_JOB, billHref, jobHref, pagedList, partHref, qtyText, qtyUnit, shortDate, sources, usTotal, vendorNames } from './parts-ui.js';

const jobName = (store, id) => (id ? jobLabel(store.get('jobs', id)) || 'A deleted job' : NO_JOB);

export function jobsView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const all = jobsWithParts(sources(store)).map((t) => ({ ...t, job: t.jobId ? store.get('jobs', t.jobId) : null, name: jobName(store, t.jobId) }));
  if (!all.length) return { el: ui.empty({ icon: 'briefcase', title: 'No job costs yet', text: 'File a supplier invoice on a job, or put single items on one, and the total shows here.', action: ui.button('Add an invoice', { variant: 'primary', href: '#/parts' }) }), off: () => {} };
  let q = '', which = all.some((x) => x.job && isOpenJob(x.job)) ? 'open' : 'all';
  const list = h('div');
  const draw = () => {
    const n = q.trim().toLowerCase();
    const rows = all.filter((x) => (n ? `${x.name} ${x.job?.address || ''}`.toLowerCase().includes(n) : which === 'all' || !x.jobId || (x.job && isOpenJob(x.job))));
    ui.clear(list).append(rows.length ? pagedList(ui, rows, (x) => ui.listRow({ icon: x.jobId ? 'briefcase' : 'box', tone: x.jobId ? 'orange' : 'gray', title: x.name, subtitle: [x.lines ? [plural(x.lines, 'item'), x.bills ? plural(x.bills, 'invoice') : null].filter(Boolean).join(' on ') : null, x.shelfCents ? (x.jobId ? `${ui.fmtMoney(x.shelfCents)} from the shelf` : `${ui.fmtMoney(-x.shelfCents)} moved to jobs`) : null].filter(Boolean).join(' · '), value: ui.fmtMoney(x.totalCents), href: jobHref(x.jobId), dataset: { partsJob: x.jobId || 'none' } }), { footer: 'Tax included, as printed on the invoices.' }) : ui.empty({ compact: true, icon: 'search', title: 'No job matches' }));
  };
  draw();
  return { el: h('div', null, all.length > 6 ? ui.searchField({ placeholder: 'Find a job', onInput: (v) => { q = v; draw(); } }) : null, ui.segmented([{ id: 'open', label: 'Open jobs' }, { id: 'all', label: 'All jobs' }], which, (w) => { which = w; draw(); }, { label: 'Jobs', className: 'mx-seg pt-gap' }), list), off: () => {} };
}

/** Everything one job's page, CSV and print need. */
function breakdown(store, jobId) {
  const src = sources(store), names = vendorNames(store);
  const parts = jobParts(jobId, src), totals = jobTotals(jobId, src);
  const bills = [], bySupplier = new Map(), other = [], dated = [];
  const add = (id, name, cents) => { const s = bySupplier.get(id || name) || { name, cents: 0, count: 0 }; s.cents += cents; s.count++; bySupplier.set(id || name, s); };
  for (const b of src.bills) {
    if (!['open', 'paid'].includes(b.status)) continue;
    const mine = (b.lines || []).filter((l) => (l.jobId || b.jobId || null) === jobId);
    if (!mine.length) continue;
    const cents = mine.reduce((s, l) => s + (l.amountCents || 0), 0), name = names.get(b.vendorId) || 'Unknown supplier';
    bills.push({ bill: b, name, cents, part: mine.length < b.lines.length ? `${mine.length} of ${b.lines.length} lines` : null });
    add(b.vendorId, name, cents); dated.push({ date: b.date, cents });
    for (const l of mine) if (l.costType && l.costType !== 'material') other.push({ name: l.description || 'Other', cents: l.amountCents || 0, bill: b, supplier: name });
  }
  for (const r of src.history) for (const x of r.rows || []) if (x.jobId === jobId) { add(x.vendorId, names.get(x.vendorId) || x.supplier || 'Unknown supplier', x.amountCents || 0); dated.push({ date: x.date, cents: x.amountCents || 0 }); }
  bills.sort((a, b) => String(b.bill.date).localeCompare(String(a.bill.date)));
  return { parts, totals, bills, other, dated, shelf: jobShelfRows(jobId, src), suppliers: [...bySupplier.values()].sort((a, b) => b.cents - a.cents) };
}

const priceRange = (p) => (p.low == null ? '' : Math.abs(p.high - p.low) < 0.00005 ? fmtUnitPrice(p.high) : `${fmtUnitPrice(p.low)} to ${fmtUnitPrice(p.high)}`);

export function renderJob(root, ctx, param) {
  const { ui, store, auth } = ctx;
  const { h } = ui;
  const jobId = param === 'none' ? null : param;
  const wrap = h('div', { class: 'pt-paper' });
  root.append(wrap);
  let sort = 'cost', q = '', later = null;
  const draw = () => {
    clearTimeout(later);
    const job = jobId ? store.get('jobs', jobId) : null, title = jobName(store, jobId), d = breakdown(store, jobId), t = d.totals;
    const tax = Object.entries(t.taxes).filter(([, c]) => c);
    ui.clear(wrap);
    if (!t.lines && !d.shelf.length) {
      wrap.append(ui.page({ title, back: { href: '#/parts/jobs', label: 'Jobs' } }, ui.empty({ icon: 'box', title: 'Nothing bought for this job yet', text: 'Open an invoice and put the whole of it, or single items, on this job.', action: ui.button('Add an invoice', { variant: 'primary', href: '#/parts' }) })));
      return;
    }
    const list = h('div'), r = reportData(d);
    // On paper this page is the report, whoever asks: the Print button, Ctrl+P or the phone's Share menu. It waits
    // on the page so a phone that prints later still finds it, and is made after the screen has been drawn.
    const paper = h('div', { class: 'print-only' });
    const makeReport = () => { clearTimeout(later); if (!paper.firstChild) paper.append(reportNode(ui, r, { title, about: [job?.clientId ? store.get('clients', job.clientId)?.name : null, job?.address], company: store.settings().company, onJob: Boolean(jobId) })); };
    later = setTimeout(makeReport, 300);
    const csv = () => ui.download(`${title.replace(/[^\w .-]+/g, ' ').trim().slice(0, 60)} parts.csv`, `﻿${toCSV([['Part', 'Part number', 'Quantity', 'Unit', 'Lowest price', 'Highest price', 'Cost'], ...d.parts.map((p) => [p.name, p.partNo || '', p.qty, unitLabel(p.unit), p.low ?? '', p.high ?? '', (p.costCents / 100).toFixed(2)]), ...d.shelf.map((p) => [`${p.name} (from the shelf)`, '', p.qty, p.unit, '', '', (p.costCents / 100).toFixed(2)]), ...d.other.map((o) => [o.name, '', '', '', '', '', (o.cents / 100).toFixed(2)]), ...tax.map(([k, c]) => [k, '', '', '', '', '', (c / 100).toFixed(2)]), t.shelfCents < 0 ? ['Moved to jobs from the shelf', '', '', '', '', '', (t.shelfCents / 100).toFixed(2)] : null, ['Total', '', '', '', '', '', (t.totalCents / 100).toFixed(2)]].filter(Boolean))}`, 'text/csv');
    const drawParts = () => {
      const n = q.trim().toLowerCase();
      const rows = r.parts.filter((p) => !n || `${p.name} ${p.partNo || ''}`.toLowerCase().includes(n));
      if (sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name)); if (sort === 'qty') rows.sort((a, b) => b.qty - a.qty);
      ui.clear(list).append(rows.length ? pagedList(ui, rows, (p) => ui.listRow({ icon: 'box', tone: p.itemId ? 'blue' : 'gray', title: p.name, subtitle: `${qtyUnit(p.qty, p.unit)} at ${priceRange(p)}${p.partNo ? ` · ${p.partNo}` : ''}`, value: ui.fmtMoney(p.costCents), href: partHref(p.key), multiline: true })) : ui.empty({ compact: true, icon: 'search', title: 'No part matches' }));
    };
    const pick = h('select', { class: 'mx-inline', 'aria-label': 'Sort by' }, [['cost', 'Biggest cost'], ['qty', 'Biggest quantity'], ['name', 'Name']].map(([v, l]) => h('option', { value: v, selected: v === sort }, l)));
    pick.addEventListener('change', () => { sort = pick.value; drawParts(); });
    drawParts();
    wrap.append(ui.page({ title, subtitle: job?.address || null, back: { href: '#/parts/jobs', label: 'Jobs' }, className: 'pt-job', actions: [job && canCharge(ctx) ? ui.button('Bill the customer', { icon: 'receipt', variant: 'primary', href: `#/parts/charge/${encodeURIComponent(job.id)}` }) : null, ui.button('Print', { icon: 'printer', title: 'The cost report, on paper or as a PDF', onClick: () => { makeReport(); window.print(); } }), ui.button('CSV', { icon: 'download', title: 'Download the parts', onClick: csv })].filter(Boolean) },
      summary(ui, [{ label: 'Total cost', value: ui.fmtMoney(t.totalCents), hint: t.taxCents ? 'tax included' : 'before tax' }, d.parts.length || !t.shelfCents ? { label: 'Parts', value: ui.fmtMoney(r.materialCents), hint: plural(r.parts.length, 'part') } : null, r.labourCents ? { label: 'Labour and travel', value: ui.fmtMoney(r.labourCents), hint: 'billed by others' } : null, t.shelfCents ? { label: jobId ? 'From shelf' : 'Moved to jobs', value: ui.fmtMoney(t.shelfCents), hint: jobId ? plural(d.shelf.length, 'item') : 'taken off the shelf' } : null, t.otherCents ? { label: 'Freight and other', value: ui.fmtMoney(t.otherCents) } : null, t.taxCents || d.parts.length ? { label: 'Tax', value: ui.fmtMoney(t.taxCents), hint: tax.map(([k]) => k).join(' and ') || null } : null]),
      ...(r.parts.length ? [h('div', { class: 'pt-head-row' }, h('h2', null, 'Parts used'), pick), r.parts.length > 12 ? ui.searchField({ placeholder: 'Find a part', onInput: (v) => { q = v; drawParts(); }, value: q }) : null, list] : []),
      r.labour.length ? ui.listGroup({ header: 'Labour and travel', footer: 'Before tax.' }, r.labour.map((p) => ui.listRow({ icon: 'users', tone: 'orange', title: p.name, multiline: true, subtitle: `${qtyUnit(p.qty, p.unit)} at ${priceRange(p)}${p.partNo && p.partNo !== p.name ? ` · ${p.partNo}` : ''}`, value: ui.fmtMoney(p.costCents), href: partHref(p.key) }))) : null,
      d.shelf.length ? ui.listGroup({ header: 'From the shelf', footer: 'Taken off your shelf stock for this job, at what it cost, before tax.' }, d.shelf.map((p) => ui.listRow({ icon: 'layers', tone: 'green', title: p.name, multiline: true, subtitle: `${qtyUnit(p.qty, p.unit)} · ${shortDate(ui, p.lastDate)}`, value: ui.fmtMoney(p.costCents), href: ctx.on('shelf') && store.get('items', p.itemId) ? itemPath(p.itemId) : null, dataset: { shelfUse: p.itemId } }))) : null,
      d.other.length ? ui.listGroup({ header: 'Freight and other' }, d.other.map((o) => ui.listRow({ icon: 'truck', tone: 'gray', title: o.name, subtitle: o.supplier, value: ui.fmtMoney(o.cents), href: billHref(o.bill.id) }))) : null,
      d.suppliers.length ? ui.listGroup({ header: 'By supplier', footer: 'Before tax.' }, d.suppliers.map((s) => ui.listRow({ title: s.name, value: ui.fmtMoney(s.cents) }))) : null,
      d.bills.length ? ui.listGroup({ header: `Invoices (${d.bills.length})`, footer: 'This job’s share of each, before tax.' }, d.bills.map((b) => ui.listRow({ icon: 'file-text', tone: 'blue', title: [b.name, b.bill.number].filter(Boolean).join(' '), subtitle: [shortDate(ui, b.bill.date), b.part, usTotal(b.bill) && 'paid in US dollars'].filter(Boolean).join(' · '), value: ui.fmtMoney(b.cents), href: billHref(b.bill.id) }))) : null,
      job && auth.can('jobs') ? ui.listGroup({}, ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open the job', href: `#/jobs/${job.id}` })) : null), paper);
  };
  draw();
  const offs = ['bills', 'items', 'jobs', 'priceHistory', 'stockMoves'].map((c) => store.on(c, draw));
  return () => { clearTimeout(later); offs.forEach((f) => f()); };
}
