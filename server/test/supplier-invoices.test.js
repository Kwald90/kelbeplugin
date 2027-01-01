// Supplier invoices from files, scans and a watched folder, end to end against a real Postgres
// (docs/office/supplier-invoices.md): what is taken and refused, the worker reading PDF, Excel and CSV,
// corrections, remembered columns, AI reading on the company's own key (fake providers, nothing reaches the
// network), filing with a job per line, the same invoice twice, folder keys, and one company never seeing
// another's. All data is made up.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skip, createTestDatabase } from './support/db.js';
import { call, logCapture, ownerTenant, addMember, testConfig } from './support/app.js';
import { INVOICES, bilingualPdf, boldTwicePdf, reelCreditPdf, scanPdf } from './support/supplier-invoices.js';
import { invoicePdf } from './support/pdf.js';
import { buildApp } from '../src/app.js';
import { createRecords } from '../src/services/records.js';
import { createValidator } from '../src/schemas.js';
import { createMailStore } from '../src/email/storage.js';
import { sheetRead } from '../src/email/sheet-text.js';
import { invoiceFileKind } from '../src/email/file-kind.js';
import { importSupplierEmail, rereadInvoice, htmlRows } from '../src/services/supplier-mail.js';
import { autoReadPicture, readingFromAi, INVOICE_SCHEMA } from '../src/services/invoice-ai.js';
import { setAnthropicClientFactory } from '../src/ai/client.js';
import { costMicroUsd } from '../src/ai/usage.js';
import { setGeminiFetch } from '../src/ai/gemini-client.js';
import { setFetch } from '../src/integrations/http.js';
import { headKey, headerCandidates, signatureOf, unpackRows } from '../../electrical-app/js/lib/invoice-table.js';
import { buildXlsx } from '../../electrical-app/js/lib/xlsx.js';

const URL0 = '/api/v1/supplier-invoices';
let t, app, logs, dir, records, store, config, A, B, crewA, officeA;

const push = (token, mutations) => call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations: mutations.map((m) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, op: 'upsert', ...m })) } });
const upload = (token, bytes, name, { headers = {}, url = URL0 } = {}) => call(app, { method: 'POST', url, token, body: Buffer.from(bytes), headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), ...headers } });
const get = async (token, id) => (await call(app, { url: `/api/v1/supplier-mail/${id}`, token })).body;
const work = (tenantId, id) => importSupplierEmail(t.db, records, store, { tenantId, id });
const record = async (tenantId, table, id) => (await t.db.withTenant({ tenantId }, (tx) => tx.query(`SELECT data FROM ${table} WHERE tenant_id = $1 AND id = $2`, [tenantId, id]))).rows[0]?.data || null;
/** Upload and read, as the worker would. */
async function take(who, bytes, name, o) {
  const r = await upload(who.token, bytes, name, o);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await work(who.tenantId, r.body.invoice.id);
  return get(who.token, r.body.invoice.id);
}
const xlsx = (rows) => buildXlsx({ sheets: [{ name: 'Invoice', rows: rows.map((r) => ({ cells: r.map((v) => (v === '' ? null : { v })) })) }] });
const post = (token, url, body) => call(app, { method: 'POST', url: `${URL0}${url}`, token, body });

before(async () => {
  if (skip) return;
  t = await createTestDatabase('supplier_inv');
  dir = mkdtempSync(join(tmpdir(), 'ft-supplier-inv-'));
  config = testConfig({});
  config.mail = { mailDir: dir, supplierUploadsPerDay: 60 };
  logs = logCapture();
  app = await buildApp({ config, db: t.db, oidcProviders: {}, logStream: logs.stream });
  await app.ready();
  records = createRecords({ validator: createValidator(), config, db: t.db });
  store = createMailStore({ mailDir: dir, appEnv: 'test' });
  A = await ownerTenant(t, app, 'Sample Electric');
  B = await ownerTenant(t, app, 'Other Electric');
  crewA = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-sam' });
  officeA = await addMember(t, app, A.tenantId, { role: 'office' });
  const r = await push(A.token, [
    { collection: 'settings', id: 'settings', data: { company: { name: 'Sample Electric', province: 'MB', email: 'office@sample-electric.example' } } },
    { collection: 'jobs', id: 'job-1', data: { number: 'J-2001', title: 'Shop lighting', status: 'in-progress' } },
    { collection: 'jobs', id: 'job-2', data: { number: 'J-2002', title: 'Barn service', status: 'in-progress' } },
    { collection: 'vendors', id: 'v-prairie', data: { name: 'Prairie Lamp & Ballast Ltd.', active: true } },
    { collection: 'items', id: 'it-qo120', data: { sku: 'QO120', name: 'Breaker 1P 20A' } },
  ]);
  for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x));
});
after(async () => {
  setAnthropicClientFactory(null); setGeminiFetch(null); setFetch(null);
  await app?.close(); await t?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('what a file is', () => {
  test('goes by its bytes, not its name', () => {
    assert.equal(invoiceFileKind(Buffer.from('%PDF-1.4 x'), 'a.txt').kind, 'pdf');
    assert.equal(invoiceFileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'a.pdf').contentType, 'image/jpeg');
    assert.equal(invoiceFileKind(Buffer.from('MZ\0\0'), 'invoice.pdf'), null);
    assert.equal(invoiceFileKind(Buffer.from('PK\x03\x04word/document.xml'), 'a.xlsx'), null);
    assert.equal(invoiceFileKind(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1]), 'a.xls').kind, 'oldxls');
    assert.equal(invoiceFileKind(Buffer.from('<html><table>'), 'order.xls').kind, 'html');
    assert.equal(invoiceFileKind(Buffer.from('a,b\n1,2'), 'x.csv').kind, 'sheet');
    assert.equal(invoiceFileKind(Buffer.from('<script>'), 'x.svg'), null);
  });
  test('a sheet is read in a thread; damaged and endless ones give nothing', async () => {
    assert.deepEqual((await sheetRead(Buffer.from('Part,Qty\nA1,2')))[0].rows, [['Part', 'Qty'], ['A1', '2']]);
    assert.deepEqual(await sheetRead(Buffer.from('PK\x03\x04 not really')), []);
    const started = Date.now();
    assert.deepEqual(await sheetRead(Buffer.from('a,b\n'.repeat(200_000)), { timeoutMs: 1 }), []);
    assert.ok(Date.now() - started < 3000);
  });
  test('table rows of a web page keep empty cells in place', () => {
    const rows = htmlRows('<table><tr><th>Item<th></th><th>Qty</th></tr><tr><td>A&amp;B</td><td></td><td><b>2</b></td></tr></table>');
    assert.equal(rows[1].cells[0].s, 'A&B');
    assert.equal(rows[1].cells[1].x, 200);
  });
});

describe('supplier invoices from files', { skip }, () => {
  test('office only: crew, no session and no body are refused, and wrong files say what to do', async () => {
    assert.equal((await upload(crewA.token, INVOICES.westburneStyle.pdf(), 'x.pdf')).status, 403);
    assert.equal((await upload(undefined, INVOICES.westburneStyle.pdf(), 'x.pdf')).status, 401);
    assert.equal((await upload(A.token, '', 'x.pdf')).status, 400);
    const bad = await upload(A.token, 'MZ\0\0\0', 'invoice.pdf');
    assert.equal(bad.status, 415); assert.equal(bad.body.error.code, 'file_type');
    assert.equal((await upload(A.token, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), 'old.xls')).body.error.code, 'old_excel');
    assert.equal((await upload(A.token, Buffer.alloc(10 * 1024 * 1024 + 1), 'big.pdf')).status, 413);
  });

  test('a PDF is read, waits for a person, and files with a job on each line', async () => {
    const x = INVOICES.westburneStyle.expect;
    const d = await take(officeA.token ? { ...officeA, tenantId: A.tenantId } : A, INVOICES.westburneStyle.pdf(), 'C:\\scans\\West "inv".pdf');
    assert.equal(d.status, 'needs_job'); assert.equal(d.note, 'Ready to file.'); assert.deepEqual(d.open, []);
    assert.equal(d.source, 'upload'); assert.equal(d.readBy, 'table'); assert.equal(d.number, x.number); assert.equal(d.totalCents, x.totalCents);
    assert.ok(!/[\\":]/.test(d.subject), d.subject);
    assert.equal(d.lines.length, x.lines.length);
    const reading = { supplier: d.supplier, supplierKey: 'westburne', number: d.invoiceNumber, date: d.date, subtotalCents: d.subtotalCents, totalCents: d.totalCents, taxes: d.taxes,
      lines: d.lines.map((l, i) => ({ qty: l.qty, uom: l.uom, partNo: l.partNo, description: l.description, price: l.price, per: l.per, amountCents: l.amountCents, jobId: i === 0 ? 'job-1' : i === 1 ? 'job-2' : null })) };
    // The job picked for the whole invoice is kept with it, also in the list, until it is filed.
    const picked = async (jobId) => { const r = await call(app, { method: 'PUT', url: `${URL0}/${d.id}/reading`, token: A.token, body: { ...reading, jobId } }); return r.status === 200 ? r.body.pickedJob : r.status; };
    assert.equal(d.pickedJob, null); assert.equal(await picked(null), 'none'); assert.equal(await picked('job-404'), 422); assert.equal(await picked('job-1'), 'job-1');
    assert.equal((await call(app, { method: 'GET', url: '/api/v1/supplier-mail?view=inbox', token: A.token })).body.items.find((i) => i.id === d.id).pickedJob, 'job-1');
    const saved = await call(app, { method: 'PUT', url: `${URL0}/${d.id}/reading`, token: A.token, body: reading });
    assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.readBy, 'person'); assert.equal(saved.body.corrected, true); assert.equal(saved.body.addsUp, true);
    const f = await post(A.token, `/${d.id}/file`, {});
    assert.equal(f.status, 201, JSON.stringify(f.body));
    const bill = await record(A.tenantId, 'bills', f.body.billId);
    assert.equal(bill.jobId, null); assert.equal(bill.status, 'open'); assert.equal(bill.source.kind, 'upload');
    assert.deepEqual(bill.lines.slice(0, 3).map((l) => [l.jobId, l.billable]), [['job-1', true], ['job-2', true], [null, false]].slice(0, bill.lines.length));
    assert.equal(bill.lines[0].price, d.lines[0].price); assert.equal(bill.lines[0].per, d.lines[0].per);
    assert.match(bill.receipt.dataUrl, /^data:application\/pdf;base64,/);
    assert.equal((await record(A.tenantId, 'vendors', bill.vendorId)).name, 'Westburne');
    assert.equal((await post(A.token, `/${d.id}/file`, {})).status, 409, 'once');
    // The same bytes again: the same row, nothing stored twice.
    const files = readdirSync(dir, { recursive: true }).length;
    const again = await upload(A.token, INVOICES.westburneStyle.pdf(), 'copy.pdf');
    assert.equal(again.status, 200); assert.equal(again.body.duplicate, true); assert.equal(again.body.invoice.id, d.id);
    assert.equal(readdirSync(dir, { recursive: true }).length, files);
  });

  test('a rescan of an invoice already filed is caught by its number; a person can still file it', async () => {
    const pdf = Buffer.concat([INVOICES.westburneStyle.pdf(), Buffer.from('\n%rescan')]);
    const d = await take(A, pdf, 'again.pdf');
    assert.equal(d.status, 'duplicate'); assert.ok(d.billId);
    assert.equal((await post(A.token, `/${d.id}/file`, { jobId: 'job-1' })).body.error.code, 'duplicate');
    assert.equal((await post(A.token, `/${d.id}/file`, { jobId: 'job-1', force: true })).status, 201);
  });

  test('Excel: a supplier only this company knows is found by the name on the page, and its item by SKU', async () => {
    const bytes = xlsx([['Prairie Lamp & Ballast'], ['Invoice Number', 'PLB-55'], ['Invoice Date', '2026-12-04'], ['Customer PO', 'J-2002'],
      ['Item Number', 'Description', 'Qty Shipped', 'UOM', 'Unit Price', 'Extended Price'], ['QO120', 'Breaker 20A', 10, 'EA', 13, 130], ['T8-32', 'Lamp T8 32W', 30, 'EA', 4.25, 127.5],
      ['', '', '', '', 'Subtotal', 257.5], ['', '', '', '', 'Freight', 15], ['', '', '', '', 'GST', 13.63], ['', '', '', '', 'Total', 286.13]]);
    const d = await take(A, bytes, 'PLB-55.xlsx');
    assert.equal(d.readBy, 'table', JSON.stringify(d)); assert.equal(d.vendorId, 'v-prairie'); assert.equal(d.addsUp, true); assert.equal(d.suggestions[0].jobId, 'job-2');
    assert.deepEqual(d.charges, [{ label: 'Freight', cents: 1500 }]);
    const blank = await take(A, xlsx([['']]), 'blank.xlsx');
    assert.match(blank.note, /nothing to read/);
    const f = await post(A.token, `/${d.id}/file`, { jobId: 'job-2' });
    const bill = await record(A.tenantId, 'bills', f.body.billId);
    assert.equal(bill.vendorId, 'v-prairie');
    assert.deepEqual(bill.lines.map((l) => [l.itemId, l.costType, l.amountCents]), [['it-qo120', 'material', 13000], [null, 'material', 12750], [null, 'other', 1500]]);
  });

  test('headings nobody knows: say which column is which once, and the next one reads itself', async () => {
    const odd = (no, sum) => invoicePdf({ top: [[['Zed Supply', 40]], [[`Invoice No: ${no}`, 40]], [['Invoice Date: 2026-12-01', 40]]],
      cols: [{ head: 'Ref', x: 40 }, { head: 'Goods', x: 130 }, { head: 'Nbr', x: 400, right: true }, { head: 'Tarif', x: 480, right: true }, { head: 'Sum', x: 575, right: true }],
      rows: [['AB-100', 'Blue thing', '4', '12.45', sum]], bottom: [[['Subtotal', 450], [sum, 575, true]], [['Total', 450], [sum, 575, true]]] });
    const first = await take(A, odd('Z-1', '49.80'), 'z1.pdf'), second = await take(A, odd('Z-2', '49.80'), 'z2.pdf');
    assert.notEqual(first.readBy, 'table');
    const cand = headerCandidates(unpackRows(first.tables[0].rows))[0];
    const signature = cand.columns.map((c) => headKey(c.text)).sort().join('|');
    const columns = { ref: 'partNo', goods: 'description', nbr: 'qty', tarif: 'price', sum: 'amount' };
    assert.equal((await post(A.token, `/${first.id}/layout`, { signature, columns: { ref: 'partNo', sum: 'nonsense' } })).status, 400);
    assert.equal((await post(A.token, `/${first.id}/layout`, { signature, columns: { ref: 'partNo', nbr: 'qty' } })).body.error.code, 'columns_missing');
    const r = await post(A.token, `/${first.id}/layout`, { signature, columns, vendorId: 'v-prairie' });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.readBy, 'table'); assert.equal(r.body.lines[0].partNo, 'AB-100'); assert.equal(r.body.vendorId, 'v-prairie'); assert.ok(r.body.others >= 1);
    await t.db.withTenant({ tenantId: A.tenantId }, (tx) => rereadInvoice(tx, second.id), { write: true });
    assert.equal((await get(A.token, second.id)).readBy, 'table');
    assert.equal((await take(A, odd('Z-3', '49.80'), 'z3.pdf')).layout.remembered, true);
    // Another company has learned nothing from it.
    const other = await take(B, odd('Z-1', '49.80'), 'z1.pdf');
    assert.notEqual(other.readBy, 'table'); assert.equal(other.vendorId, null);
    const setup = (await call(app, { url: `${URL0}/setup`, token: A.token })).body;
    assert.equal(setup.layouts.length, 1);
    assert.equal((await call(app, { method: 'DELETE', url: `${URL0}/layouts`, token: B.token, body: { signature } })).status, 404);
    assert.equal((await call(app, { method: 'DELETE', url: `${URL0}/layouts`, token: A.token, body: { signature } })).status, 200);
  });

  test('corrections: ids must be the company’s own, bad shapes are refused, and starting over reads the file again', async () => {
    const d = await take(A, INVOICES.anixterStyle.pdf(), 'anx.pdf');
    const put = (token, body) => call(app, { method: 'PUT', url: `${URL0}/${d.id}/reading`, token, body });
    const line = { qty: 1, amountCents: 100, partNo: 'X' };
    assert.equal((await put(A.token, { lines: [{ ...line, jobId: 'job-nope' }] })).status, 422);
    assert.equal((await put(A.token, { lines: [line], vendorId: 'v-nope' })).status, 422);
    assert.equal((await put(A.token, { lines: [{ ...line, html: '<b>' }] })).status, 400);
    assert.equal((await put(A.token, { lines: [{ ...line, qty: 'lots' }] })).status, 400);
    assert.equal((await put(B.token, { lines: [line] })).status, 404);
    const p = await put(A.token, { supplier: 'Anixter', number: 'N-1', date: '2026-12-01', totalCents: 500, lines: [line] });
    assert.deepEqual(p.body.open, ['totals']);
    const back = await call(app, { method: 'DELETE', url: `${URL0}/${d.id}/reading`, token: A.token });
    assert.equal(back.body.corrected, false); assert.equal(back.body.lines.length, INVOICES.anixterStyle.expect.lines.length);
  });

  test('columns that read less than Fishtape does by itself are not used and not remembered', async () => {
    const d = await take(A, bilingualPdf('700100777'), 'columns.pdf');
    const cand = headerCandidates(unpackRows(d.tables[0].rows)).find((c) => c.columns.some((x) => x.text === 'ITEM PART NUMBER /'));
    const roles = { 'ITEM PART NUMBER /': 'partNo', 'COMMANDÉE': 'ordered', 'EXPÉDIÉ': 'shipped', 'UNIT PRICE /': 'price', 'EXTENDED AMT': 'amount' };
    const r = await post(A.token, `/${d.id}/layout`, { signature: signatureOf(cand.columns), columns: Object.fromEntries(cand.columns.map((c) => [headKey(c.text), roles[c.text] || 'ignore'])) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.refused, r.body.others, r.body.addsUp], [true, 0, true]);
    assert.deepEqual(r.body.lines.map((l) => [l.partNo, l.description]), d.lines.map((l) => [l.partNo, l.description]));
    const setup = (await call(app, { url: `${URL0}/setup`, token: A.token })).body;
    assert.ok(!setup.layouts.some((l) => l.signature === signatureOf(cand.columns)));
  });

  test('a filed invoice put back gets the part numbers and descriptions an older reader missed, and keeps its jobs', async () => {
    const d = await take(A, bilingualPdf('700100888'), 'old-reading.pdf');
    const keep = ({ qty, amountCents, uom, price, per }) => ({ qty, amountCents, uom, price, per, jobId: 'job-1' });
    const old = { supplier: 'Anixter', number: d.number, date: d.date, subtotalCents: 161950, taxes: d.taxes, totalCents: d.totalCents, charges: d.charges,
      lines: d.lines.map((l, i) => (i === 1 ? { ...keep(l), partNo: 'MINE-1', description: 'What I call it' } : { ...keep(l), description: l.partNo, checked: false })) };
    const put = await call(app, { method: 'PUT', url: `${URL0}/${d.id}/reading`, token: A.token, body: old });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const f = await post(A.token, `/${d.id}/file`, { jobId: 'job-1', force: true });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    const { rows: [b] } = await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query('SELECT version, data FROM bills WHERE tenant_id = $1 AND id = $2', [A.tenantId, f.body.billId]));
    assert.equal((await push(A.token, [{ collection: 'bills', id: f.body.billId, baseVersion: Number(b.version), data: { ...b.data, status: 'void' } }])).body.results[0].status, 'ok');
    const back = await post(A.token, `/${d.id}/restore`);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual(back.body.lines.map((l) => [l.partNo, l.description, l.jobId, l.checked]), [
      ['IO-700A0BC1-01', 'THHN 10 SOL CU GY 1000C', 'job-1', true], ['MINE-1', 'What I call it', 'job-1', true], ['7ZZ-0603', '6-3C CABLE STR AL 90C 600V BLK', 'job-1', true]]);
  });

  test('taken off the list and put back', async () => {
    const d = await take(A, INVOICES.counterStyle.pdf(), 'counter.pdf');
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${d.id}/dismiss`, token: A.token })).status, 200);
    assert.ok((await call(app, { url: '/api/v1/supplier-mail?view=removed', token: A.token })).body.items.some((x) => x.id === d.id));
    const back = await post(A.token, `/${d.id}/restore`);
    assert.equal(back.body.status, 'needs_job'); assert.equal(back.body.lines.length, d.lines.length);
    assert.equal((await post(A.token, `/${d.id}/restore`)).status, 409);
  });

  test('reel charges go on the bill as "other", and a credit for the reels is ready to file by itself', async () => {
    const d = await take(A, bilingualPdf(), 'cable.pdf');
    assert.deepEqual([d.note, d.open, d.lines.length, d.charges], ['Ready to file.', [], 3, [{ label: 'Reel charges', cents: 15000 }]]);
    const f = await post(A.token, `/${d.id}/file`, { jobId: 'job-1' });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    const bill = await record(A.tenantId, 'bills', f.body.billId);
    assert.deepEqual(bill.lines.map((l) => [l.partNo || null, l.mfrNo || null, l.amountCents, l.costType]), [['IO-700A0BC1-01', '51020304', 95050, 'material'], ['ZX-8841', null, 4900, 'material'], ['7ZZ-0603', null, 62000, 'material'], [null, null, 15000, 'other']]);
    assert.equal(bill.totalCents, 197135);
    assert.deepEqual([bill.date, bill.dueDate], ['2026-03-14', '2026-04-30'], 'NET EONM on it: the end of the next month');
    const back = await take(A, reelCreditPdf(), 'reels-back.pdf');
    assert.deepEqual([back.open, back.note], [['credit'], 'This is a credit.']);
    const g = await post(A.token, `/${back.id}/file`, { jobId: 'job-1', force: true });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const credit = await record(A.tenantId, 'bills', g.body.billId);
    assert.deepEqual([credit.lines.map((l) => [l.description, l.amountCents]), credit.totalCents], [[['Reel charges', -15000]], -15750]);
  });

  test('one read before the fix for doubled bold, taken off the list, is read right when it comes back', async () => {
    const d = await take(A, boldTwicePdf(), 'bold.pdf');
    assert.deepEqual([d.open, d.lines.length], [[], 3]);
    // As it was stored then: every cell printed twice, and the wrong reading.
    await t.db.withTenant({ tenantId: A.tenantId }, async (tx) => {
      const { rows: [row] } = await tx.query('SELECT texts, tables FROM supplier_emails WHERE tenant_id = $1 AND id = $2', [A.tenantId, d.id]);
      const old = row.tables.map((x) => ({ ...x, rows: x.rows.map(([y, ...cells]) => [y, ...cells.map(([a, b, s, parts]) => [a, b, `${s}${s}`, (parts || [[a, b, s]]).flatMap((p) => [p, p])])]) }));
      const texts = row.texts.map((x) => ({ ...x, text: x.text.split('\n').map((l) => l.split('\t').map((s) => s + s).join('\t')).join('\n') }));
      await tx.query("UPDATE supplier_emails SET tables = $3, texts = $4, parsed = '{}' WHERE tenant_id = $1 AND id = $2", [A.tenantId, d.id, JSON.stringify(old), JSON.stringify(texts)]);
    }, { write: true });
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${d.id}/dismiss`, token: A.token })).status, 200);
    const back = await post(A.token, `/${d.id}/restore`);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([back.body.lines.map((l) => l.partNo), back.body.totalCents, back.body.open], [d.lines.map((l) => l.partNo), 75938, []]);
    const f = await post(A.token, `/${back.body.id}/file`, { jobId: 'job-1', force: true });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    assert.equal((await record(A.tenantId, 'bills', f.body.billId)).dueDate, '2026-04-13', 'NET30 on it: thirty days');
  });

  test('filed by mistake: void the bill, put the invoice back, file it again', async () => {
    const d = await take(A, INVOICES.longInvoice.pdf(), 'long.pdf');
    const f = await post(A.token, `/${d.id}/file`, { jobId: 'job-1', force: true });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    assert.equal((await post(A.token, `/${d.id}/restore`)).body.error.code, 'still_filed');
    const { rows: [b] } = await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query('SELECT version, data FROM bills WHERE tenant_id = $1 AND id = $2', [A.tenantId, f.body.billId]));
    const v = await push(A.token, [{ collection: 'bills', id: f.body.billId, baseVersion: Number(b.version), data: { ...b.data, status: 'void' } }]);
    assert.equal(v.body.results[0].status, 'ok', JSON.stringify(v.body));
    // Another scan of the voided invoice is a new one, not a duplicate.
    const rescan = await take(A, Buffer.concat([INVOICES.longInvoice.pdf(), Buffer.from('\n%b')]), 'long2.pdf');
    assert.equal(rescan.status, 'needs_job', rescan.note);
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${rescan.id}/dismiss`, token: A.token })).status, 200);
    const back = await post(A.token, `/${d.id}/restore`);
    assert.equal(back.body.status, 'needs_job', JSON.stringify(back.body)); assert.equal(back.body.billId, null);
    const again = await post(A.token, `/${d.id}/file`, { jobId: 'job-2', force: true });
    assert.equal(again.status, 201, JSON.stringify(again.body)); assert.notEqual(again.body.billId, f.body.billId);
  });

  test('another company sees, changes, downloads and files none of it', async () => {
    const d = await take(A, INVOICES.frenchStyle.pdf(), 'fr.pdf');
    assert.equal((await call(app, { url: `/api/v1/supplier-mail/${d.id}`, token: B.token })).status, 404);
    assert.equal((await call(app, { url: `/api/v1/supplier-mail/${d.id}/files/0`, token: B.token })).status, 404);
    for (const [m, u] of [['DELETE', '/reading'], ['POST', '/read-ai'], ['POST', '/file'], ['POST', '/restore']]) assert.ok([404, 409].includes((await call(app, { method: m, url: `${URL0}/${d.id}${u}`, token: B.token, ...(u === '/file' ? { body: {} } : {}) })).status), u);
    assert.ok(!(await call(app, { url: '/api/v1/supplier-mail?view=all', token: B.token })).body.items.some((x) => x.id === d.id));
    assert.equal((await get(A.token, d.id)).status, 'needs_job');
    for (const table of ['supplier_layouts', 'supplier_folder_keys', 'supplier_emails', 'price_history']) {
      const n = await t.db.withTenant({ tenantId: B.tenantId }, async (tx) => (await tx.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [A.tenantId])).rows[0].n);
      assert.equal(n, 0, table);
    }
    const hist = await push(crewA.token, [{ collection: 'priceHistory', id: 'ph-1', data: { batchId: 'b', rows: [] } }]);
    assert.notEqual(hist.body.results[0].status, 'ok', 'prices are for the office');
    assert.equal((await push(A.token, [{ collection: 'priceHistory', id: 'ph-1', data: { batchId: 'b', file: 'x.xlsx', part: 1, rows: [{ date: '2026-01-02', partNo: 'A', qty: 1, price: 2, per: 1, amountCents: 200 }] } }])).body.results[0].status, 'ok');
  });
});

describe('the folder helper', { skip }, () => {
  const send = (key, bytes, name = 'f.pdf') => upload(undefined, bytes, name, { url: `${URL0}/folder`, headers: key ? { authorization: `Bearer ${key}`, 'x-fishtape': '' } : { 'x-fishtape': '' } });
  test('a key adds invoices to its own company, reads nothing, and stops the moment it is removed', async () => {
    assert.equal((await post(officeA.token, '/folder-keys', { name: 'Front desk' })).status, 403, 'owner or admin');
    const k = (await post(A.token, '/folder-keys', { name: 'Front desk' })).body;
    assert.match(k.key, /^ftf_[A-Za-z0-9_-]{43}$/);
    const before = (await call(app, { url: `${URL0}/setup`, token: A.token }));
    assert.ok(!JSON.stringify(before.body).includes(k.key), 'shown once');
    const pdf = INVOICES.creditMemo.pdf();
    for (const bad of [null, 'nope', `ftf_${'a'.repeat(43)}`, `${k.key}x`, A.token]) assert.equal((await send(bad, pdf)).status, 401, String(bad).slice(0, 8));
    const r = await send(k.key, pdf);
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.deepEqual(r.body, { added: true });
    assert.deepEqual((await send(k.key, pdf)).body, { added: false });
    assert.equal((await send(k.key, 'MZ\0\0')).status, 415);
    // The key opens nothing else.
    for (const url of ['/api/v1/supplier-mail', `${URL0}/setup`, '/api/v1/me']) assert.equal((await call(app, { url, token: k.key })).status, 401, url);
    const list = (await call(app, { url: '/api/v1/supplier-mail', token: A.token })).body.items;
    assert.equal(list.filter((x) => x.source === 'folder').length, 1);
    const setup = (await call(app, { url: `${URL0}/setup`, token: A.token })).body.folderKeys[0];
    assert.equal(setup.files, 1); assert.ok(setup.lastUsedAt);
    assert.equal((await call(app, { method: 'DELETE', url: `${URL0}/folder-keys/${k.id}`, token: B.token })).status, 404);
    assert.equal((await call(app, { method: 'DELETE', url: `${URL0}/folder-keys/${k.id}`, token: A.token })).status, 200);
    assert.equal((await send(k.key, INVOICES.longInvoice.pdf())).status, 401);
    assert.ok(!logs.text().includes(k.key), 'never in the logs');
  });
  test('only the hash is stored', async () => {
    const { rows } = await t.superPool.query('SELECT * FROM supplier_folder_keys');
    assert.ok(rows.length && !JSON.stringify(rows).includes('ftf_'));
  });
});

describe('reading a scan with the company’s own AI', { skip }, () => {
  const answer = { is_invoice: true, supplier: 'WESTBURNE', branch: '', account_number: '', invoice_number: 'S-900', order_number: '', po: 'J-2001', invoice_date: '2026-12-10', is_credit: false, paid: false,
    lines: [
      { part_number: 'NMD14-2', manufacturer_number: '', upc: '', description: 'NMD90 14/2 white', ordered: 300, shipped: 300, unit: 'M', price: 890, price_per: 1000, discount_percent: null, amount: 267 },
      { part_number: 'BOX-1', manufacturer_number: '', upc: '', description: 'Device box', ordered: 10, shipped: 10, unit: 'EA', price: 2.1, price_per: 1, discount_percent: null, amount: 27 },
      { part_number: 'LATER', manufacturer_number: '', upc: '', description: 'Back-ordered', ordered: 5, shipped: 0, unit: 'EA', price: 2, price_per: 1, discount_percent: null, amount: 0 },
    ], charges: [], taxes: [{ tax: 'GST', amount: 14.7 }], subtotal: 294, total: 308.7 };
  const KEY = { anthropic: `sk-ant-${'a'.repeat(40)}`, openai: `sk-${'b'.repeat(40)}`, gemini: `AIza${'c'.repeat(35)}` };
  let asked = [];
  const claude = (stop = 'end_turn') => setAnthropicClientFactory((apiKey) => ({ beta: { messages: { stream: (p) => { asked.push({ apiKey, p }); return { finalMessage: async () => ({ stop_reason: stop, model: 'claude-opus-5-6', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 2000, output_tokens: 500 } }) }; } } } }));
  const connect = (who, id) => call(app, { method: 'PUT', url: `/api/v1/integrations/${id}`, token: who.token, body: { secrets: { [`${id}.api_key`]: KEY[id] } } });

  test('the numbers a model gives are checked like any other reading', () => {
    const r = readingFromAi(answer);
    assert.deepEqual(r.lines.map((l) => [l.partNo, l.per, l.checked, l.flags]), [['NMD14-2', 1000, true, []], ['BOX-1', 1, false, ['math']]]);
    assert.equal(r.supplierKey, 'westburne'); assert.equal(r.totalCents, 30870);
    assert.equal(readingFromAi({ is_invoice: false, lines: [] }), null);
    assert.equal(readingFromAi(null), null);
    assert.equal(readingFromAi({ lines: [{ part_number: { a: 1 }, amount: 'x' }], total: Infinity }), null);
    const walk = (s) => { if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual(s.required, Object.keys(s.properties)); Object.values(s.properties).forEach(walk); } if (s.items) walk(s.items); };
    walk(INVOICE_SCHEMA);
  });

  test('an announced price change counts from its day', () => {
    const cost = (at) => costMicroUsd('gemini-3.8-flash', { input_tokens: 1000, output_tokens: 1000 }, new Date(at));
    assert.equal(cost('2026-12-31T23:59:59Z'), 4500);
    assert.equal(cost('2027-01-01T00:00:00Z'), 9000);
  });

  test('without a key: says to connect one, and never uses Fishtape’s own', async () => {
    const d = await take(A, scanPdf(), 'scan.pdf', { headers: { 'x-source': 'scan' } });
    assert.equal(d.status, 'unreadable'); assert.match(d.note, /picture/); assert.equal(d.source, 'scan');
    process.env.GEMINI_API_KEY = 'platform-key-must-not-be-used';
    try {
      const r = await post(A.token, `/${d.id}/read-ai`);
      assert.equal(r.status, 409); assert.equal(r.body.error.code, 'ai_not_connected');
    } finally { delete process.env.GEMINI_API_KEY; }
  });

  test('Claude: reads the file, logs the cost, flags the line that does not add up', async () => {
    assert.equal((await connect(A, 'anthropic')).status, 200);
    claude(); asked = [];
    const id = (await call(app, { url: '/api/v1/supplier-mail', token: A.token })).body.items.find((x) => x.source === 'scan').id;
    const r = await post(A.token, `/${id}/read-ai`);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.readBy, 'ai'); assert.equal(r.body.reading, false);
    assert.deepEqual(r.body.lines.map((l) => [l.partNo, l.amountCents, l.checked]), [['NMD14-2', 26700, true], ['BOX-1', 2700, false]]);
    assert.deepEqual(r.body.open, ['check']); assert.equal(r.body.suggestions[0].jobId, 'job-1');
    assert.equal(asked.length, 1); assert.equal(asked[0].apiKey, KEY.anthropic);
    const sent = asked[0].p;
    assert.equal(sent.messages[0].content[0].type, 'document'); assert.equal(sent.tools, undefined); assert.equal(sent.output_config.format.type, 'json_schema');
    assert.ok(!JSON.stringify(sent.system).includes('Sample Electric') && !JSON.stringify(sent.messages[0].content.slice(1)).includes('Sample'), 'nothing about the company is sent');
    const u = await t.db.withTenant({ tenantId: A.tenantId }, async (tx) => (await tx.query("SELECT * FROM ai_usage WHERE tenant_id = $1 AND feature = 'invoices'", [A.tenantId])).rows);
    assert.equal(u.length, 1); assert.equal(Number(u[0].cost_micro_usd), 2000 * 4 + 500 * 20);
    assert.ok(!logs.text().includes(KEY.anthropic));
  });

  test('a refusal or cut-off answer is said plainly and changes nothing', async () => {
    const d = await take(A, Buffer.concat([scanPdf(), Buffer.from('\n%2')]), 'scan2.pdf');
    claude('refusal');
    assert.equal((await post(A.token, `/${d.id}/read-ai`)).body.error.code, 'ai_refused');
    claude('schema_enforcement_failed');
    assert.equal((await post(A.token, `/${d.id}/read-ai`)).body.error.code, 'ai_unreadable');
    const now = await get(A.token, d.id);
    assert.equal(now.status, 'unreadable'); assert.equal(now.corrected, false); assert.equal(now.reading, false, 'can be tried again');
  });

  test('the monthly cap stops it before any call', async () => {
    const d = await take(A, Buffer.concat([scanPdf(), Buffer.from('\n%3')]), 'scan3.pdf');
    await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("INSERT INTO ai_settings (tenant_id, monthly_cap_cents) VALUES ($1, 1) ON CONFLICT (tenant_id) DO UPDATE SET monthly_cap_cents = 1", [A.tenantId]), { write: true });
    claude(); asked = [];
    assert.equal((await post(A.token, `/${d.id}/read-ai`)).body.error.code, 'ai_cap_reached');
    assert.equal(asked.length, 0);
    await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query('UPDATE ai_settings SET monthly_cap_cents = 5000 WHERE tenant_id = $1', [A.tenantId]), { write: true });
  });

  test('ChatGPT and Gemini, each on the company’s own key', async () => {
    const calls = [];
    setFetch(async (url, o) => { calls.push({ url, o }); return new Response(JSON.stringify({ status: 'completed', model: 'gpt-6.2-sol', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 }); });
    assert.equal((await connect(B, 'openai')).status, 200);
    const d = await take(B, scanPdf(), 'scan.pdf');
    const r = await post(B.token, `/${d.id}/read-ai`);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.lines.length, 2);
    const c = calls.find((x) => x.url.endsWith('/v1/responses'));
    assert.equal(c.o.headers.authorization, `Bearer ${KEY.openai}`); assert.equal(JSON.parse(c.o.body).store, false); assert.ok(!c.url.includes('sk-'));
    setFetch(null);

    assert.equal((await connect(B, 'gemini')).status, 200);
    await push(B.token, [{ collection: 'settings', id: 'settings', data: { parts: { aiProvider: 'gemini' } } }]);
    let g = null;
    setGeminiFetch(async (url, o) => { g = { url, o }; return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 3 } }), { status: 200 }); });
    const e = await take(B, Buffer.concat([scanPdf(), Buffer.from('\n%4')]), 'scan4.pdf');
    // The same invoice number as the last one, which still waits: caught.
    assert.equal((await post(B.token, `/${e.id}/read-ai`)).body.status, 'duplicate');
    assert.equal(g.o.headers['x-goog-api-key'], KEY.gemini); assert.ok(!g.url.includes(KEY.gemini));
  });

  test('by itself only when the owner turned it on, and never for a stranger’s email', async () => {
    claude(); asked = [];
    const auto = autoReadPicture({ sealer: app.sealer, store, config });
    const d = await take(A, Buffer.concat([scanPdf(), Buffer.from('\n%5')]), 'scan5.pdf');
    await auto(t.db, { tenantId: A.tenantId, id: d.id });
    assert.equal(asked.length, 0, 'off by default');
    const cur = await record(A.tenantId, 'settings', 'settings');
    const { rows: [{ version }] } = await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("SELECT version FROM settings WHERE tenant_id = $1 AND id = 'settings'", [A.tenantId]));
    const on = await push(A.token, [{ collection: 'settings', id: 'settings', baseVersion: Number(version), data: { ...cur, parts: { aiAuto: true } } }]);
    assert.equal(on.body.results[0].status, 'ok', JSON.stringify(on.body));
    await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("UPDATE supplier_emails SET source = 'email', match = '{\"trusted\": false}' WHERE tenant_id = $1 AND id = $2", [A.tenantId, d.id]), { write: true });
    await auto(t.db, { tenantId: A.tenantId, id: d.id });
    assert.equal(asked.length, 0, 'an unconfirmed sender can’t spend the company’s money');
    await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("UPDATE supplier_emails SET source = 'scan' WHERE tenant_id = $1 AND id = $2", [A.tenantId, d.id]), { write: true });
    await auto(t.db, { tenantId: A.tenantId, id: d.id });
    assert.equal(asked.length, 1);
  });

  test('a day’s limit on files', async () => {
    const n = (await t.db.withTenant({ tenantId: B.tenantId }, (tx) => tx.query('SELECT count(*)::int AS n FROM supplier_emails WHERE tenant_id = $1', [B.tenantId]))).rows[0].n;
    let last;
    for (let i = n; i <= 60; i++) last = await upload(B.token, `Part,Qty\nA${i},1`, `n${i}.csv`);
    assert.equal(last.status, 429); assert.equal(last.body.error.code, 'daily_cap');
  });
});
