// Checking a supplier invoice before it is filed: the editable draft and its arithmetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyJob, byJob, check, draftFrom, editLine, jobsForPo, newLine, openText, readingBody, settleJobs, STOCK, withPoMemory } from '../js/lib/parts-review.js';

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

test('reel charges are an "other": on top of the subtotal, and a credit for reels alone needs no lines', () => {
  const d = draftFrom({ supplier: 'Anixter', invoiceNumber: '1', date: '2026-03-14', subtotalCents: 100000, totalCents: 120750, taxes: [{ id: 'GST', cents: 5750 }], charges: [], lines: [{ qty: 1, price: 1000, per: 1, amountCents: 100000 }] });
  assert.deepEqual(check(d).open, ['totals']);
  assert.equal(check(d).openCents, 15000);
  d.charges.push({ label: '', cents: 15000 });
  assert.deepEqual(check(d).open, []);
  assert.deepEqual(readingBody(d).charges, [{ label: 'Other', cents: 15000 }]);
  const back = draftFrom({ supplier: 'Anixter', invoiceNumber: '2', date: '2026-03-20', totalCents: -15750, credit: true, taxes: [{ id: 'GST', cents: -750 }], charges: [{ label: 'Reel charges', cents: -15000 }], lines: [] });
  assert.deepEqual(check(back).open, []);
  back.charges = [];
  assert.ok(check(back).open.includes('lines'));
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

const filed = (number, po, jobId, extra = {}) => ({ id: number, number, date: '2026-12-01', status: 'open', jobId, source: { po }, lines: [{ jobId: null }], ...extra });

test('a PO that went to a job before points there again', () => {
  const po = 'Sam-7/25/2026 12:29:13';
  assert.deepEqual(jobsForPo('SAM 7/25/2026 12:29:13', [filed('A1', po, 'j1'), filed('A2', po, null)]), [{ jobId: 'j1', score: 0.9, reason: 'Same PO as invoice A1' }], 'one filed on no job says nothing');
  assert.deepEqual(jobsForPo(po, [filed('A1', po, 'j1', { status: 'void' })]), [], 'a void one doesn’t count');
  assert.deepEqual(jobsForPo(po, [filed('A1', 'Sam-7/25/2026 12:29:14', 'j1')]), [], 'another PO');
  assert.deepEqual(jobsForPo('Stock', [filed('A1', 'STOCK', 'j1')]), [], 'a word that says nothing');
  assert.deepEqual(jobsForPo(null, [filed('A1', null, 'j1')]), []);
});

test('a PO that went to several jobs is a question, not an answer', () => {
  const two = [filed('A1', 'PO 5512', 'j1'), filed('A2', 'PO 5512', 'j2')];
  assert.deepEqual(jobsForPo('po5512', two).map((x) => [x.jobId, x.score]), [['j1', 0.5], ['j2', 0.5]]);
  const split = [filed('A1', 'PO 5512', null, { lines: [{ jobId: 'j1' }, { jobId: 'j2' }] })];
  assert.deepEqual(jobsForPo('po5512', split).map((x) => x.score), [0.5, 0.5]);
  const part = [filed('A1', 'PO 5512', null, { lines: [{ jobId: 'j1' }, { jobId: null }] })];
  assert.deepEqual(jobsForPo('po5512', part).map((x) => [x.jobId, x.score]), [['j1', 0.5]], 'part of it was for stock');
});

test('what the PO says itself comes first, and a finished job is only offered', () => {
  const bills = [filed('A1', 'PO 5512', 'j1')], clear = [{ jobId: 'j9', score: 0.95, reason: 'Job number J-9' }];
  assert.equal(withPoMemory(clear, 'PO 5512', bills), clear);
  assert.deepEqual(withPoMemory([{ jobId: 'j2', score: 0.6 }, { jobId: 'j1', score: 0.45 }], 'PO 5512', bills).map((x) => [x.jobId, x.score]), [['j1', 0.9], ['j2', 0.6]]);
  assert.equal(withPoMemory([], 'PO 5512', bills, () => false)[0].score, 0.5);
  assert.deepEqual(withPoMemory(undefined, null, bills), []);
});

test('an earlier SHOP invoice that went to a job doesn’t send the next one there by itself', () => {
  const bills = [{ id: 'b', number: '7', status: 'open', date: '2026-11-01', jobId: 'j1', source: { po: 'SHOP STOCK' }, lines: [{ jobId: null }] }];
  assert.ok(withPoMemory([], 'SHOP STOCK', bills).every((s) => s.score <= 0.5));
  const named = [{ ...bills[0], source: { po: 'BARN 44' } }];
  assert.equal(withPoMemory([], 'BARN 44', named)[0].score, 0.9);
});
