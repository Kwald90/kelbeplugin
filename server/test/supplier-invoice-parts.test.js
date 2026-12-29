// Supplier invoices as they really arrive (docs/office/supplier-invoices.md), read without AI and end to end
// against a real Postgres: several in one PDF or workbook, US dollars, an order confirmation, a supplier
// nobody has heard of, a sheet without a supplier's name. All data is made up; nothing reaches the network.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skip, createTestDatabase } from './support/db.js';
import { call, logCapture, ownerTenant, addMember, testConfig } from './support/app.js';
import { INVOICES, boldTwicePdf, boxedWorkbook, letterheadPdf, listCsv, monthPdf, orderPdf, usPdf, yearPdf, yearWorkbook } from './support/supplier-invoices.js';
import { buildApp } from '../src/app.js';
import { createRecords } from '../src/services/records.js';
import { createValidator } from '../src/schemas.js';
import { createMailStore } from '../src/email/storage.js';
import { importSupplierEmail, rereadInvoice } from '../src/services/supplier-mail.js';
import { invoiceParts } from '../src/services/invoice-split.js';
import { pdfRead } from '../src/email/pdf-text.js';
import { forgetRates } from '../src/services/fx.js';
import { setFetch } from '../src/integrations/http.js';

const URL0 = '/api/v1/supplier-invoices', MAIL = '/api/v1/supplier-mail';
let t, app, dir, records, store, A, B, crew;
const upload = (token, bytes, name) => call(app, { method: 'POST', url: URL0, token, body: Buffer.from(bytes), headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
const get = async (id, token = A.token) => (await call(app, { url: `${MAIL}/${id}`, token })).body;
const post = (url, body, token = A.token) => call(app, { method: 'POST', url, token, body });
const rows = async (sql, args = [], who = A) => (await t.db.withTenant({ tenantId: who.tenantId }, (tx) => tx.query(sql, args))).rows;
const work = (id, who = A) => importSupplierEmail(t.db, records, store, { tenantId: who.tenantId, id });
/** Upload, read, and read each invoice found in it. */
async function take(bytes, name, who = A) {
  const r = await upload(who.token, bytes, name);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.invoice.id, out = await work(id, who);
  const kids = await rows('SELECT id FROM supplier_emails WHERE part_of = $1 ORDER BY part_no', [id], who);
  for (const k of kids) await work(k.id, who);
  return { id, out, parts: await Promise.all((kids.length ? kids : [{ id }]).map((k) => get(k.id, who.token))) };
}
const readingOf = (d, patch = {}) => ({ supplier: d.supplier, number: d.invoiceNumber, date: d.date, subtotalCents: d.subtotalCents, totalCents: d.totalCents, taxes: d.taxes, charges: d.charges, currency: d.currency, docType: d.docType, dueDate: d.dueDate,
  lines: d.lines.map((l) => ({ qty: l.qty, uom: l.uom, partNo: l.partNo, description: l.description, price: l.price, per: l.per, amountCents: l.amountCents })), ...patch });
const put = (id, body, token = A.token) => call(app, { method: 'PUT', url: `${URL0}/${id}/reading`, token, body });
const bill = async (id) => (await rows('SELECT data FROM bills WHERE id = $1', [id]))[0].data;

before(async () => {
  if (skip) return;
  t = await createTestDatabase('supplier_parts');
  dir = mkdtempSync(join(tmpdir(), 'ft-supplier-parts-'));
  const config = testConfig({});
  config.mail = { mailDir: dir, supplierUploadsPerDay: 60 };
  app = await buildApp({ config, db: t.db, oidcProviders: {}, logStream: logCapture().stream });
  await app.ready();
  records = createRecords({ validator: createValidator(), config, db: t.db });
  store = createMailStore({ mailDir: dir, appEnv: 'test' });
  A = await ownerTenant(t, app, 'Sample Electric'); B = await ownerTenant(t, app, 'Other Electric');
  crew = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-sam' });
  const r = await post('/api/v1/sync/push', { mutations: [
    ['settings', 'settings', { company: { name: 'Sample Electric', province: 'MB' } }], ['jobs', 'job-2', { number: 'J-2002', title: 'Barn service', status: 'in-progress' }],
    // The trap: this supplier's name is in the ship-to block of the US invoices.
    ['vendors', 'v-cobbes', { name: "Cobbe's Plumbing Heating & Electric", active: true }], ['vendors', 'v-eecol', { name: 'EECOL Electric', active: true }],
  ].map(([collection, id, data], i) => ({ mid: `m${i}`, baseVersion: null, op: 'upsert', collection, id, data })) });
  for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x));
});
after(async () => { setFetch(null); await app?.close(); await t?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

describe('invoices as they really arrive', { skip }, () => {
  test('two invoices in one PDF: each is its own, with its own pages, and the file is known again', async () => {
    const { id, out, parts } = await take(monthPdf(), 'july.pdf');
    assert.deepEqual(out, { status: 'split', parts: 2 });
    assert.deepEqual(parts.map((d) => [d.number, d.supplier, d.date, d.totalCents, d.lineCount, d.addsUp, d.attachments[0].pages]),
      [['7100200', 'AutomationDirect', '2026-07-25', 5250, 1, true, [1]], ['7100208', 'AutomationDirect', '2026-07-25', 41734, 5, true, [2, 3]]]);
    assert.ok(parts.every((d) => d.vendorId !== 'v-cobbes'), 'the ship-to is not the supplier');
    assert.equal(parts[1].subject, 'july.pdf (pages 2 to 3)');
    const inbox = (await call(app, { url: `${MAIL}?view=inbox`, token: A.token })).body.items;
    assert.ok(!inbox.some((i) => i.id === id)); assert.ok(parts.every((d) => inbox.some((i) => i.id === d.id)));
    assert.ok(!(await call(app, { url: `${MAIL}?view=all`, token: A.token })).body.items.some((i) => i.id === id));
    // Again: known, while everything in it is on the list or filed.
    assert.equal((await upload(A.token, monthPdf(), 'copy.pdf')).body.duplicate, true);
    // One was taken off the list: dropping the file in again brings that one back, and leaves the other alone.
    await put(parts[0].id, readingOf(parts[0], { number: 'WRONG' }));
    await post(`${MAIL}/${parts[0].id}/dismiss`);
    const back = await upload(A.token, monthPdf(), 'copy.pdf');
    assert.deepEqual([back.status, back.body.duplicate, back.body.invoice.id], [201, false, id]);
    assert.deepEqual(await work(id), { status: 'split', parts: 1 });
    await work(parts[0].id);
    const kids = await rows('SELECT id, status FROM supplier_emails WHERE part_of = $1 ORDER BY part_no', [id]);
    assert.deepEqual(kids, [{ id: parts[0].id, status: 'needs_job' }, { id: parts[1].id, status: 'needs_job' }]);
    assert.equal((await get(parts[0].id)).number, '7100200', 'read afresh');
    assert.equal((await upload(A.token, monthPdf(), 'copy.pdf')).body.duplicate, true);
    // Every one of them taken off: the file counts as new.
    for (const d of parts) await post(`${MAIL}/${d.id}/dismiss`);
    const again = await upload(A.token, monthPdf(), 'copy.pdf');
    assert.equal(again.status, 201); assert.notEqual(again.body.invoice.id, id);
    assert.equal((await work(again.body.invoice.id)).status, 'split');
    // The same worker job run twice adds nothing.
    assert.equal((await work(again.body.invoice.id)).status, 'split');
    assert.equal((await rows('SELECT count(*)::int AS n FROM supplier_emails WHERE part_of = $1', [again.body.invoice.id]))[0].n, 2);
    // Another company sees none of it.
    assert.equal((await call(app, { url: `${MAIL}/${parts[0].id}`, token: B.token })).status, 404);
  });

  test('a year in one PDF: every page is read, and pages an older version left out come in when it is dropped again', async () => {
    const pdf = yearPdf(90);
    const first = await upload(A.token, pdf, 'year.pdf');
    const id = first.body.invoice.id;
    assert.deepEqual(await work(id), { status: 'split', parts: 90 });
    const kids = () => rows("SELECT id, attachments->0->'pages' AS pages, status FROM supplier_emails WHERE part_of = $1 ORDER BY part_no", [id]);
    let list = await kids();
    assert.deepEqual(list.at(-1).pages, [90]);
    assert.equal((await upload(A.token, pdf, 'year.pdf')).body.duplicate, true, 'all of it is in');
    // As it was with 80 pages at most: the rest was never there, and nothing on the file says how far it was read.
    await t.superPool.query('DELETE FROM supplier_emails WHERE part_of = $1 AND part_no > 80', [id]);
    await t.superPool.query("UPDATE supplier_emails SET attachments = jsonb_set(attachments, '{0}', (attachments->0) - 'pageCount' - 'pagesRead') WHERE id = $1", [id]);
    assert.equal((await kids()).length, 80);
    const again = await upload(A.token, pdf, 'year.pdf');
    assert.equal(again.body.duplicate, false);
    assert.deepEqual(await work(id), { status: 'split', parts: 10 });
    const now = await kids();
    assert.deepEqual(now.slice(0, 80).map((k) => k.id), list.slice(0, 80).map((k) => k.id), 'the others are the same rows');
    assert.deepEqual(now.map((k) => k.pages[0]), Array.from({ length: 90 }, (_, i) => i + 1));
    assert.equal((await upload(A.token, pdf, 'year.pdf')).body.duplicate, true);
    await t.superPool.query("UPDATE supplier_emails SET status = 'dismissed' WHERE part_of = $1", [id]); // out of the way of the other tests
  });

  test('a file longer than the limit says which pages were not read', async () => {
    const r = await pdfRead(yearPdf(5), { maxPages: 3 });
    const parts = invoiceParts([{ source: 'pdf:x.pdf', text: r.text, rows: r.rows, pageRows: r.pageRows, att: 0, pages: r.pages, pagesRead: r.pagesRead }]);
    assert.deepEqual(parts.map((p) => [p.label, Boolean(p.unread)]), [['page 1', false], ['page 2', false], ['page 3', false], ['pages 4 to 5, not read', true]]);
  });

  test('US dollars: asks for a rate, refuses to file without one, and files in Canadian to the cent', async () => {
    const [d] = (await take(usPdf(), 'us.pdf')).parts;
    assert.equal(d.currency, 'USD'); assert.deepEqual(d.open, ['rate']); assert.equal(d.totalCents, 39315);
    assert.deepEqual(d.charges.map((c) => c.cents), [1918]);
    const no = await post(`${URL0}/${d.id}/file`, { force: true });
    assert.equal(no.status, 422); assert.equal(no.body.error.code, 'rate_needed');
    assert.equal((await put(d.id, readingOf(d, { rate: 13.7 }))).status, 400);
    const s = await put(d.id, readingOf(d, { rate: 1.3725 }));
    assert.equal(s.status, 200, JSON.stringify(s.body)); assert.deepEqual(s.body.open, []); assert.equal(s.body.totalCents, 39315, 'shown as printed');
    const f = await post(`${URL0}/${d.id}/file`, {});
    assert.equal(f.status, 201, JSON.stringify(f.body));
    const b = await bill(f.body.billId);
    assert.equal(b.totalCents, Math.round(39315 * 1.3725));
    assert.equal(b.lines.reduce((n, l) => n + l.amountCents, 0), b.totalCents);
    assert.deepEqual([b.source.currency, b.source.rate, b.source.originalCents], ['USD', 1.3725, 39315]);
  });

  test('the Bank of Canada’s rate for a day: the last business day, office only, nothing but the date goes out', async () => {
    const asked = [];
    forgetRates();
    setFetch(async (url) => { asked.push(url); return new Response(JSON.stringify({ observations: [{ d: '2026-07-23', FXUSDCAD: { v: '1.3690' } }, { d: '2026-07-24', FXUSDCAD: { v: '1.3701' } }] }), { status: 200 }); });
    const r = await call(app, { url: `${URL0}/rate?date=2026-07-25`, token: A.token });
    assert.deepEqual(r.body, { date: '2026-07-24', rate: 1.3701, source: 'Bank of Canada' });
    await call(app, { url: `${URL0}/rate?date=2026-07-25`, token: A.token });
    assert.equal(asked.length, 1, 'kept'); assert.match(asked[0], /^https:\/\/www\.bankofcanada\.ca\/valet\/observations\/FXUSDCAD\/json\?start_date=2026-07-15&end_date=2026-07-25$/);
    assert.equal((await call(app, { url: `${URL0}/rate?date=2026-07-25`, token: crew.token })).status, 403);
    assert.equal((await call(app, { url: `${URL0}/rate?date=2026-07-25` })).status, 401);
    assert.equal((await call(app, { url: `${URL0}/rate?date=soon`, token: A.token })).status, 400);
    setFetch(async () => { throw new Error('offline'); });
    assert.equal((await call(app, { url: `${URL0}/rate?date=2026-06-01`, token: A.token })).status, 503);
    setFetch(null);
  });

  test('an order confirmation says so, and a person can still say it is the invoice', async () => {
    const [d] = (await take(orderPdf(), 'order.pdf')).parts;
    assert.equal(d.docType, 'order'); assert.ok(d.open.includes('kind')); assert.match(d.note, /order confirmation/i); assert.equal(d.lineCount, 2);
    const s = await put(d.id, readingOf(d, { docType: 'invoice', number: '700160', totalCents: 7000 }));
    assert.deepEqual(s.body.open, []); assert.equal(s.body.subtotalCents, null, 'nothing printed is not $0.00');
  });

  test('a supplier nobody has a record of comes from the letterhead, and the second one finds the record', async () => {
    const [d] = (await take(letterheadPdf('2051'), '2051.pdf')).parts;
    assert.deepEqual([d.supplier, d.number, d.date, d.dueDate, d.totalCents, d.vendorId], ['Northline Boring Inc', '2051', '2026-05-14', '2026-06-13', 420000, null]);
    assert.deepEqual(d.taxes.map((x) => [x.id, x.cents]), [['GST', 20000]]); assert.deepEqual(d.open, []);
    const f = await post(`${URL0}/${d.id}/file`, { jobId: 'job-2' });
    const b = await bill(f.body.billId);
    assert.equal(b.dueDate, '2026-06-13');
    const [e] = (await take(letterheadPdf('2052'), '2052.pdf')).parts;
    assert.equal(e.vendorId, b.vendorId);
  });

  test('a workbook with a sheet per invoice and no supplier’s name: say it once', async () => {
    const { parts } = await take(yearWorkbook(), '2026 invoices.xlsx');
    assert.deepEqual(parts.map((d) => [d.number, d.date, d.po, d.totalCents, d.lineCount, d.totalWorkedOut]),
      [['WP 0100945', '2026-02-20', 'J-2002', 13488, 2, true], ['WP 0100999', '2026-03-08', 'SHOP', 4120, 1, true], ['WP 0101044', '2026-04-02', 'SHOP', 70108, 1, true]]);
    assert.equal(parts[0].suggestions[0].jobId, 'job-2'); assert.equal(parts[0].backorders.length, 1);
    assert.deepEqual([parts[2].lines[0].qty, parts[2].lines[0].uom, parts[2].lines[0].checked], [25, 'M', true], 'priced per kilometre');
    assert.ok(parts.every((d) => d.open.join() === 'supplier'));
    assert.equal((await put(parts[0].id, readingOf(parts[0], { vendorId: 'v-eecol' }))).status, 200);
    const jobs = await rows("SELECT payload FROM jobs_queue WHERE kind = 'supplier_invoice_reread'").catch(() => null);
    if (jobs) assert.ok(jobs.length >= 2);
    for (const d of parts.slice(1)) {
      await t.db.withTenant({ tenantId: A.tenantId }, (tx) => rereadInvoice(tx, d.id), { write: true });
      const now = await get(d.id);
      assert.equal(now.vendorId, 'v-eecol'); assert.deepEqual(now.open, []);
    }
  });

  test('a list with an invoice number on every row is one invoice per number', async () => {
    const { parts } = await take(listCsv(), 'anixter.csv');
    assert.deepEqual(parts.map((d) => [d.supplier, d.number, d.date, d.totalCents, d.lineCount]), [['Anixter', 'ANX-9001', '2026-05-01', 42450, 2], ['Anixter', 'ANX-9002', '2026-05-09', 1050, 1]]);
  });

  test('one invoice stays one invoice, long or short', async () => {
    for (const k of ['longInvoice', 'westburneStyle', 'creditMemo']) assert.equal((await take(INVOICES[k].pdf(), `${k}.pdf`, B)).parts.length, 1, k);
  });

  test('the same invoices as Excel and as PDF: the better copy waits, and a file comes out again whole or in part', async () => {
    const reread = async () => { for (const r of await rows("SELECT id FROM supplier_emails WHERE status = 'received'")) await t.db.withTenant({ tenantId: A.tenantId }, (tx) => rereadInvoice(tx, r.id), { write: true }); };
    const file = async (id) => (await call(app, { url: `${URL0}/files/${id}`, token: A.token })).body;
    const counts = async (id) => { const { file: f } = await file(id); return [f.count, f.waiting, f.filed, f.duplicate, f.gone]; };
    const x = await take(boxedWorkbook(), '2026.xlsx');
    const [good, rough] = x.parts;
    // The box beside the totals is not an item, 10 at 13.01252 was billed as 10 x 13.01, and the fee is for 24.
    assert.deepEqual([good.number, good.totalCents, good.subtotalCents, good.open], ['ZZ 0400300', 16346, 14594, []]);
    assert.deepEqual(good.lines.map((l) => [l.qty, l.price, l.amountCents, l.checked]), [[10, 13.01, 13010, true], [24, 0.6, 1440, true], [24, 0.06, 144, true]]);
    assert.deepEqual([rough.number, rough.status, rough.open], ['ZZ 0400123', 'needs_job', ['totals']]);

    const p = await take(boldTwicePdf(), 'one.pdf');
    assert.deepEqual([p.parts[0].status, p.parts[0].open], ['needs_job', []], 'it adds up, so it is the one to file');
    assert.equal((await get(rough.id)).status, 'duplicate');
    assert.deepEqual(await counts(x.id), [2, 1, 0, 1, 0]);

    // Filed, then the whole file is taken out: the bill is void and the Excel copy is on the list again.
    const billId = (await post(`${URL0}/${p.id}/file`, {})).body.billId;
    assert.deepEqual(await counts(p.id), [1, 0, 1, 0, 0]);
    await t.superPool.query("UPDATE bills SET data = jsonb_set(data, '{status}', '\"paid\"') WHERE id = $1", [billId]);
    const paid = await post(`${URL0}/files/${p.id}/remove`, {});
    assert.deepEqual([paid.status, paid.body.removed, paid.body.kept.map((k) => [k.number, k.reason])], [200, 0, [['ZZ 0400123', 'It is marked paid.']]]);
    await t.superPool.query("UPDATE bills SET data = jsonb_set(data, '{status}', '\"open\"') WHERE id = $1", [billId]);
    assert.deepEqual((await post(`${URL0}/files/${p.id}/remove`, {})).body, { removed: 1, voided: 1, back: 1, kept: [] });
    assert.equal((await bill(billId)).status, 'void');
    await reread();
    assert.equal((await get(rough.id)).status, 'needs_job');
    assert.deepEqual(await counts(p.id), [1, 0, 0, 0, 1]);

    // Put back: it is read again, and is the better one once more.
    assert.deepEqual((await post(`${URL0}/files/${p.id}/restore`, {})).body, { back: 1 });
    await reread();
    assert.deepEqual([(await get(p.id)).status, (await get(rough.id)).status], ['needs_job', 'duplicate']);

    // Swiped off the list one at a time: its double takes the place just the same.
    assert.equal((await post(`/api/v1/supplier-mail/${p.id}/dismiss`, {})).status, 200);
    await reread();
    assert.equal((await get(rough.id)).status, 'needs_job');
    assert.equal((await post(`${URL0}/files/${p.id}/restore`, {})).body.back, 1);
    await reread();
    assert.deepEqual([(await get(p.id)).status, (await get(rough.id)).status], ['needs_job', 'duplicate']);

    // Only one of a file, then the rest of it, then all of it back.
    assert.deepEqual((await post(`${URL0}/remove`, { ids: [good.id] })).body, { removed: 1, voided: 0, back: 0, kept: [] });
    assert.deepEqual(await counts(x.id), [2, 0, 0, 1, 1]);
    assert.equal((await post(`${URL0}/files/${x.id}/remove`, {})).body.removed, 1);
    assert.equal((await post(`${URL0}/files/${x.id}/restore`, {})).body.back, 2);
    await reread();
    assert.deepEqual(await counts(x.id), [2, 1, 0, 1, 0]);

    // Office only, this company only, and never more than a list of ids.
    for (const [method, url, body] of [['GET', `${URL0}/files`], ['GET', `${URL0}/files/${x.id}`], ['POST', `${URL0}/remove`, { ids: [good.id] }], ['POST', `${URL0}/files/${x.id}/remove`, {}], ['POST', `${URL0}/files/${x.id}/restore`, {}]]) {
      assert.equal((await call(app, { method, url, body })).status, 401, url);
      assert.equal((await call(app, { method, url, body, token: crew.token })).status, 403, url);
    }
    assert.equal((await post(`${URL0}/files/${x.id}/remove`, {}, B.token)).status, 404);
    assert.equal((await post(`${URL0}/files/${x.id}/restore`, {}, B.token)).status, 404);
    assert.equal((await post(`${URL0}/remove`, { ids: [good.id] }, B.token)).body.removed, 0);
    assert.ok(!(await call(app, { url: `${URL0}/files`, token: B.token })).body.items.some((f) => f.id === x.id || f.id === p.id));
    assert.equal((await post(`${URL0}/remove`, { ids: [] })).status, 400);
    assert.deepEqual(await counts(x.id), [2, 1, 0, 1, 0], 'nobody else changed anything');
    assert.equal((await rows("SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'supplier_invoice.%' AND action <> 'supplier_invoice.added'"))[0].n, 6);
  });
});
