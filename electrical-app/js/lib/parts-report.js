// The project cost report: what a job cost, on paper or as a PDF. reportData() is pure; reportNode() lays
// it out. It shows only on paper (css/parts.css), beside the breakdown it is made from (parts-jobs-ui.js).
import { plural } from './money-ui.js';
import { fmtUnitPrice } from './parts.js';
import { qtyUnit, usTotal } from './parts-ui.js';

const LABOUR = /\blabou?r\b|^(?:travel|mileage|services?)\s*(?:[-–:]|$)/i;
/** Work and travel a subcontractor billed, not something bought. Read from the line's own words. */
export const isLabour = (p) => [p?.name, p?.partNo].some((s) => LABOUR.test(String(s || '').trim()));

const sum = (list) => list.reduce((s, x) => s + (x.cents ?? x.costCents ?? 0), 0);

/** Before-tax spending by month, or by year when it covers more than two years: [{ key, cents }], oldest first. */
export function byPeriod(dated) {
  const add = (len) => { const m = new Map(); for (const d of dated) { const k = String(d.date || '').slice(0, len); if (k.length === len) m.set(k, (m.get(k) || 0) + d.cents); } return [...m].map(([key, cents]) => ({ key, cents })).sort((a, b) => a.key.localeCompare(b.key)); };
  const months = add(7);
  if (!months.length) return [];
  // A month with nothing bought is shown as nothing, so the list reads as a calendar.
  const at = (k) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5)) - 1, from = at(months[0].key), n = at(months.at(-1).key) - from + 1;
  if (n > 24) return add(4);
  const has = new Map(months.map((m) => [m.key, m.cents]));
  return Array.from({ length: n }, (_, i) => { const key = `${Math.floor((from + i) / 12)}-${String(((from + i) % 12) + 1).padStart(2, '0')}`; return { key, cents: has.get(key) || 0 }; });
}

/** Everything on the report, adding up to the cent: a row covers what has no part or quantity of its own. */
export function reportData({ parts, shelf, other, bills, suppliers, dated, totals: t }) {
  const labour = parts.filter(isLabour), materials = parts.filter((p) => !isLabour(p));
  const labourCents = sum(labour), materialCents = t.materialCents - labourCents, dates = dated.map((d) => d.date).filter(Boolean).sort();
  return {
    parts: materials, labour, shelf, other, bills, suppliers, periods: byPeriod(dated), taxes: Object.entries(t.taxes).filter(([, c]) => c),
    restCents: materialCents - sum(materials), materialCents, labourCents, shelfCents: t.shelfCents, otherCents: t.otherCents, taxCents: t.taxCents,
    beforeTaxCents: t.totalCents - t.taxCents, totalCents: t.totalCents, from: dates[0] || null, to: dates.at(-1) || null,
  };
}

const share = (cents, all) => { const p = all > 0 ? (cents / all) * 100 : 0; return p > 0 && p < 0.1 ? '<0.1%' : `${p.toFixed(1)}%`; };
const LOGO = /^data:image\/(?:png|jpeg|webp|gif);base64,/;

/** The report as a node. `about` is the job's client and address, `company` the settings' company. */
export function reportNode(ui, r, { title, about = [], company = {}, onJob = true }) {
  const { h } = ui, money = (c) => ui.fmtMoney(c), day = (d) => (d ? ui.fmtDate(d, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const td = (v, right) => h('td', { class: right ? 'num' : null }, v);
  const table = (heads, rows, foot, cls) => h('table', { class: ['pt-rep-table', cls] },
    h('thead', null, h('tr', null, heads.map(([x, right]) => h('th', { scope: 'col', class: right ? 'num' : null }, x)))), h('tbody', null, rows, foot ? h('tr', { class: 'is-total' }, foot) : null));
  const section = (name, note, ...body) => h('section', { class: 'pt-rep-section' }, h('h2', null, name), note ? h('p', { class: 'pt-rep-note' }, note) : null, body);
  const fig = (label, cents, hint, main) => h('div', { class: ['pt-rep-fig', main ? 'is-main' : null] }, h('span', null, label), h('strong', null, money(cents)), hint ? h('small', null, hint) : null);
  const bars = (rows) => { const top = Math.max(1, ...rows.map((x) => x.cents)); return h('table', { class: 'pt-rep-bars' }, h('tbody', null, rows.map((x) => h('tr', null, td(x.label), h('td', { class: 'pt-rep-bar', 'aria-hidden': 'true' }, h('i', { style: { width: x.cents > 0 ? `${Math.max(0.4, (x.cents / top) * 100).toFixed(1)}%` : '0' } })), td(money(x.cents), 1), td(share(x.cents, r.beforeTaxCents), 1))))); };
  const month = (k) => (k.length === 4 ? k : ui.fmtDate(`${k}-01`, { year: 'numeric', month: 'short' }));
  const price = (p) => (p.low == null ? '' : Math.abs(p.high - p.low) < 0.00005 ? fmtUnitPrice(p.high) : `${fmtUnitPrice(p.low)} to ${fmtUnitPrice(p.high)}`);
  const work = (p) => (p.partNo && p.partNo !== p.name && LABOUR.test(p.partNo) ? p.partNo : p.name);
  const shelfName = onJob ? 'From the shelf' : 'Moved to jobs from the shelf';
  const adds = [['Materials', r.materialCents], ['Labour and travel', r.labourCents], [shelfName, r.shelfCents], ['Freight and other charges', r.otherCents]].filter(([, c]) => c);
  return h('article', { class: 'pt-report' },
    h('header', { class: 'pt-rep-top' },
      h('div', null, LOGO.test(company.logo || '') ? h('img', { src: company.logo, alt: '' }) : null, h('strong', null, company.name || ''), h('span', null, [company.address, company.phone].filter(Boolean).join(' · '))),
      h('div', null, h('strong', null, 'Project cost report'), h('span', null, `Printed ${day(ui.today())}`))),
    h('h1', null, title),
    h('p', { class: 'pt-rep-about' }, [...about, r.from ? (r.from === r.to ? day(r.from) : `${day(r.from)} to ${day(r.to)}`) : null, plural(r.bills.length, 'invoice')].filter(Boolean).join(' · ')),
    h('div', { class: 'pt-rep-figs' },
      fig('Total cost', r.totalCents, r.taxCents ? 'tax included' : 'before tax', true), fig('Materials', r.materialCents, plural(r.parts.length, 'part')),
      r.labourCents ? fig('Labour and travel', r.labourCents, 'billed by others') : null, r.shelfCents ? fig(shelfName, r.shelfCents, plural(r.shelf.length, 'item')) : null,
      r.otherCents ? fig('Freight and other', r.otherCents) : null, fig('Tax', r.taxCents, r.taxes.map(([k]) => k).join(', ') || 'none on the invoices')),
    h('div', { class: 'pt-rep-two' }, section('How it adds up', null, table([['Cost'], ['Amount', 1], ['Share', 1]],
      [...adds.map(([a, c]) => h('tr', null, td(a), td(money(c), 1), td(share(c, r.totalCents), 1))),
        h('tr', { class: 'is-sub' }, td('Before tax'), td(money(r.beforeTaxCents), 1), td(share(r.beforeTaxCents, r.totalCents), 1)),
        ...r.taxes.map(([k, c]) => h('tr', null, td(k), td(money(c), 1), td(share(c, r.totalCents), 1)))], [td('Total cost'), td(money(r.totalCents), 1), td('100.0%', 1)])),
    r.suppliers.length ? section('By supplier', 'Before tax.', bars(r.suppliers.map((s) => ({ label: s.name, cents: s.cents })))) : null),
    r.periods.length > 1 ? section(r.periods[0].key.length === 4 ? 'By year' : 'By month', 'Before tax, by invoice date.', bars(r.periods.map((p) => ({ label: month(p.key), cents: p.cents })))) : null,
    r.labour.length ? section('Labour and travel', 'Before tax.', table([['Work'], ['Quantity', 1], ['Rate', 1], ['Cost', 1]], r.labour.map((p) => h('tr', null, td(work(p)), td(qtyUnit(p.qty, p.unit), 1), td(price(p), 1), td(money(p.costCents), 1))), [td('Labour and travel'), td(''), td(''), td(money(r.labourCents), 1)])) : null,
    r.parts.length || r.restCents ? section(`Materials (${r.parts.length})`, 'Biggest cost first, before tax. Two prices are the lowest and the highest paid.', table([['Part'], ['Number'], ['Quantity', 1], ['Price', 1], ['Cost', 1]],
      [...r.parts.map((p) => h('tr', null, td(p.name), td(p.partNo || ''), td(qtyUnit(p.qty, p.unit), 1), td(price(p), 1), td(money(p.costCents), 1))), r.restCents ? h('tr', null, td('Lines with no part or quantity'), td(''), td(''), td(''), td(money(r.restCents), 1)) : null],
      [td('Materials'), td(''), td(''), td(''), td(money(r.materialCents), 1)], 'is-parts')) : null,
    r.shelf.length ? section('From the shelf', 'Taken off shelf stock for this job, at what it cost, before tax.', table([['Item'], ['Quantity', 1], ['Cost', 1]], r.shelf.map((p) => h('tr', null, td(p.name), td(qtyUnit(p.qty, p.unit), 1), td(money(p.costCents), 1))), [td('From the shelf'), td(''), td(money(r.shelfCents), 1)])) : null,
    r.other.length ? section('Freight and other charges', 'Before tax.', table([['Charge'], ['Supplier'], ['Invoice'], ['Cost', 1]], r.other.map((o) => h('tr', null, td(o.name), td(o.supplier), td(o.bill.number || ''), td(money(o.cents), 1))), [td('Freight and other charges'), td(''), td(''), td(money(r.otherCents), 1)])) : null,
    r.bills.length ? section(`Invoices (${r.bills.length})`, 'Newest first. This job’s share of each, before tax.', table([['Date'], ['Supplier'], ['Invoice'], ['Note'], ['Cost', 1]],
      r.bills.map((b) => h('tr', null, td(day(b.bill.date)), td(b.name), td(b.bill.number || ''), td([b.part, usTotal(b.bill) && 'paid in US dollars', b.cents < 0 && 'credit'].filter(Boolean).join(', ')), td(money(b.cents), 1))), [td('Invoices'), td(''), td(''), td(''), td(money(sum(r.bills)), 1)])) : null);
}
