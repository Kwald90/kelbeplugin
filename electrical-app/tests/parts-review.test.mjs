// Checking a supplier invoice before it is filed: the editable draft and its arithmetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyJob, byJob, check, draftFrom, editLine, newLine, openText, readingBody, settleJobs, STOCK } from '../js/lib/parts-review.js';

const detail = () => ({
  supplier: 'Westburne', vendorId: null, invoiceNumber: 'W-1', date: '2026-12-01', subtotalCents: 26700 + 2100, totalCents: 30240,
  taxes: [{ id: 'GST', label: 'GST', cents: 1440 }], charges: [],
  lines: [
    { qty: 300, uom: 'M', partNo: 'NMD14-2', description: 'NMD90 14/2', price: 890, per: 1000, amountCents: 26700, checked: true, flags: [] },
    { qty: 10, uom: 'EA', partNo: 'BOX-1', description: 'Device box', price: 2.1, per: 1, amountCents: 2100, checked: true, flags: [] },
  ],
});

test('a good reading has nothing open', () => {
  const c = check(draftFrom(detail()));
  assert.deepEqual(c.open, []); assert.equal(c.addsUp, true); assert.equal(c.openCents, 0);
});

test('the line total follows quantity and price, per hundred and per thousand too', () => {
  const [wire] = draftFrom(detail()).lines;
  assert.equal(editLine(wire, { qty: 150 }).amountCents, 13350);
  assert.equal(editLine(wire, { per: 100 }).amountCents, 267000);
  const typed = editLine(wire, { amountCents: 27700 });
  assert.equal(typed.amountCents, 27700); assert.equal(typed.checked, false); assert.deepEqual(typed.flags, ['math']);
  assert.equal(editLine(typed, { checked: true }).flags.length, 0, 'a person can say it is right');
  // A price printed rounded to the cent still holds.
  assert.equal(editLine(wire, { qty: 7, price: 0.33, per: 1, amountCents: 233 }).checked, true);
});

test('what is open, in words, and how far off the total is', () => {
  const d = draftFrom(detail());
  d.lines[1] = editLine(d.lines[1], { amountCents: 2700 });
  const c = check(d);
  assert.deepEqual(c.open, ['check', 'totals']); assert.equal(c.openCents, -600);
  assert.equal(openText('check', d, c), 'Check the marked line');
  const blank = draftFrom({ lines: [] });
  assert.deepEqual(check(blank).open, ['supplier', 'number', 'date', 'lines', 'totals']);
  assert.equal(openText('totals', blank), 'Type the total');
});

test('freight on top of the subtotal counts, the way the server counts it', () => {
  const d = draftFrom({ ...detail(), charges: [{ label: 'Freight', cents: 1500 }], totalCents: 31740 });
  const c = check(d);
  assert.equal(c.addsUp, true); assert.equal(c.chargesCents, 1500); assert.equal(c.openCents, 0);
});

test('the body the server takes: no local keys, blank lines dropped, fields cut to size', () => {
  const d = draftFrom(detail());
  d.lines.push(newLine());
  d.lines[0] = { ...d.lines[0], description: 'x'.repeat(400), per: 7 };
  d.date = 'soon'; d.taxes.push({ id: 'RST', cents: 0 });
  const b = readingBody(d);
  assert.equal(b.lines.length, 2); assert.equal(b.lines[0].description.length, 300); assert.equal(b.lines[0].per, null);
  assert.ok(!('key' in b.lines[0])); assert.equal(b.date, null); assert.equal(b.taxes.length, 1);
});

test('jobs per line, and where the money goes', () => {
  const d = draftFrom(detail());
  const some = applyJob(d.lines, 'j2', new Set([d.lines[1].key]));
  assert.deepEqual(byJob(some, 'j1'), [{ jobId: 'j1', cents: 26700, lines: 1 }, { jobId: 'j2', cents: 2100, lines: 1 }]);
  assert.deepEqual(byJob(d.lines), [{ jobId: null, cents: 28800, lines: 2 }]);
});

test('one line to stock on an invoice that is on a job', () => {
  const lines = [{ key: 'a', amountCents: 100, jobId: null }, { key: 'b', amountCents: 200, jobId: 'j2' }, { key: 'c', amountCents: 300, jobId: null }];
  assert.deepEqual(settleJobs(lines, 'j1'), { lines, jobId: 'j1' }, 'nothing for stock: nothing moves');
  const s = settleJobs(applyJob(lines, STOCK, new Set(['c'])), 'j1');
  assert.deepEqual([s.jobId, s.lines.map((l) => l.jobId)], [null, ['j1', 'j2', null]]);
  assert.deepEqual(byJob(s.lines, s.jobId), [{ jobId: null, cents: 300, lines: 1 }, { jobId: 'j2', cents: 200, lines: 1 }, { jobId: 'j1', cents: 100, lines: 1 }]);
});

test('the chosen job goes with the reading only once a person chose it', () => {
  const d = draftFrom(detail());
  assert.ok(!('jobId' in readingBody(d)));
  assert.equal(readingBody(d, 'j1').jobId, 'j1'); assert.equal(readingBody(d, null).jobId, null);
});
