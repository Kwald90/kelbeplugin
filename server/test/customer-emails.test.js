// The three emails the office sends a customer by hand, from the button to what leaves for the mail
// provider: a copy of a signed ticket, the written notice of extra work, and a statement. Who they go to,
// who may send them, and the most in a day. The provider is a stand-in: nothing reaches the network.
//   CUSTOMER_EMAILS_OUT=<file>  also saves the three messages, to look at or to send to yourself.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, call, ownerTenant, startApp } from './support/app.js';
import { setFetch } from '../src/integrations/http.js';
import { dispatchTenant } from '../src/integrations/outbox.js';
import { createSealer } from '../src/lib/crypto.js';
import { createRecords } from '../src/services/records.js';
import { createValidator } from '../src/schemas.js';
import { LOGO_CID, customerEmailHtml, logoAttachment } from '../src/email/customer-email.js';
import { documentView, statementView, ticketNoticeView } from '../src/email/customer-views.js';
import { mailSendBody } from '../src/integrations/sendgrid.js';
import { CUSTOMER_SENDS_PER_DAY } from '../src/services/send-cap.js';
import { buildSignature } from '../../electrical-app/js/lib/esign.js';
import { newTicket } from '../../electrical-app/js/lib/tickets.js';

const PAD = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
let t, app, config, records, A, B, office, sam;
const sent = [];
const push = async (token, list) => { const r = await call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations: list.map(([collection, id, data]) => ({ mid: `m-${randomBytes(6).toString('hex')}`, collection, id, op: 'upsert', baseVersion: null, data })) } }); for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x)); };
const post = (token, url, body = {}) => call(app, { method: 'POST', url: `/api/v1/${url}`, token, body });
const deliver = () => dispatchTenant({ db: t.db, records, sealer: createSealer(config.secretsMasterKey), tenantId: A.tenantId });
const bare = ({ id, ...d }) => d;

before(async () => {
  if (skip) return;
  setFetch(async (url, init) => { assert.match(String(url), /^https:\/\/api\.resend\.com\//); sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: `em-${sent.length}` }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  t = await createTestDatabase('customer_emails');
  ({ app, config } = await startApp(t));
  records = createRecords({ validator: createValidator(), config, db: t.db });
  A = await ownerTenant(t, app, 'Example Electric'); B = await ownerTenant(t, app, 'Another Electric');
  for (const [id, name, role] of [['emp-off', 'Olive Office', 'office'], ['emp-sam', 'Sam Sparks', 'electrician']]) assert.equal((await post(A.token, 'employees', { id, name, role })).status, 201);
  office = await addMember(t, app, A.tenantId, { role: 'office', employeeId: 'emp-off' });
  sam = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-sam' });
  const settings = { company: { name: 'Example Electric', province: 'MB', phone: '204-555-0100', email: 'office@example-electric.test', logo: LOGO }, tickets: { agreementText: 'I confirm the work listed above was requested and done.' } };
  await push(A.token, [
    ['settings', 'settings', settings],
    ['clients', 'gc', { name: 'Prairie <b>Builders</b>', email: 'pm@prairie.test', credit: { statementEmail: 'accounts@prairie.test' } }],
    ['clients', 'nomail', { name: 'No Email Ltd' }],
    ['jobs', 'j1', { number: 'J-1042', title: 'Clinic fit-up', clientId: 'gc', status: 'in-progress', billingMode: 'fixed', changeOrders: [] }],
    ['invoices', 'i1', { number: 'INV-3010', clientId: 'gc', jobId: 'j1', status: 'sent', issueDate: '2026-11-01', dueDate: '2026-11-15', taxes: [], lines: [{ kind: 'labour', description: 'Rough-in', qty: 1, unitCents: 185000 }] }],
    ['payments', 'p1', { invoiceId: 'i1', amountCents: 60000, date: '2026-11-20', method: 'cheque' }],
  ]);
  const make = (id, date) => ({ id, ...newTicket({ job: { id: 'j1', clientId: 'gc' }, employee: { id: 'emp-sam' }, settings, date }), title: 'Move two pot lights', description: 'Asked for on site', requestedBy: 'Pat Example', labour: [{ employeeId: 'emp-sam', name: 'Sam Sparks', hours: 1.5 }], materials: [{ description: 'Pot light', qty: 2, unit: 'ea' }] });
  const signed = make('signed', '2026-12-10');
  const sig = await buildSignature({ docType: 'fieldTicket', doc: signed, signerName: 'Pat Example', signerEmail: 'pat@prairie.test', dataUrl: PAD, capturedBy: { employeeId: 'emp-sam', name: 'Sam Sparks' }, id: 'sig-1' });
  await push(sam.token, [['signatures', 'sig-1', bare(sig)], ['fieldTickets', 'signed', { ...bare(signed), status: 'signed', signatureId: 'sig-1', signedAt: sig.signedAt, signerName: 'Pat Example' }], ['fieldTickets', 'stale', bare(make('stale', '2026-12-01'))]]);
});
after(async () => { setFetch(null); await app?.close(); await t?.close(); });

describe('emails the office sends a customer', { skip }, () => {
  test('without the company’s own email connected, nothing is queued', async () => {
    for (const [url, body] of [['tickets/signed/send', { kind: 'copy' }], ['statements/gc/send', {}]]) {
      const r = await post(office.token, url, body);
      assert.equal(r.status, 409); assert.equal(r.body.error.code, 'not_connected');
    }
    const c = await call(app, { method: 'PUT', url: '/api/v1/integrations/resend', token: A.token, body: { secrets: { 'resend.api_key': `re_${randomBytes(12).toString('hex')}`, 'resend.from': 'office@example-electric.test' } } });
    assert.equal(c.status, 200);
  });

  test('only the office of that company', async () => {
    for (const [url, body] of [['tickets/signed/send', { kind: 'copy' }], ['statements/gc/send', {}], ['receivables/recheck/gc', {}]]) {
      assert.equal((await call(app, { method: 'POST', url: `/api/v1/${url}`, body })).status, 401, `${url} signed out`);
      assert.equal((await post(sam.token, url, body)).status, 403, `${url} electrician`);
      assert.equal((await post(B.token, url, body)).status, url.startsWith('statements') ? 409 : 404, `${url} another company`);
    }
    assert.equal((await call(app, { url: '/api/v1/statements/gc', token: sam.token })).status, 403);
    assert.equal((await call(app, { url: '/api/v1/statements/gc', token: B.token })).status, 404);
    assert.equal(sent.length, 0);
  });

  test('a copy, a notice and a statement each leave once, to the right address, with the right words', async () => {
    for (const [url, body, to] of [['tickets/signed/send', { kind: 'copy' }, 'pat@prairie.test'], ['tickets/stale/send', { kind: 'notice' }, 'accounts@prairie.test'], ['statements/gc/send', { from: '2026-10-01', to: '2026-12-26' }, 'accounts@prairie.test']]) {
      const r = await post(office.token, url, body);
      assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.to, to);
    }
    assert.equal((await deliver()).sent, 3);
    assert.equal((await deliver()).sent, 0, 'never twice');
    const [copy, notice, statement] = ['Your copy', 'Written notice', 'Statement'].map((s) => sent.find((m) => m.subject.startsWith(s)));
    assert.deepEqual([copy, notice, statement].map((m) => [m.to].flat()), [['pat@prairie.test'], ['accounts@prairie.test'], ['accounts@prairie.test']]);
    assert.match(copy.text, /^Hi Pat,/); assert.match(copy.text, /Move two pot lights/); assert.match(copy.text, /Signed by Pat Example, /); assert.match(copy.text, /call 204-555-0100/); assert.match(notice.text, /Clinic fit-up|J-1042/);
    assert.match(statement.text, /INV-3010/); assert.match(statement.text, /Balance: \$1,250\.00/);
    for (const m of sent) { assert.ok(!m.html.includes('<b>'), 'a name is never markup'); assert.equal(m.from, 'Example Electric <office@example-electric.test>', 'a bare address gets the company name'); assert.ok(m.html.includes(`cid:${LOGO_CID}`)); assert.deepEqual(m.attachments.map((a) => [a.content_id, a.content_type, a.content]), [[LOGO_CID, 'image/png', LOGO.split(',')[1]]]); }
    assert.match(copy.html, /Signed by<\/div>\s*<div[^>]*>Pat Example</); assert.match(copy.html, /What was agreed/); assert.match(statement.html, /\$1,250\.00 is past due/);
    for (const s of [notice.html, notice.text]) assert.match(s, /Agreement on the ticket, not signed/, 'an unsigned agreement never reads as signed');
    if (process.env.CUSTOMER_EMAILS_OUT) writeFileSync(process.env.CUSTOMER_EMAILS_OUT, JSON.stringify([copy, notice, statement].map(({ subject, text, html }) => ({ subject, text, html })), null, 1));
  });

  test('no address: said, not guessed', async () => {
    const r = await post(office.token, 'statements/nomail/send');
    assert.equal(r.status, 400); assert.match(r.body.error.message, /email address/);
  });

  test('the most in a day', async () => {
    await t.superPool.query(`INSERT INTO outbox (tenant_id, id, data, version, change_seq) SELECT $1, 'fill-' || n, '{"channel":"email","kind":"statement","status":"sent","to":"a@b.test"}'::jsonb, 1, 0 FROM generate_series(1, $2::int) n`, [A.tenantId, CUSTOMER_SENDS_PER_DAY - 3]);
    for (const [url, body] of [['statements/gc/send', {}], ['tickets/signed/send', { kind: 'copy' }]]) {
      const r = await post(office.token, url, body);
      assert.equal(r.status, 429, JSON.stringify(r.body)); assert.equal(r.body.error.code, 'daily_limit');
    }
  });
});

describe('how a customer email looks', () => {
  const company = { name: 'Example <i>Electric</i>', phone: '204-555-0100', logo: LOGO };

  test('nothing in a message is trusted: markup, links and sizes', () => {
    const bad = '"><script>alert(1)</script>';
    const view = { label: bad, title: bad, preview: bad, intro: [bad, { a: 1 }], panel: { label: bad, value: bad, note: bad, alert: 'x' }, button: { label: bad, url: 'javascript:alert(1)' }, facts: [[bad, bad], 'x', null],
      sections: [{ title: bad, columns: [{ label: bad }], rows: [[bad], 'x', null] }, { title: bad, text: bad }, null, 7], closing: bad };
    const html = customerEmailHtml({ company, view, subject: bad, logo: logoAttachment(company) });
    assert.ok(!/<script|<i>|javascript:|\[object/i.test(html));
    for (const url of ['http://x.test', 'https://x.test/"onclick="a', 'data:text/html,x', '']) assert.ok(!customerEmailHtml({ company, view: { button: { label: 'Pay', url } } }).includes('<a '), url);
    for (const v of [null, 'x', [], 5, {}]) assert.match(customerEmailHtml({ company, view: v, text: 'Hello' }), /^<!doctype html>/);
    assert.ok(customerEmailHtml({ company, view: { sections: [{ columns: [{ label: 'a' }], rows: Array.from({ length: 5000 }, () => ['x'.repeat(5000)]) }] } }).length < 200_000);
  });

  test('a logo only when it is a real picture kept in Settings', () => {
    assert.equal(logoAttachment({ logo: LOGO }).attachment.contentId, LOGO_CID);
    for (const logo of [undefined, '', 'https://x.test/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAAA', 'data:image/png;base64,"><b>', 7]) assert.equal(logoAttachment({ logo }), null);
    const wide = Buffer.alloc(33); wide.writeUInt32BE(0x89504e47, 0); wide.writeUInt32BE(320, 16); wide.writeUInt32BE(40, 20);
    const l = logoAttachment({ logo: `data:image/png;base64,${wide.toString('base64')}` });
    assert.deepEqual([l.width, l.height], [220, 28]);
    const a = mailSendBody({ from: 'a@b.test', to: 'c@d.test', subject: 's', text: 't', attachments: [l.attachment] }).attachments[0];
    assert.deepEqual([a.disposition, a.content_id, a.type], ['inline', LOGO_CID, 'image/png'], 'the same through SendGrid');
  });

  test('a long statement still adds up: older lines become one balance', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ date: '2026-11-01', type: 'invoice', number: `INV-${i + 1}`, chargeCents: 100, creditCents: 0, balanceCents: (i + 1) * 100 }));
    const v = statementView({ client: { name: 'Prairie' }, company, currency: 'CAD', statement: { from: '2026-10-01', to: '2026-12-26', openingCents: 0, rows, closingCents: 30000, aging: { current: 30000 } } });
    const shown = v.sections[0].rows;
    assert.deepEqual([shown.length, shown[0][1], shown[0][3], shown.at(-1)[3]], [121, 'Balance after 180 earlier lines', '$180.00', '$300.00']);
    const html = customerEmailHtml({ company, view: v });
    assert.ok(html.length < 100_000, `${html.length}: Gmail cuts longer messages off`);
    assert.ok(html.includes('INV-300<')); assert.ok(!html.includes('past due'));
    const credit = statementView({ client: {}, company, currency: 'CAD', statement: { from: '2026-10-01', to: '2026-12-26', openingCents: -500, rows: [], closingCents: -500, aging: {} } });
    assert.deepEqual([credit.panel.label, credit.panel.value], ['Credit on your account', '$5.00']);
  });

  test('a refused ticket says who and when; an invoice has a pay button only when it can be paid', () => {
    const n = customerEmailHtml({ company, view: ticketNoticeView({ number: 'T-1', date: '2026-12-10', title: 'Move', refusal: { by: 'Pat' } }, { job: { number: 'J-1' }, company, kind: 'refusal', refusedAt: 'Dec 10, 2026, 3:42 p.m.' }) });
    assert.match(n, />Refused</); assert.match(n, /By Pat, Dec 10, 2026, 3:42 p\.m\./);
    const inv = (payUrl) => customerEmailHtml({ company, view: documentView({ what: 'Invoice', doc: { number: 'INV-1' }, company, greeting: 'Hi,', message: 'Here it is.', amount: { label: 'Amount due', cents: 5000 }, day: { label: 'Due', on: '2027-01-14' }, payUrl, currency: 'CAD' }) });
    assert.match(inv('https://x.test/pay'), /<a href="https:\/\/x\.test\/pay"[^>]*>Pay online</); assert.ok(!inv(null).includes('Pay online')); assert.match(inv(null), /Due Jan 14, 2027/);
  });
});
