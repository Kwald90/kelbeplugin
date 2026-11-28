// Month-end (#/monthend): the cutoff export for the accountant (docs/releases/r1-get-paid.md 8.3,
// docs/office/month-end.md). Computed on this device with lib/month-end.js: revenue accruals from WIP
// and unbilled T&M, received-not-billed, accrued payroll, holdback, deposits, on-account credit,
// disputes, self-assessed RST, bad-debt credit notes, inventory by location as of the cutoff, and a
// suggested journal with named accounts (reverse it on the 1st). Prints and exports CSV; nothing is
// pushed to QuickBooks. Office money roles only; Pro plan (the app hides the module otherwise).
// The screen: the cutoff, three summary tiles, each block as an inset grouped list (detail in sheets),
// the journal as rows, Export CSV in the action bar.
import { cutoff, cutoffCsv } from '../lib/month-end.js';
import { endOfLastMonth, dayIn, zoneFor } from '../lib/closing.js';
import { costSources, ensureStyles } from './reports.js';
import { summary, factSheet } from '../lib/money-ui.js';

export default {
  id: 'monthend',
  title: 'Month-end',
  icon: 'calendar',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    ensureStyles();
    const { ui, store, auth } = ctx;
    const { h } = ui;
    const host = h('div', { class: 'reports monthend' });
    root.append(host);
    if (!auth.seesMoney?.()) {
      host.append(ui.page({ title: 'Month-end' }, ui.empty({ icon: 'lock', title: 'Month-end is for the office' })));
      return;
    }
    const today = dayIn(new Date().toISOString(), zoneFor(store.settings()?.company?.province));
    let asOf = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.asOf || '') ? ctx.query.asOf : endOfLastMonth(today);
    const draw = () => {
      const c = cutoff({ ...costSources(store, ui), asOf });
      const m = (x) => ui.fmtMoney(x);
      const mw = (x) => ui.fmtMoney(x, { whole: true });
      const csvMoney = (x) => ui.centsToInput(x);
      const date = h('input', { type: 'date', name: 'asOf', value: asOf, class: 'mx-inline', 'aria-label': 'Cutoff' });
      date.addEventListener('change', () => { if (date.value) { asOf = date.value; draw(); } });
      const row = (label, value, o = {}) => ui.listRow({ title: label, value, chevron: false, ...o });
      // A detail list opens in a sheet: "3 jobs" → the jobs and their amounts.
      const more = (label, title, rows) => (rows.length ? ui.listRow({ title: label, onClick: () => factSheet(ui, { title, rows,
        actions: (close) => [h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: close })] }) }) : null);
      const ar = c.accruedRevenue;
      const inventoryTotal = c.inventory.reduce((s, x) => s + x.valueCents, 0);
      const exportCsv = () => { ui.download(`month-end-${asOf}.csv`, cutoffCsv(c, { money: csvMoney }), 'text/csv'); store.log('export', `Month-end cutoff ${asOf} exported`, 'settings'); };
      ui.clear(host).append(ui.page({ title: 'Month-end', subtitle: `What the accountant needs, as of ${ui.fmtDate(asOf)}`, className: 'is-reading mx-page monthend-page' },
        ui.listGroup({ className: 'me-cutoff', footer: 'A suggestion for your accountant: enter the journal as of the cutoff and reverse it on the 1st. Close the books on Books → Closing date once it is done. Nothing here goes to QuickBooks.' },
          ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Cutoff', accessory: date })),
        summary(ui, [
          { label: 'Not billed yet', value: mw(ar.wipUnderBilledCents + ar.tmUnbilledCents), hint: 'WIP and T&M' },
          { label: 'Payroll owed', value: mw(c.accruedPayroll.wagesCents + c.accruedPayroll.burdenCents), hint: 'with burden' },
          { label: 'Received', value: mw(c.accruedCost.receivedNotBilledCents), hint: 'not billed' },
        ], { label: 'Month-end summary' }),
        ui.listGroup({ header: 'Revenue not billed yet' },
          row('Under billed (fixed price, WIP)', m(ar.wipUnderBilledCents)), row('Over billed (fixed price, WIP)', m(ar.wipOverBilledCents)), row('T&M not billed yet', m(ar.tmUnbilledCents)),
          more(`${ar.rows.length} job${ar.rows.length === 1 ? '' : 's'}`, 'Revenue not billed, by job', ar.rows.map((x) => [`${x.number} ${x.title}`, x.underBilledCents ? `${m(x.underBilledCents)} under` : `${m(x.overBilledCents)} over`])),
          more(`${c.changeOrdersApprovedUnbilled.length} approved change order${c.changeOrdersApprovedUnbilled.length === 1 ? '' : 's'} not billed`, 'Approved change orders not billed (already in WIP’s contract)',
            c.changeOrdersApprovedUnbilled.map((x) => [`${x.number} ${x.title}`, m(x.amountCents)]))),
        ui.listGroup({ header: 'Received, not billed' },
          row('At the purchase-order price', m(c.accruedCost.receivedNotBilledCents)),
          more(`${c.accruedCost.rows.length} order line${c.accruedCost.rows.length === 1 ? '' : 's'}`, 'Received, not billed', c.accruedCost.rows.map((x) => [`${x.number} line ${x.index + 1}: ${x.description}`, m(x.cents), { multiline: true }]))),
        ui.listGroup({ header: 'Payroll not paid yet', footer: 'Hours worked on or before the cutoff that are in no exported payroll run.' },
          row('Wages', m(c.accruedPayroll.wagesCents)), row('Burden (CPP, EI, WCB…)', m(c.accruedPayroll.burdenCents)),
          row('Vacation pay', c.accruedPayroll.vacationCents ? m(c.accruedPayroll.vacationCents) : 'each cheque'), row('Holiday pay', c.accruedPayroll.holidayCents ? m(c.accruedPayroll.holidayCents) : 'each cheque'),
          more('By employee', 'Payroll not paid, by employee', c.accruedPayroll.rows.map((x) => [`${x.name || 'Someone'} (${ui.fmtNum(x.minutes / 60, 2)} h)`, m(x.wagesCents + x.burdenCents)]))),
        ui.listGroup({ header: 'Balances', footer: c.signedTicketsUnpriced ? `${c.signedTicketsUnpriced} signed or refused field ticket${c.signedTicketsUnpriced === 1 ? '' : 's'} not priced or billed yet.` : null },
          row('Holdback receivable', m(c.holdbackReceivableCents)), row('Customer deposits not applied', m(c.depositsUnappliedCents)), row('On-account credit', m(c.onAccountCreditCents)),
          row('Disputed', m(c.disputedCents)), row('RST to self-assess this month', m(c.rstSelfAssessCents)),
          more(`${c.badDebtCreditNotes.length} bad-debt credit note${c.badDebtCreditNotes.length === 1 ? '' : 's'}`, 'Bad-debt credit notes (GST and RST relief: ask the accountant)',
            c.badDebtCreditNotes.map((x) => [`${x.number} ${ui.fmtDate(x.issueDate)}`, m(x.totalCents)]))),
        ui.listGroup({ header: 'Inventory by location', footer: 'Quantity there on the cutoff at the moving average then (Inventory → Valuation).' },
          c.inventory.map((x) => row(x.name, m(x.valueCents))), row('Total', m(inventoryTotal))),
        c.journal.length ? ui.listGroup({ header: 'Journal (suggested; reverse on the 1st)', className: 'mx-list me-journal' },
          c.journal.map((j) => ui.listRow({ title: j.account, subtitle: j.memo || null, multiline: true, chevron: false,
            value: j.debitCents ? `Dr ${m(j.debitCents)}` : j.creditCents ? `Cr ${m(j.creditCents)}` : '' })))
          : ui.empty({ icon: 'check', title: 'Nothing to accrue', text: 'No accruals at this cutoff.', compact: true }),
        ui.actionBar({ label: 'Export CSV', icon: 'download', onClick: exportCsv, dataset: { primary: 'export' } },
          { label: '', icon: 'printer', title: 'Print', onClick: () => window.print() })));
    };
    draw();
    let pending = null;
    const later = () => { clearTimeout(pending); pending = setTimeout(draw, 150); };
    const offs = ['jobs', 'invoices', 'payments', 'timeEntries', 'payrollRuns', 'bills', 'purchaseOrders', 'stockMoves', 'items', 'settings'].map((coll) => store.on(coll, later));
    return () => { offs.forEach((f) => f()); clearTimeout(pending); };
  },
};
