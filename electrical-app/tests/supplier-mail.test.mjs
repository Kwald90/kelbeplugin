// Supplier invoices by email (js/lib/supplier-mail.js, docs/office/supplier-email.md): reading
// EECOL-style invoices, order confirmations, counter receipts, forwarded mail and credit memos
// (fixtures in tests/fixtures/supplier-mail, all made up), matching the PO to a job, the supplier
// record and the sender, the bill it makes, dedupe keys, the Automatic day stop, billable lines on a
// T&M invoice (lib/tm.js), and the phone leaving a PO-billed stop alone (lib/auto-day.js).
// Run: node --test electrical-app/tests/*.test.mjs
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../js/lib/supplier-mail.js';
import { unbilledTm, buildTmInvoice } from '../js/lib/tm.js';
import { billTotals } from '../js/lib/purchasing.js';
import * as A from '../js/lib/auto-day.js';
import { store } from '../js/store.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-mail/${name}`, import.meta.url), 'utf8');
const EECOL = { from: 'invoices@eecol.com', fromName: 'EECOL Invoicing', sentAt: '2026-11-27T18:05:00Z' };
const lines = (p) => p.lines.map((l) => [l.qty, l.uom, l.partNo, l.description, l.unitCents, l.amountCents]);

describe('reading supplier documents', () => {
  test('an EECOL invoice (PDF text): header fields, lines priced per each, per 100 and per 1000, totals that add up', () => {
    const p = S.parseSupplierText(fixture('eecol-invoice.txt'), EECOL);
    assert.deepEqual(p.supplier, { key: 'eecol', name: 'EECOL Electric', by: 'domain' });
    assert.equal(p.branch, '023 CALGARY NORTH', 'the fuller branch wins over the letterhead "#023"');
    assert.equal(p.po, 'SMITH RES');
    assert.equal(p.number, 'IN0451234');
    assert.equal(p.orderNumber, 'SO0987654');
    assert.equal(p.account, '100245');
    assert.equal(p.date, '2026-11-27');
    assert.equal(p.time, '10:42', 'the time comes from the order date');
    assert.deepEqual(lines(p), [
      [4, 'EA', 'BRK-QO120', 'SQ D QO 1P 20A BREAKER', 1245, 4980],
      [75, 'M', 'NMD90-14-2-75M', 'NMD90 14/2 COIL 75M', 119, 8918], // $1,189.00 per 1000 m
      [2, 'EA', 'RSB-1G', '1G ROBERTSON BOX DEVICE BOX STEEL - 3 ON BACKORDER', 310, 620], // shipped 2 of 5; the wrapped line joins it
      [100, 'FT', 'EMT-12', '1/2" EMT CONDUIT 10FT', 63, 6250], // $62.50 per 100 ft
    ]);
    assert.equal(p.subtotalCents, 20768);
    assert.deepEqual(p.taxes, [{ id: 'GST', label: 'GST', cents: 1038 }]);
    assert.equal(p.totalCents, 21806, 'the GST registration number is not an amount');
    assert.equal(p.addsUp, true);
    assert.equal(p.paid, false);
    assert.equal(p.credit, false);
    assert.deepEqual(p.warnings, []);
  });

  test('an order confirmation from an HTML email (cells as tabs)', () => {
    // What server/src/services/supplier-mail.js htmlTableText makes of eecol-order-confirmation.html.
    const text = ['Thank you for your order with EECOL Electric.', 'Order Confirmation #:\tWEB-20261127-0042', 'Order Date:\tNov 27, 2026 2:15 PM', 'PO Number:\tJ-1042',
      'Pickup Branch:\tEDMONTON SOUTH', 'Qty\tUOM\tItem\tDescription\tPrice\tTotal', '2\tEA\tPAN-200A-40\t200A 40 CCT PANEL MAIN BREAKER\t$389.00\t$778.00',
      '10\tEA\tGFCI-15-WR\t15A GFCI RECEPTACLE WR TR WHITE\t$24.99\t$249.90', '1\tRL\tTAPE-BLK-20\tVINYL TAPE BLACK 3/4" X 66FT\t$4.25\t$4.25',
      'Merchandise Total:\t$1,032.15', 'GST:\t$51.61', 'Order Total:\t$1,083.76'].join('\n');
    const p = S.parseSupplierText(text, { from: 'orders@eecol.com' });
    assert.equal(p.orderNumber, 'WEB-20261127-0042');
    assert.equal(p.number, null);
    assert.equal(p.po, 'J-1042');
    assert.equal(p.branch, 'EDMONTON SOUTH');
    assert.equal(p.date, '2026-11-27');
    assert.equal(p.time, '14:15');
    assert.equal(p.lines.length, 3);
    assert.deepEqual([p.subtotalCents, p.taxes[0].cents, p.totalCents, p.addsUp], [103215, 5161, 108376, true]);
  });

  test('a paid counter receipt: PO is the customer, HST, paid by card', () => {
    const p = S.parseSupplierText(fixture('eecol-counter-receipt.txt'), { from: 'counter@eecol.com', sentAt: '2026-11-28T13:01:00Z' });
    assert.equal(p.po, 'JOHNSON');
    assert.equal(p.number, 'IN0777001');
    assert.deepEqual([p.date, p.time], ['2026-11-28', '07:58']);
    assert.deepEqual(lines(p), [[3, null, 'WAGO-221-413', 'LEVER NUT 3 PORT BX/50', 1840, 5520], [1, null, 'LB-1-PVC', '1" PVC LB FITTING', 615, 615]]);
    assert.deepEqual(p.taxes, [{ id: 'HST', label: 'HST', cents: 798 }]);
    assert.equal(p.totalCents, 6933, '"Amount Due 0.00" does not replace the total');
    assert.equal(p.paid, true);
    assert.equal(p.paidWith, 'card');
    assert.equal(p.addsUp, true);
  });

  test('forwarded by the office: the forward header is skipped, a day-first date, an address as the PO, GST and PST', () => {
    const p = S.parseSupplierText(fixture('forwarded-address-po.txt'), { from: 'office@sample-electric.example', sentAt: '2026-11-27T23:10:00Z' });
    assert.deepEqual(p.supplier, { key: 'eecol', name: 'EECOL Electric', by: 'text' });
    assert.equal(p.po, '42 maple cres');
    assert.equal(p.number, 'IN0452000');
    assert.equal(p.date, '2026-11-27', '27/11/2026 can only be day first');
    assert.equal(p.time, null, 'the forward\'s own "Date: ... 4:02 PM" is not the purchase time');
    assert.deepEqual(p.taxes.map((t) => [t.id, t.cents]), [['GST', 951], ['PST', 1331]]);
    assert.deepEqual([p.subtotalCents, p.totalCents, p.addsUp], [19010, 21292, true]);
  });

  test('a credit memo is a credit: negative amounts', () => {
    const p = S.parseSupplierText(fixture('credit-memo.txt'), EECOL);
    assert.equal(p.credit, true);
    assert.equal(p.number, 'CM0012345');
    assert.equal(p.totalCents, -1307);
    assert.deepEqual(lines(p), [[-1, 'EA', 'BRK-QO120', 'SQ D QO 1P 20A BREAKER RETURNED', 1245, -1245]]);
  });

  test('parseSupplierEmail takes the best text and fills its gaps from the others and the subject', () => {
    const body = 'Hi, your invoice is attached.\nPO: SMITH RES\nThanks, EECOL';
    const pdf = fixture('eecol-invoice.txt').replace('Customer PO: SMITH RES\t', '');
    const p = S.parseSupplierEmail({ texts: [{ source: 'body', text: body }, { source: 'pdf:IN0451234.pdf', text: pdf }], subject: 'EECOL Invoice IN0451234', ...EECOL });
    assert.equal(p.source, 'pdf:IN0451234.pdf');
    assert.equal(p.po, 'SMITH RES', 'from the body');
    assert.equal(p.lines.length, 4);
    assert.deepEqual(p.sources, ['pdf:IN0451234.pdf', 'body']);
    const subj = S.parseSupplierEmail({ texts: [{ source: 'body', text: 'See attached.' }], subject: 'Invoice IN0999 - PO# 1042', from: 'x@eecol.com' });
    assert.equal(subj.po, '1042');
    assert.equal(subj.number, 'IN0999');
  });

  test('money, dates and times', () => {
    assert.equal(S.parseMoney('1,234.56'), 123456);
    assert.equal(S.parseMoney('$12.45'), 1245);
    assert.equal(S.parseMoney('(3.10)'), -310);
    assert.equal(S.parseMoney('62.50-'), -6250);
    assert.equal(S.parseMoney('5.00 CR'), -500);
    assert.equal(S.parseMoney('12'), null);
    assert.equal(S.parseDate('11/27/2026'), '2026-11-27');
    assert.equal(S.parseDate('27/11/2026'), '2026-11-27');
    assert.equal(S.parseDate('03/04/2026', { near: '2026-04-03' }), '2026-04-03', 'ambiguous: the reading nearer the email');
    assert.equal(S.parseDate('03/04/2026', { near: '2026-03-04' }), '2026-03-04');
    assert.equal(S.parseDate('27-Nov-26'), '2026-11-27');
    assert.equal(S.parseDate('2026-02-30'), null);
    assert.equal(S.parseTime('10:42 AM'), '10:42');
    assert.equal(S.parseTime('12:05 a.m.'), '00:05');
    assert.equal(S.parseTime('2:15 PM'), '14:15');
    assert.equal(S.parseTime('99:99'), null);
    assert.equal(S.zonedInstant('2026-11-27', '10:42', 'America/Edmonton'), '2026-11-27T17:42:00.000Z');
    assert.equal(S.zonedInstant('2026-07-02', '10:42', 'America/Edmonton'), '2026-07-02T16:42:00.000Z', 'daylight time');
  });

  test('a "PO Box" is an address, not a PO; hostile text stays text', () => {
    const p = S.parseSupplierText('EECOL ELECTRIC\nP.O. Box 1234\n<script>alert(1)</script>\nPO: <img src=x onerror=alert(1)>\nTotal 10.00', EECOL);
    assert.equal(p.po, '<img src=x onerror=alert(1)>', 'kept as plain text: the screens show it as text');
    assert.equal(p.totalCents, 1000);
    assert.ok(S.parseSupplierText('x'.repeat(2_000_000), EECOL), 'a huge text is cut, not choked on');
  });
});

describe('matching the PO to a job', () => {
  const clients = [
    { id: 'c1', name: 'John Smith', address: '17 Elm St, Calgary AB' },
    { id: 'c2', name: 'Priya Johnson', address: '' },
    { id: 'c3', name: 'Ann Baker' },
  ];
  const jobs = [
    { id: 'j1', number: 'J-1042', title: 'Basement rewire', clientId: 'c2', address: '9 Birch Ave', status: 'in-progress' },
    { id: 'j2', number: 'J-1043', title: 'Smith residence panel upgrade', clientId: 'c1', address: '17 Elm Street', status: 'scheduled' },
    { id: 'j3', number: 'J-1044', title: 'Maple Crescent reno', clientId: 'c3', address: '42 Maple Crescent, Winnipeg MB', status: 'in-progress' },
    { id: 'j4', number: 'J-1045', title: 'Kitchen', clientId: 'c3', address: '8 Oak Rd', status: 'in-progress' },
    { id: 'j5', number: 'J-0990', title: 'Old job', clientId: 'c3', address: '', status: 'invoiced' },
  ];
  const m = (po, extra = {}) => S.matchJob({ po, ...extra }, { jobs, clients });

  test('by job number, with or without the dash and in any case', () => {
    for (const po of ['J-1042', 'j1042', 'J1042 EXTRA', '#1042']) {
      const r = m(po);
      assert.equal(r.jobId, 'j1', po);
      assert.equal(r.confident, true, po);
      assert.match(r.reason, /Job number J-1042/);
    }
  });

  test('by site address, with street words written either way', () => {
    const r = m('42 maple cres');
    assert.deepEqual([r.jobId, r.confident], ['j3', true]);
    assert.match(r.reason, /Site address/);
    assert.equal(m('17 ELM ST').jobId, 'j2', 'the job\'s address');
  });

  test('by job name and by the customer\'s name (their one open job), a small typo included', () => {
    assert.equal(m('SMITH RES').jobId, 'j2');
    assert.equal(m('Smith residence panel upgrade').jobId, 'j2');
    assert.equal(m('JOHNSON').jobId, 'j1', 'Priya Johnson has one job');
    assert.equal(m('JONSON').jobId, 'j1', 'a letter short still matches');
  });

  test('unsure: a customer with several open jobs, or two close answers, gives suggestions and no job', () => {
    const r = m('BAKER');
    assert.equal(r.confident, false);
    assert.equal(r.jobId, null);
    assert.deepEqual(r.candidates.map((c) => c.jobId).sort(), ['j3', 'j4']);
    assert.equal(m('').confident, false);
    assert.match(m(null).reason, /names no PO/);
    assert.equal(m('SHOP STOCK').candidates.length, 0);
  });

  test('the job reference counts too, and a closed job ranks below an open one', () => {
    assert.equal(S.matchJob({ po: null, jobRef: 'Kitchen' }, { jobs, clients }).jobId, 'j4');
    assert.equal(m('J-0990').candidates[0].score < 1, true, 'invoiced jobs are marked down');
  });

  test('the address key and similarity', () => {
    assert.deepEqual(S.addressKey('1234 - 52 STREET NE, CALGARY'), { number: '1234', street: ['52'] });
    assert.deepEqual(S.addressKey('42 Maple Crescent'), { number: '42', street: ['maple'] });
    assert.equal(S.addressKey('SMITH RES'), null);
    assert.ok(S.similarity('Johnson', 'Jonson') > 0.8);
    assert.ok(S.similarity('Smith', 'Baker') < 0.3);
  });
});

describe('the supplier, the sender and the bill', () => {
  const vendors = [
    { id: 'v1', name: 'EECOL Calgary North', email: 'calgarynorth@eecol.com', address: '1234 52 St NE Calgary' },
    { id: 'v2', name: 'EECOL Airdrie', email: '', address: 'Airdrie' },
    { id: 'v3', name: 'Nedco', email: 'orders@nedco.ca' },
    { id: 'v4', name: 'EECOL old', active: false },
  ];

  test('every record of the wholesaler, the branch named on the invoice first', () => {
    const p = S.parseSupplierText(fixture('eecol-invoice.txt'), EECOL);
    assert.deepEqual(S.matchVendor(p, vendors, { from: EECOL.from }), { vendorId: 'v1', vendorIds: ['v1', 'v2'], by: 'branch' });
    assert.deepEqual(S.matchVendor({ supplier: null }, vendors, { from: 'someone@gmail.com' }), { vendorId: null, vendorIds: [], by: null });
    assert.equal(S.matchVendor({ supplier: null }, vendors, { from: 'ap@nedco.ca' }).vendorId, 'v3', 'by the record\'s email domain');
    const v = S.vendorFromEmail(p, { from: EECOL.from });
    assert.equal(v.name, 'EECOL Electric');
    assert.equal(v.email, 'invoices@eecol.com');
    assert.equal(v.accountNumber, '100245');
  });

  test('the sender is trusted only from the supplier\'s (or the company\'s own) domain with DKIM or SPF passing', () => {
    assert.equal(S.senderTrusted({ from: 'invoices@eecol.com', dkim: '{@eecol.com : pass}', supplierKey: 'eecol' }), true);
    assert.equal(S.senderTrusted({ from: 'invoices@mail.eecol.com', spf: 'pass', supplierKey: 'eecol' }), true);
    assert.equal(S.senderTrusted({ from: 'invoices@eecol.com', dkim: '{@eecol.com : fail}', spf: 'softfail', supplierKey: 'eecol' }), false, 'spoofed');
    assert.equal(S.senderTrusted({ from: 'invoices@eecol.com.evil.example', spf: 'pass', supplierKey: 'eecol' }), false);
    assert.equal(S.senderTrusted({ from: 'office@sample-electric.example', dkim: '{@sample-electric.example : pass}', supplierKey: 'eecol', ownDomains: ['sample-electric.example'] }), true, 'the office forwarding');
    assert.equal(S.senderTrusted({ from: 'someone@gmail.com', spf: 'pass', supplierKey: 'eecol', vendorEmails: ['eecolguy@gmail.com'] }), false, 'free mail never counts');
  });

  test('the bill: billable material lines on the job, taxes and the total as printed, the email as its source', () => {
    const p = S.parseSupplierText(fixture('eecol-invoice.txt'), EECOL);
    const b = S.billFromEmail(p, { vendorId: 'v1', jobId: 'j2', settings: { company: { province: 'AB' } }, dueDate: '2026-12-27', supplierEmailId: 'se-1', messageId: 'm1@eecol.com', receivedAt: '2026-11-27T18:05:00.000Z' });
    assert.equal(b.kind, 'bill');
    assert.equal(b.status, 'open');
    assert.deepEqual([b.vendorId, b.jobId, b.number, b.date, b.dueDate, b.taxProvince], ['v1', 'j2', 'IN0451234', '2026-11-27', '2026-12-27', 'AB']);
    assert.equal(b.lines.length, 4);
    assert.ok(b.lines.every((l) => l.billable === true && l.costType === 'material' && l.jobId === null));
    assert.equal(b.lines[1].description, 'NMD90-14-2-75M · NMD90 14/2 COIL 75M');
    assert.equal(billTotals(b).mismatch, false, 'it adds up the way Purchasing checks it');
    assert.equal(billTotals(b).totalCents, 21806);
    assert.deepEqual(b.source, { kind: 'email', supplierEmailId: 'se-1', messageId: 'm1@eecol.com', po: 'SMITH RES', branch: '023 CALGARY NORTH', receivedAt: '2026-11-27T18:05:00.000Z' });
    assert.match(b.notes, /PO SMITH RES/);
  });

  test('a paid counter receipt becomes a paid receipt; no readable lines gives one line for the subtotal', () => {
    const r = S.billFromEmail(S.parseSupplierText(fixture('eecol-counter-receipt.txt'), EECOL), { vendorId: 'v1', jobId: 'j1' });
    assert.deepEqual([r.kind, r.status, r.paidWith, r.dueDate], ['receipt', 'paid', 'card', null]);
    const only = S.billFromEmail({ lines: [], taxes: [{ id: 'GST', cents: 50 }], totalCents: 1050, subtotalCents: null }, { vendorId: 'v1', jobId: 'j1' });
    assert.deepEqual(only.lines.map((l) => [l.qty, l.amountCents, l.billable]), [[1, 1000, true]]);
  });

  test('the dedupe key: wholesaler and invoice number, any spacing or case', () => {
    assert.equal(S.dedupeKey({ supplier: { key: 'eecol' }, number: 'IN-045 1234' }), 'eecol:in0451234');
    assert.equal(S.dedupeKey({ supplier: { key: 'eecol' }, number: 'in0451234' }), 'eecol:in0451234');
    assert.equal(S.dedupeKey({ supplier: null, orderNumber: 'SO1' }, 'v9'), 'v9:so1');
    assert.equal(S.dedupeKey({ supplier: { key: 'eecol' } }), null, 'no number, no key (the message id still dedupes)');
  });
});

describe('the Automatic day stop', () => {
  // Thursday 27 Nov 2026, Calgary: the EECOL stop 10:30-10:50 local (17:30-17:50 UTC).
  const e = (id, kind, from, to, extra = {}) => ({ id, employeeId: 'emp-1', kind, clockIn: `2026-11-27T${from}:00.000Z`, clockOut: to ? `2026-11-27T${to}:00.000Z` : null, source: 'auto', ...extra });
  const entries = [
    e('t1', 'travel', '17:10', '17:30', { jobId: 'jNext', fromJobId: 'jA' }),
    e('t2', 'travel', '17:30', '17:50', { supplierId: 'v2', jobId: 'jNext' }),
    e('t3', 'travel', '17:50', '18:10', { jobId: 'jNext' }),
    e('t4', 'work', '18:10', '22:00', { jobId: 'jNext' }),
    e('x1', 'travel', '21:00', '21:20', { supplierId: 'v3', employeeId: 'emp-2' }),
  ];

  test('the stop at one of the wholesaler\'s locations near the purchase time, with the drives into and out of it', () => {
    const r = S.matchSupplierStops(entries, { vendorIds: ['v1', 'v2'], at: '2026-11-27T17:42:00.000Z' });
    assert.equal(r.stop.id, 't2');
    assert.deepEqual(r.legs.map((t) => t.id), ['t1', 't3']);
  });

  test('within two hours either side, else nothing; another supplier never', () => {
    assert.equal(S.matchSupplierStops(entries, { vendorIds: ['v2'], at: '2026-11-27T19:40:00.000Z' })?.stop.id, 't2', '1h50 after leaving');
    assert.equal(S.matchSupplierStops(entries, { vendorIds: ['v2'], at: '2026-11-27T20:10:00.000Z' }), null, '2h20 after');
    assert.equal(S.matchSupplierStops(entries, { vendorIds: ['v1'], at: '2026-11-27T17:42:00.000Z' }), null);
  });

  test('with only a day, the one stop that day; approved, hand-edited and open entries are left alone', () => {
    assert.equal(S.matchSupplierStops(entries, { vendorIds: ['v2'], day: '2026-11-27' }).stop.id, 't2');
    const approved = entries.map((t) => (t.id === 't2' ? { ...t, approved: true } : t));
    assert.equal(S.matchSupplierStops(approved, { vendorIds: ['v2'], at: '2026-11-27T17:42:00.000Z' }), null);
    const open = entries.map((t) => (t.id === 't2' ? { ...t, clockOut: null } : t));
    assert.equal(S.matchSupplierStops(open, { vendorIds: ['v2'], at: '2026-11-27T17:42:00.000Z' }), null, 'still there: checked again later');
    const edited = entries.map((t) => (t.id === 't1' ? { ...t, autoEdited: true } : t));
    assert.deepEqual(S.matchSupplierStops(edited, { vendorIds: ['v2'], at: '2026-11-27T17:42:00.000Z' }).legs.map((t) => t.id), ['t3']);
  });
});

describe('billable supplier-bill lines on a T&M invoice', () => {
  const job = { id: 'j2', number: 'J-1043', title: 'Smith panel', billingMode: 'tm', clientId: 'c1' };
  const settings = { labourRateCents: 9000, markupPct: 20, company: { province: 'AB' } };
  const bill = S.billFromEmail(S.parseSupplierText(fixture('eecol-invoice.txt'), EECOL), { vendorId: 'v1', jobId: 'j2', supplierEmailId: 'se-1' });
  const bills = [{ ...bill, id: 'b1' }, { ...bill, id: 'b2', jobId: 'other' }, { ...bill, id: 'b3', purchaseOrderId: 'po-1' }, { ...bill, id: 'b4', status: 'draft' },
    { ...bill, id: 'b5', lines: bill.lines.map((l) => ({ ...l, billable: false })) }];

  test('the job\'s billable lines at cost plus markup; a line that is not whole cents per unit is billed as one lot', () => {
    const u = unbilledTm({ job, settings, bills });
    assert.deepEqual(u.materials.map((m) => [m.id, m.qty, m.costCents, m.unitCents, m.unit]), [
      ['b1#0', 4, 1245, 1494, 'ea'],
      ['b1#1', 1, 8918, 10702, 'lot'],
      ['b1#2', 2, 310, 372, 'ea'],
      ['b1#3', 1, 6250, 7500, 'lot'],
    ]);
    assert.match(u.materials[1].description, /^75 M NMD90/);
    assert.equal(u.materialCents, 4 * 1494 + 10702 + 2 * 372 + 7500);
  });

  test('the invoice records the lines it billed, so they are never billed twice; voiding frees them', () => {
    const { invoice } = buildTmInvoice({ job, settings, issueDate: '2026-11-30', dueDate: '2026-12-14', bills });
    assert.deepEqual(invoice.tm.billLineIds, ['b1#0', 'b1#1', 'b1#2', 'b1#3']);
    assert.equal(unbilledTm({ job, settings, bills, invoices: [{ ...invoice, id: 'i1', status: 'sent' }] }).materials.length, 0);
    assert.equal(unbilledTm({ job, settings, bills, invoices: [{ ...invoice, id: 'i1', status: 'void' }] }).materials.length, 4);
    assert.equal(unbilledTm({ job, settings }).materials.length, 0, 'no bills given: as before');
  });
});

describe('the phone and a stop billed to a PO\'s job', () => {
  before(async () => { await store.open({ kind: 'demo' }); });
  const T = (h, m = 0) => new Date(2026, 10, 30, h, m).toISOString();

  test('a stop the server billed to the PO\'s job keeps it when the phone resolves the waiting parts', () => {
    const emp = 'emp-po-1';
    const run = (events, now) => {
      const state = A.stateFromStore(store, emp, {}, { now: Date.parse(now) });
      const p = A.planAutoDay(events, { state, now });
      return A.applyAutoPlan(store, emp, p, { now });
    };
    const ev = (type, h, m, siteId) => ({ type, at: T(h, m), ...(siteId ? { siteId } : {}) });
    run([ev('homeExit', 7, 0), ev('supplierEnter', 7, 20, 'EECOL'), ev('supplierExit', 7, 40, 'EECOL')], T(7, 50));
    const stop = store.list('timeEntries', (t) => t.employeeId === emp && t.supplierId === 'EECOL')[0];
    assert.equal(stop.autoPending, true);
    // The server (services/supplier-mail.js linkStops) bills it to the PO's job; say the phone's copy
    // still says pending.
    store.update('timeEntries', stop.id, { jobId: 'J-PO', poBillId: 'b1' }, { silent: true });
    run([ev('siteEnter', 8, 0, 'J1')], T(8, 30));
    const after = store.list('timeEntries', (t) => t.employeeId === emp).sort((a, b) => a.clockIn.localeCompare(b.clockIn));
    assert.deepEqual(after.map((t) => [t.supplierId || t.kind, t.jobId]), [['travel', 'J1'], ['EECOL', 'J-PO'], ['travel', 'J1'], ['work', 'J1']]);
  });
});

// ---- charges, and suppliers Fishtape does not know --------------------------------------------------

test('freight and other charges beside the totals are read; zero and ordinary lines are not', () => {
  assert.deepEqual(S.chargeLine('Freight  $25.00'), { label: 'Freight', cents: 2500 });
  assert.deepEqual(S.chargeLine('Shipping & Handling:\t1,018.40'), { label: 'Shipping & Handling', cents: 101840 });
  assert.deepEqual(S.chargeLine('FUEL SURCHARGE 6.75'), { label: 'FUEL SURCHARGE', cents: 675 });
  assert.deepEqual(S.chargeLine('Eco-fee 0.40'), { label: 'Eco-fee', cents: 40 });
  for (const no of ['Freight 0.00', 'Freight', 'Total 25.00', 'GST 5% 1.25', 'Delivered by J. Smith 25.00', '']) assert.equal(S.chargeLine(no), null, no);
});

test('a supplier Fishtape does not know is found by its own name printed on the page', () => {
  const v = [{ id: 'v-cob', name: 'Cobbes Electric Ltd.' }, { id: 'v-elec', name: 'Prairie' }, { id: 'v-pls', name: 'Prairie Lighting Supply' }, { id: 'v-off', name: 'Oldtown Wire', active: false }, { id: 'v-ab', name: 'ABC' }];
  assert.equal(S.vendorInText('COBBES ELECTRIC\n12 Main St\nInvoice 881', v), 'v-cob', 'Ltd and capitals do not matter');
  assert.equal(S.vendorInText('Prairie Lighting Supply\nInvoice 5', v), 'v-pls', 'the longest name wins');
  const low = ['Prairie Lighting Supply', ...Array(16).fill('part 10.00'), 'Thank you, Cobbes Electric'].join('\n');
  assert.equal(S.vendorInText(low, v), 'v-pls', 'the letterhead beats the bottom of the page');
  assert.equal(S.vendorInText('Oldtown Wire\nABC\nInvoice 1', v), null, 'not one switched off, not a three-letter name');
  assert.equal(S.vendorInText('Cobbeson Electrical', v), null, 'whole words only');
  assert.equal(S.vendorInText('', v), null);
});

test('a PO that says SHOP is stock: never a job that only has the word in its name', () => {
  for (const po of ['SHOP', 'Shop stock', 'stock', 'Truck stock', 'for the shop']) assert.equal(S.stockPo(po), true, po);
  for (const po of ['', null, 'Shop lighting', 'Truck', '1042', 'Dairy barn', 'supplies']) assert.equal(S.stockPo(po), false, String(po));
  const lighting = { id: 'l', number: 'J-9001', title: 'Shop lighting', status: 'active' };
  assert.equal(S.matchJob({ po: 'SHOP' }, { jobs: [lighting] }).jobId, null);
  assert.equal(S.matchJob({ po: 'Shop lighting' }, { jobs: [lighting] }).jobId, 'l', 'the whole name still works');
  const shop = { id: 's', number: 'J-9002', title: 'Shop', status: 'active' };
  assert.equal(S.matchJob({ po: 'SHOP' }, { jobs: [lighting, shop] }).jobId, 's', 'unless a job is called just that');
});

test('the total is the one after tax, whatever comes first', () => {
  const read = (...l) => S.parseSupplierText(['Invoice No: 5', ...l].join('\n'));
  const a = read('SALES TOTAL $100.00', 'REEL CHARGES $20.00', 'PST: 100.00 7.0 % $7.00', 'GST/HST: 120.00 5.0 % $6.00', 'TOTAL DUE $133.00');
  assert.deepEqual([a.subtotalCents, a.totalCents, a.charges, a.taxes.map((t) => [t.id, t.cents])], [10000, 13300, [{ label: 'Reel charges', cents: 2000 }], [['PST', 700], ['GST', 600]]]);
  const b = read('TOTAL GOODS INCLUDING PST $107.00', 'TOTAL GOODS 100.00', 'GST/HST 5.00', 'PST 7.00', 'INVOICE TOTAL 112.00');
  assert.deepEqual([b.subtotalCents, b.totalCents, b.addsUp], [10000, 11200, true]);
  assert.equal(read('SUBTOTAL 100.00', 'GST/HST 13.00', 'TOTAL 113.00').taxes[0].id, 'HST');
  assert.equal(read('SUBTOTAL 100.00', 'TOTAL BEFORE CREDIT 100.00', 'GST 5.00', 'TOTAL 105.00').totalCents, 10500, 'of two totals, the one the amounts make');
  assert.equal(read('SALES TOTAL 48.00').totalCents, 4800, 'nothing after it: it is the total');
});

test('a bill for reels sent back is the credit once, not twice', () => {
  const p = S.parseSupplierText(['Credit memo No: 6', 'Reel / Other ($150.00)', 'GST ($7.50)', 'Total credited ($157.50)'].join('\n'));
  const b = S.billFromEmail(p, { vendorId: 'v', jobId: null });
  assert.deepEqual(b.lines.map((l) => [l.description, l.amountCents, l.costType]), [['Reel charges', -15000, 'other']]);
  assert.equal(b.totalCents, -15750);
});
