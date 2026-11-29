// Supplier invoices by email end to end against a real Postgres (npm run test:embedded):
// the signed Inbound Parse webhook (fail closed without the key, 403 unsigned or forged), mail to a
// company's bills-<token>@ address landing in that company only (RLS) and never in HQ, an unknown
// address dropped, the worker reading a real PDF with pdf.js and filing a billable bill on the job
// the PO names, the Automatic day stop billed to that job, dedupe by Message-ID and by invoice
// number, an unsure PO waiting for one tap, the office-only routes and safe downloads, the address
// being rotated, and that nothing sends email or SMS. Fixtures are made up.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { skip, createTestDatabase } from './support/db.js';
import { call, logCapture, ownerTenant, addMember, testConfig } from './support/app.js';
import { keys, multipartBody, signWith } from './support/mail.js';
import { buildApp } from '../src/app.js';
import { createRecords } from '../src/services/records.js';
import { createValidator } from '../src/schemas.js';
import { createMailStore } from '../src/email/storage.js';
import { pdfText } from '../src/email/pdf-text.js';
import { importSupplierEmail, recheckStops, supplierRecipients, tenantForToken, keepAttachment } from '../src/services/supplier-mail.js';

const TOKEN = 'inb0und-T0ken-for-supplier-tests-71c2';
const DOMAIN = 'inbox.fishtapehq.com';
const FIX = new URL('../../electrical-app/tests/fixtures/supplier-mail/', import.meta.url);
let t, app, logs, mailDir, k, records, store, A, B, crewA, configBase;

// ---- fixtures ---------------------------------------------------------------------------------

const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
/** A one-page PDF whose rows are cells at their own x positions (like an invoice table), Flate-compressed. */
function makePdf(rows) {
  let y = 760;
  const ops = ['BT /F1 9 Tf'];
  for (const cells of rows) {
    let x = 36;
    for (const c of cells) { ops.push(`1 0 0 1 ${x} ${y} Tm (${esc(c)}) Tj`); x += Math.max(40, c.length * 5.2 + 22); }
    y -= 13;
  }
  ops.push('ET');
  const z = deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  let out = Buffer.from('%PDF-1.4\n');
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    const body = o === null ? Buffer.concat([Buffer.from(`<< /Length ${z.length} /Filter /FlateDecode >>\nstream\n`), z, Buffer.from('\nendstream')]) : Buffer.from(o);
    out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
  });
  const xref = out.length;
  const x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([out, Buffer.from(x)]);
}
/** The EECOL invoice fixture as a PDF: each tab-separated cell placed on its own. */
const invoicePdf = (replace = (s) => s) => makePdf(replace(readFileSync(new URL('eecol-invoice.txt', FIX), 'utf8')).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')));

function mime({ to, from = 'EECOL Invoicing <invoices@eecol.com>', subject = 'EECOL Invoice IN0451234', messageId, body = 'Your invoice is attached.', pdf = null, date = 'Fri, 27 Nov 2026 11:05:00 -0700' }) {
  const head = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, messageId ? `Message-ID: <${messageId}>` : null, `Date: ${date}`, 'MIME-Version: 1.0'].filter(Boolean);
  if (!pdf) return [...head, 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n');
  return [...head, 'Content-Type: multipart/mixed; boundary="B1"', '', '--B1', 'Content-Type: text/plain; charset=utf-8', '', body,
    '--B1', 'Content-Type: application/octet-stream; name="IN0451234.pdf"', 'Content-Disposition: attachment; filename="IN0451234.pdf"', 'Content-Transfer-Encoding: base64', '',
    pdf.toString('base64').replace(/.{76}/g, '$&\r\n'), '--B1--', ''].join('\r\n');
}

/** POST to Inbound Parse the way SendGrid does, signed unless told otherwise. */
async function inbound(raw, { envelopeTo, sign = true, key = k, dkim = '{@eecol.com : pass}', spf = 'pass', spam = '0.1', target = app } = {}) {
  const { body, contentType } = multipartBody({ email: raw, envelope: JSON.stringify({ to: envelopeTo, from: 'invoices@eecol.com' }), spam_score: spam, SPF: spf, dkim });
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { 'content-type': contentType, ...(sign ? { 'x-twilio-email-event-webhook-signature': signWith(key.privateKey, ts, body), 'x-twilio-email-event-webhook-timestamp': ts } : {}) };
  return call(target, { method: 'POST', url: `/api/v1/webhooks/sendgrid/inbound/${TOKEN}`, csrf: false, body, headers });
}

const push = (token, mutations) => call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations: mutations.map((m) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, op: 'upsert', ...m })) } });
const rowsOf = (tenantId, sql = 'SELECT * FROM supplier_emails WHERE tenant_id = $1 ORDER BY received_at', params = []) => t.db.withTenant({ tenantId }, async (tx) => (await tx.query(sql, [tenantId, ...params])).rows);
const record = async (tenantId, table, id) => (await t.db.withTenant({ tenantId }, (tx) => tx.query(`SELECT data FROM ${table} WHERE tenant_id = $1 AND id = $2`, [tenantId, id]))).rows[0]?.data || null;
const runImports = async (tenantId) => {
  const out = [];
  for (const r of await rowsOf(tenantId, "SELECT id FROM supplier_emails WHERE tenant_id = $1 AND status = 'received' ORDER BY received_at")) out.push(await importSupplierEmail(t.db, records, store, { tenantId, id: r.id }));
  return out;
};
let addrA, addrB;

before(async () => {
  if (skip) return;
  t = await createTestDatabase('supplier_mail');
  mailDir = mkdtempSync(join(tmpdir(), 'ft-supplier-mail-'));
  k = keys();
  configBase = testConfig({});
  configBase.mail = { mailDir, inboundToken: TOKEN, inboundPublicKey: k.publicB64, eventPublicKey: k.publicB64, inboundMaxBytes: 4 * 1024 * 1024 };
  logs = logCapture();
  app = await buildApp({ config: configBase, db: t.db, oidcProviders: {}, logStream: logs.stream });
  await app.ready();
  records = createRecords({ validator: createValidator(), config: configBase, db: t.db });
  store = createMailStore({ mailDir, appEnv: 'test' });
  A = await ownerTenant(t, app, 'Sample Electric');
  B = await ownerTenant(t, app, 'Other Electric');
  crewA = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-sam' });
  const r = await push(A.token, [
    { collection: 'settings', id: 'settings', data: { company: { name: 'Sample Electric', province: 'AB', email: 'office@sample-electric.example' } } },
    { collection: 'employees', id: 'emp-sam', data: { name: 'Sam Sparks', role: 'electrician' } },
    { collection: 'clients', id: 'c-smith', data: { name: 'John Smith', address: '17 Elm St, Calgary AB' } },
    { collection: 'clients', id: 'c-baker', data: { name: 'Ann Baker' } },
    { collection: 'jobs', id: 'job-smith', data: { number: 'J-1043', title: 'Smith residence panel upgrade', clientId: 'c-smith', status: 'in-progress', billingMode: 'tm' } },
    { collection: 'jobs', id: 'job-next', data: { number: 'J-1050', title: 'Warehouse lighting', status: 'in-progress' } },
    { collection: 'jobs', id: 'job-b1', data: { number: 'J-1060', title: 'Kitchen', clientId: 'c-baker', status: 'in-progress' } },
    { collection: 'jobs', id: 'job-b2', data: { number: 'J-1061', title: 'Garage', clientId: 'c-baker', status: 'scheduled' } },
    { collection: 'vendors', id: 'v-eecol', data: { name: 'EECOL Calgary North', email: 'calgarynorth@eecol.com', terms: 'Net 30', active: true } },
    // Automatic day: Sam's stop at EECOL 10:30-10:50 Calgary time (17:30-17:50 UTC), billed to the next job.
    { collection: 'timeEntries', id: 'te-drive', data: { employeeId: 'emp-sam', kind: 'travel', jobId: 'job-next', clockIn: '2026-11-27T17:10:00.000Z', clockOut: '2026-11-27T17:30:00.000Z', source: 'auto' } },
    { collection: 'timeEntries', id: 'te-stop', data: { employeeId: 'emp-sam', kind: 'travel', jobId: 'job-next', supplierId: 'v-eecol', clockIn: '2026-11-27T17:30:00.000Z', clockOut: '2026-11-27T17:50:00.000Z', source: 'auto' } },
    { collection: 'timeEntries', id: 'te-on', data: { employeeId: 'emp-sam', kind: 'travel', jobId: 'job-next', clockIn: '2026-11-27T17:50:00.000Z', clockOut: '2026-11-27T18:10:00.000Z', source: 'auto' } },
    { collection: 'timeEntries', id: 'te-work', data: { employeeId: 'emp-sam', kind: 'work', jobId: 'job-next', clockIn: '2026-11-27T18:10:00.000Z', clockOut: '2026-11-27T22:00:00.000Z', source: 'auto' } },
  ]);
  for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x));
  addrA = (await call(app, { url: '/api/v1/supplier-mail/address', token: A.token })).body.address;
  addrB = (await call(app, { url: '/api/v1/supplier-mail/address', token: B.token })).body.address;
});

after(async () => {
  await app?.close();
  await t?.close();
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});

describe('supplier invoices by email', { skip }, () => {
  test('pdf.js reads the invoice PDF as rows with the cells apart', async () => {
    const text = await pdfText(invoicePdf());
    assert.match(text, /Customer PO:\s+SMITH RES/);
    assert.match(text, /^1\t4\t4\tEA\tBRK-QO120\tSQ D QO 1P 20A BREAKER\t12\.45 \/EA\t49\.80$/m);
    assert.equal(await pdfText(Buffer.from('not a pdf')), '', 'a broken file has no text, and no error');
  });

  test('each company has its own address on the supplier domain, made once', async () => {
    assert.match(addrA, /^bills-[a-z2-9]{12}@inbox\.fishtapehq\.com$/);
    assert.notEqual(addrA, addrB);
    assert.equal((await call(app, { url: '/api/v1/supplier-mail/address', token: A.token })).body.address, addrA, 'stable');
    const token = addrA.slice(6, 18);
    assert.equal(await tenantForToken(t.db, token), A.tenantId);
    assert.equal(await tenantForToken(t.db, 'zzzzzzzzzzzz'), null);
    assert.equal(await tenantForToken(t.db, "x' OR '1'='1"), null);
    // The app role cannot list other companies' addresses.
    const visible = await t.db.withTenant({ tenantId: B.tenantId }, async (tx) => (await tx.query('SELECT tenant_id FROM supplier_mail_addresses')).rows);
    assert.deepEqual(visible.map((r) => r.tenant_id), [B.tenantId]);
    assert.deepEqual(supplierRecipients(['Support@inbox.fishtapehq.com', addrA.toUpperCase(), 'bills-bad@inbox.fishtapehq.com', `bills-${token}@elsewhere.example`], DOMAIN), { tokens: [token], any: true });
  });

  test('the webhook verifies the signature first: unsigned or forged is 403, and nothing is stored', async () => {
    const raw = mime({ to: addrA, messageId: 'forged-1@eecol.com' });
    assert.equal((await inbound(raw, { envelopeTo: [addrA], sign: false })).status, 403);
    assert.equal((await inbound(raw, { envelopeTo: [addrA], key: keys() })).status, 403);
    assert.equal((await rowsOf(A.tenantId)).length, 0);
  });

  test('fail closed: with no verification key every inbound post is refused (503, SendGrid retries)', async () => {
    const config = { ...configBase, mail: { ...configBase.mail, inboundPublicKey: '' } };
    const bare = await buildApp({ config, db: t.db, oidcProviders: {}, logStream: logCapture().stream });
    await bare.ready();
    try {
      const r = await inbound(mime({ to: addrA, messageId: 'nokey-1@eecol.com' }), { envelopeTo: [addrA], target: bare });
      assert.equal(r.status, 503);
      assert.equal(r.body.error.code, 'inbound_signing_not_configured');
    } finally { await bare.close(); }
    assert.equal((await rowsOf(A.tenantId)).length, 0);
  });

  test('mail to an address no company holds is dropped and logged without the address, never guessed', async () => {
    const before = (await t.superPool.query('SELECT count(*)::int AS n FROM supplier_emails')).rows[0].n;
    const hq = (await t.superPool.query('SELECT count(*)::int AS n FROM mail_inbound')).rows[0].n;
    const r = await inbound(mime({ to: `bills-zzzzzzzzzzzz@${DOMAIN}`, messageId: 'stray-1@eecol.com' }), { envelopeTo: [`bills-zzzzzzzzzzzz@${DOMAIN}`] });
    assert.equal(r.status, 200);
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM supplier_emails')).rows[0].n, before);
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM mail_inbound')).rows[0].n, hq, 'not filed in HQ either');
    assert.match(logs.text(), /supplier mail dropped: no company has that address/);
    assert.doesNotMatch(logs.text(), /zzzzzzzzzzzz|eecol\.com/);
  });

  test('an EECOL invoice lands in its company only, the worker files a billable bill on the PO\'s job and bills the stop to it', async () => {
    const hq = (await t.superPool.query('SELECT count(*)::int AS n FROM mail_inbound')).rows[0].n;
    const outbox = (await t.superPool.query('SELECT count(*)::int AS n FROM email_outbox')).rows[0].n;
    const r = await inbound(mime({ to: 'Accounts <ap@sample-electric.example>', messageId: 'inv-1@eecol.com', pdf: invoicePdf() }), { envelopeTo: [addrA] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [row] = await rowsOf(A.tenantId);
    assert.equal(row.status, 'received');
    assert.deepEqual(row.attachments.map((a) => [a.filename, a.contentType]), [['IN0451234.pdf', 'application/pdf']], 'a PDF sent as octet-stream is kept as a PDF');
    assert.equal((await rowsOf(B.tenantId)).length, 0, 'the other company sees nothing');
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM mail_inbound')).rows[0].n, hq, 'never in HQ Mail');
    const queued = (await t.superPool.query("SELECT kind, tenant_id FROM jobs_queue WHERE kind LIKE 'supplier_mail%' AND payload->>'id' = $1", [row.id])).rows;
    assert.deepEqual(queued.map((q) => [q.kind, q.tenant_id]), [['supplier_mail_import', A.tenantId]]);

    const [res] = await runImports(A.tenantId);
    assert.equal(res.status, 'filed', JSON.stringify(res));
    const filed = (await rowsOf(A.tenantId))[0];
    assert.equal(filed.job_id, 'job-smith');
    assert.equal(filed.match.trusted, true);
    assert.equal(filed.dedupe_key, 'eecol:in0451234');
    const bill = await record(A.tenantId, 'bills', res.billId);
    assert.deepEqual([bill.kind, bill.status, bill.vendorId, bill.jobId, bill.number, bill.date, bill.dueDate, bill.totalCents], ['bill', 'open', 'v-eecol', 'job-smith', 'IN0451234', '2026-11-27', '2026-12-27', 21806]);
    assert.equal(bill.lines.length, 4);
    assert.ok(bill.lines.every((l) => l.billable === true));
    assert.equal(bill.source.kind, 'email');
    assert.equal(bill.source.supplierEmailId, row.id);
    assert.match(bill.receipt.dataUrl, /^data:application\/pdf;base64,JVBER/, 'the PDF rides on the bill');

    // The EECOL stop, and the drives into and out of it, now bill to the PO's job; the work does not move.
    for (const id of ['te-drive', 'te-stop', 'te-on']) {
      const e = await record(A.tenantId, 'time_entries', id);
      assert.deepEqual([id, e.jobId, e.poBillId, e.autoPending], [id, 'job-smith', res.billId, false]);
    }
    assert.equal((await record(A.tenantId, 'time_entries', 'te-work')).jobId, 'job-next');
    assert.deepEqual(filed.stop_link.entryIds.sort(), ['te-drive', 'te-on', 'te-stop']);
    // Later checks are queued, and nothing that sends email or texts was.
    const later = (await t.superPool.query("SELECT count(*)::int AS n FROM jobs_queue WHERE kind = 'supplier_mail_stops' AND payload->>'id' = $1", [row.id])).rows[0].n;
    assert.equal(later, 4);
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM email_outbox')).rows[0].n, outbox, 'no email');
    const kinds = (await t.superPool.query("SELECT DISTINCT kind FROM jobs_queue WHERE tenant_id = $1 AND created_at > now() - interval '5 minutes'", [A.tenantId])).rows.map((x) => x.kind);
    assert.ok(kinds.every((x) => x.startsWith('supplier_mail_') || x.startsWith('qbo_')), kinds.join(','));
    const audit = (await t.superPool.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'supplier_mail.filed'", [A.tenantId])).rows[0].n;
    assert.equal(audit, 1);
  });

  test('the later check puts the stop back on the PO\'s job when the phone moved it', async () => {
    const [row] = await rowsOf(A.tenantId);
    // The phone, not yet having pulled the change, resolves the stop to the next job.
    const version = (await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("SELECT version FROM time_entries WHERE tenant_id = $1 AND id = 'te-stop'", [A.tenantId]))).rows[0].version;
    const r = await push(A.token, [{ collection: 'timeEntries', id: 'te-stop', baseVersion: version, data: { ...(await record(A.tenantId, 'time_entries', 'te-stop')), jobId: 'job-next', poBillId: null, autoPending: false } }]);
    assert.equal(r.body.results[0].status, 'ok', JSON.stringify(r.body.results[0]));
    assert.equal((await record(A.tenantId, 'time_entries', 'te-stop')).jobId, 'job-next');
    const link = await recheckStops(t.db, records, { tenantId: A.tenantId, id: row.id });
    assert.ok(link.changed >= 1);
    assert.equal((await record(A.tenantId, 'time_entries', 'te-stop')).jobId, 'job-smith');
  });

  test('never twice: the same Message-ID is kept once, and the same invoice number by another email is a duplicate', async () => {
    const again = await inbound(mime({ to: addrA, messageId: 'inv-1@eecol.com', pdf: invoicePdf() }), { envelopeTo: [addrA] });
    assert.equal(again.status, 200);
    assert.equal((await rowsOf(A.tenantId)).length, 1, 'SendGrid retried: still one');
    await inbound(mime({ to: addrA, messageId: 'inv-1-resent@eecol.com', subject: 'Copy of invoice IN0451234', pdf: invoicePdf() }), { envelopeTo: [addrA] });
    const [res] = await runImports(A.tenantId);
    assert.equal(res.status, 'duplicate');
    const bills = (await t.db.withTenant({ tenantId: A.tenantId }, (tx) => tx.query("SELECT id FROM bills WHERE tenant_id = $1 AND data->>'number' = 'IN0451234'", [A.tenantId]))).rows;
    assert.equal(bills.length, 1, 'one bill');
  });

  test('an unsure PO waits in From email with suggestions; one tap files it; a second tap is refused', async () => {
    await inbound(mime({ to: addrA, messageId: 'inv-2@eecol.com', subject: 'EECOL Invoice IN0451300', pdf: invoicePdf((s) => s.replace('SMITH RES', 'BAKER').replace('IN0451234', 'IN0451300')) }), { envelopeTo: [addrA] });
    const [res] = await runImports(A.tenantId);
    assert.equal(res.status, 'needs_job');
    const list = await call(app, { url: '/api/v1/supplier-mail', token: A.token });
    assert.equal(list.status, 200);
    const item = list.body.items.find((i) => i.number === 'IN0451300');
    assert.equal(item.po, 'BAKER');
    assert.match(item.note, /Not sure which job/);
    assert.deepEqual(item.suggestions.map((s) => s.jobId).sort(), ['job-b1', 'job-b2']);
    assert.ok(!('text' in item), 'the list carries no email text');
    const detail = await call(app, { url: `/api/v1/supplier-mail/${item.id}`, token: A.token });
    assert.equal(detail.body.lines.length, 4);
    assert.equal(detail.body.attachments[0].filename, 'IN0451234.pdf');
    const filed = await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${item.id}/file`, token: A.token, body: { jobId: 'job-b2' } });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.equal((await record(A.tenantId, 'bills', filed.body.billId)).jobId, 'job-b2');
    const twice = await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${item.id}/file`, token: A.token, body: { jobId: 'job-b1' } });
    assert.equal(twice.status, 409);
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${item.id}/file`, token: A.token, body: { jobId: 'no-such-job' } })).status, 409);
  });

  test('a sender that can\'t be confirmed is never filed by itself, even with a clear PO', async () => {
    await inbound(mime({ to: addrA, from: 'EECOL <eecol.invoices@gmail.com>', messageId: 'spoof-1@gmail.com', subject: 'Invoice IN0451400', pdf: invoicePdf((s) => s.replace('IN0451234', 'IN0451400')) }),
      { envelopeTo: [addrA], dkim: '{@gmail.com : pass}', spf: 'pass' });
    const [res] = await runImports(A.tenantId);
    assert.equal(res.status, 'needs_job');
    const row = (await rowsOf(A.tenantId)).find((r) => r.message_id === 'spoof-1@gmail.com');
    assert.equal(row.match.trusted, false);
    assert.equal(row.match.jobId, 'job-smith', 'the job is still suggested');
    assert.match(row.note, /couldn’t be confirmed/);
  });

  test('office only, company only: crews are refused, another company sees nothing, downloads are inert', async () => {
    const [row] = await rowsOf(A.tenantId);
    assert.equal((await call(app, { url: '/api/v1/supplier-mail', token: crewA.token })).status, 403);
    assert.equal((await call(app, { url: '/api/v1/supplier-mail/address', token: crewA.token })).status, 403);
    assert.equal((await call(app, { url: `/api/v1/supplier-mail/${row.id}`, token: B.token })).status, 404);
    assert.equal((await call(app, { url: `/api/v1/supplier-mail/${row.id}/files/0`, token: B.token })).status, 404);
    assert.deepEqual((await call(app, { url: '/api/v1/supplier-mail?view=all', token: B.token })).body.items, []);
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/supplier-mail/${row.id}/file`, token: B.token, body: { jobId: 'job-smith' } })).status, 404);
    const f = await call(app, { url: `/api/v1/supplier-mail/${row.id}/files/0`, token: A.token });
    assert.equal(f.status, 200);
    assert.equal(f.headers['content-type'], 'application/pdf');
    assert.match(f.headers['content-disposition'], /^attachment; filename="IN0451234\.pdf"/);
    assert.equal(f.headers['x-content-type-options'], 'nosniff');
    assert.match(f.headers['content-security-policy'], /sandbox/);
    const eml = await call(app, { url: `/api/v1/supplier-mail/${row.id}/files/original`, token: A.token });
    assert.equal(eml.headers['content-type'], 'application/octet-stream', 'message/rfc822 is not served as itself');
  });

  test('spam is kept out of the import, attachments are kept only when small and safe', async () => {
    await inbound(mime({ to: addrA, messageId: 'spam-1@x.example', subject: 'You won' }), { envelopeTo: [addrA], spam: '9.5' });
    const row = (await rowsOf(A.tenantId)).find((r) => r.message_id === 'spam-1@x.example');
    assert.equal(row.status, 'junk');
    assert.equal((await t.superPool.query("SELECT count(*)::int AS n FROM jobs_queue WHERE payload->>'id' = $1", [row.id])).rows[0].n, 0);
    assert.equal(keepAttachment({ filename: 'x.exe', contentType: 'application/x-msdownload', bytes: new Uint8Array(10) }), false);
    assert.equal(keepAttachment({ filename: 'big.pdf', contentType: 'application/pdf', bytes: new Uint8Array(11 * 1024 * 1024) }), false);
    assert.equal(keepAttachment({ filename: 'inv.pdf', contentType: 'application/octet-stream', bytes: new Uint8Array(10) }), true);
    assert.equal(keepAttachment({ filename: 'page.html', contentType: 'text/html', bytes: new Uint8Array(10) }), true);
  });

  test('a new address: the old one stops working at once; only an owner or admin can make one', async () => {
    const old = addrA;
    const r = await call(app, { method: 'POST', url: '/api/v1/supplier-mail/address/new', token: A.token });
    assert.equal(r.status, 200);
    assert.notEqual(r.body.address, old);
    assert.equal(await tenantForToken(t.db, old.slice(6, 18)), null);
    assert.equal(await tenantForToken(t.db, r.body.address.slice(6, 18)), A.tenantId);
    const office = await addMember(t, app, A.tenantId, { role: 'office' });
    assert.equal((await call(app, { method: 'POST', url: '/api/v1/supplier-mail/address/new', token: office.token })).status, 403);
    const before = (await rowsOf(A.tenantId)).length;
    await inbound(mime({ to: old, messageId: 'old-address-1@eecol.com' }), { envelopeTo: [old] });
    assert.equal((await rowsOf(A.tenantId)).length, before);
  });

  test('the tables are under forced RLS for the app role (supplier_emails) and company-scoped (addresses)', async () => {
    const { rows } = await t.superPool.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('supplier_emails', 'supplier_mail_addresses') ORDER BY relname");
    assert.deepEqual(rows.map((r) => [r.relname, r.relrowsecurity, r.relforcerowsecurity]), [['supplier_emails', true, true], ['supplier_mail_addresses', true, false]]);
    assert.deepEqual((await t.appPool.query('SELECT count(*)::int AS n FROM supplier_emails')).rows[0].n, 0, 'no company set: nothing');
    assert.deepEqual((await t.appPool.query('SELECT count(*)::int AS n FROM supplier_mail_addresses')).rows[0].n, 0, 'no company set: nothing');
  });
});
