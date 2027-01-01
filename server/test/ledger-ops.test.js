// Fishtape Books phases 2 and 3 (migration 0190, routes/v1/ledger-ops.js): paying bills by cheque,
// voiding a cheque, reconciling the bank to a statement, filing and paying a GST/HST return, and the
// year-end close. Who may do what, and the books balancing after each step.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, call, ownerTenant, startApp } from './support/app.js';

let t, app, A, office, sparky;
const mut = (o) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, ...o });
const push = async (token, mutations) => {
  const r = await call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations } });
  for (const x of r.body.results || []) assert.equal(x.status, 'ok', JSON.stringify(x));
  return r;
};
const L = '/api/v1/ledger';
const get = (token, url) => call(app, { url: `${L}${url}`, token });
const post = (token, url, body = {}) => call(app, { method: 'POST', url: `${L}${url}`, token, body });
const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const acct = async (key) => (await get(A.token, '/accounts')).body.accounts.find((a) => a.key === key);
const entries = async (prefix) => (await get(A.token, '/entries?limit=2000')).body.entries.filter((e) => e.source.startsWith(prefix));
const bill = (o) => ({ kind: 'bill', status: 'open', date: '2025-07-05', dueDate: '2025-08-04', lines: [{ description: 'Wire', qty: 1, unitCents: 20000, costType: 'material', jobId: 'j1' }], taxes: [{ id: 'GST', cents: 1000 }], ...o });
const balanced = async (asOf) => {
  const tb = ok(await get(office.token, `/reports/trial-balance?asOf=${asOf}`));
  assert.equal(tb.balanced, true, 'trial balance');
  const bs = ok(await get(office.token, `/reports/balance-sheet?asOf=${asOf}`));
  assert.equal(bs.balanced, true, 'balance sheet');
  return bs;
};

before(async () => {
  if (skip) return;
  t = await createTestDatabase('ledger_ops');
  ({ app } = await startApp(t));
  A = await ownerTenant(t, app, 'Alpha Electric');
  office = await addMember(t, app, A.tenantId, { role: 'office' });
  sparky = await addMember(t, app, A.tenantId, { role: 'electrician' });
  await push(A.token, [
    mut({ collection: 'clients', id: 'c1', op: 'upsert', data: { name: 'Jane Smith' } }),
    mut({ collection: 'jobs', id: 'j1', op: 'upsert', data: { number: 'J-1', title: 'Shop', clientId: 'c1', status: 'in-progress' } }),
    mut({ collection: 'vendors', id: 'v1', op: 'upsert', data: { name: 'EECOL' } }),
    mut({ collection: 'vendors', id: 'v2', op: 'upsert', data: { name: 'Guillevin' } }),
    mut({ collection: 'invoices', id: 'inv-1', op: 'upsert', data: { number: 'INV-1', clientId: 'c1', jobId: 'j1', status: 'sent', issueDate: '2025-07-02', dueDate: '2025-08-01', taxes: [{ id: 'GST', label: 'GST', pct: 5 }], lines: [{ kind: 'labour', qty: 1, unitCents: 100000 }] } }),
    mut({ collection: 'payments', id: 'pay-1', op: 'upsert', data: { invoiceId: 'inv-1', clientId: 'c1', amountCents: 105000, method: 'transfer', date: '2025-07-10' } }),
    mut({ collection: 'bills', id: 'b1', op: 'upsert', data: bill({ number: 'E-1', vendorId: 'v1' }) }),
    mut({ collection: 'bills', id: 'b2', op: 'upsert', data: bill({ number: 'E-2', vendorId: 'v1', lines: [{ description: 'Panel', qty: 1, unitCents: 30000, costType: 'material', jobId: 'j1' }], taxes: [{ id: 'GST', cents: 1500 }] }) }),
    mut({ collection: 'bills', id: 'b3', op: 'upsert', data: bill({ number: 'G-1', vendorId: 'v2', dueDate: '2025-07-06', lines: [{ description: 'Boxes', qty: 1, unitCents: 10000, costType: 'material', jobId: 'j1' }], taxes: [{ id: 'GST', cents: 500 }] }) }),
  ]);
  ok(await post(A.token, '/setup', { startDate: '2025-06-01' }));
});
after(async () => { await app?.close(); await t?.close(); });

describe('paying bills, the bank, tax returns, year end', { skip }, () => {
  let bank, cheque1001, cheque1002;

  test('payables: open bills by supplier and age', async () => {
    const p = ok(await get(office.token, '/payables?asOf=2025-08-20'));
    assert.equal(p.totalCents, 21000 + 31500 + 10500);
    const eecol = p.rows.find((r) => r.vendorId === 'v1');
    assert.equal(eecol.totalCents, 52500);
    assert.equal(eecol.buckets.d30, 52500, 'due Aug 4, 16 days late');
    assert.equal(p.rows.find((r) => r.vendorId === 'v2').buckets.d60, 10500, 'due Jul 6, 45 days late');
    assert.equal(p.quickbooksPays, false);
    assert.equal((await get(sparky.token, '/payables')).status, 403);
  });

  test('a cheque run: one cheque per supplier, bills paid, one entry per cheque', async () => {
    bank = await acct('bank');
    const body = { date: '2025-07-15', accountId: bank.id, method: 'cheque', firstNumber: 1001, billIds: ['b1', 'b2', 'b3'] };
    assert.equal((await post(office.token, '/pay-run', body)).status, 403, 'the office reads; owners and admins pay');
    assert.equal((await post(A.token, '/pay-run', { ...body, firstNumber: undefined })).status, 400);
    const r = ok(await post(A.token, '/pay-run', body));
    assert.equal(r.payments.length, 2);
    [cheque1001, cheque1002] = r.payments;
    assert.deepEqual([cheque1001.number, cheque1001.payee, cheque1001.amountCents], [1001, 'EECOL', 52500], 'the biggest cheque first');
    assert.deepEqual([cheque1002.number, cheque1002.payee, cheque1002.amountCents], [1002, 'Guillevin', 10500]);
    const b1 = (await call(app, { url: '/api/v1/bills/b1', token: A.token })).body;
    const rec = b1.data || b1;
    assert.equal(rec.status, 'paid');
    assert.equal(rec.payment.number, 1001);
    assert.equal((await entries('cheque:')).length, 2);
    assert.equal((await entries('billpay:')).length, 0, 'the cheque is the payment, not each bill');
    assert.equal((await acct('ap')).balanceCents, 0);
    assert.equal((await post(A.token, '/pay-run', body)).status, 409, 'the bills are not open any more');
    const reg = ok(await get(office.token, '/payments'));
    assert.equal(reg.payments.length, 2);
    assert.equal(reg.nextCheque[bank.id], 1003);
    await balanced('2025-07-31');
  });

  test('voiding a cheque reopens its bills; its number stays used', async () => {
    assert.equal((await post(A.token, `/payments/${cheque1002.id}/void`, {})).status, 400, 'a reason');
    const v = ok(await post(A.token, `/payments/${cheque1002.id}/void`, { reason: 'Printed crooked', date: '2025-07-16' }));
    assert.equal(v.payment.status, 'void');
    assert.equal(v.reopened, 1);
    assert.equal((await acct('ap')).balanceCents, 10500);
    assert.equal((await post(A.token, `/payments/${cheque1002.id}/void`, { reason: 'again' })).status, 409);
    const reuse = await post(A.token, '/pay-run', { date: '2025-07-15', accountId: bank.id, method: 'cheque', firstNumber: 1002, billIds: ['b3'] });
    assert.equal(reuse.status, 409);
    assert.equal(reuse.body.error.code, 'cheque_number_used');
    const again = ok(await post(A.token, '/pay-run', { date: '2025-07-15', accountId: bank.id, method: 'cheque', firstNumber: 1003, billIds: ['b3'] }));
    assert.equal(again.payments[0].number, 1003);
    assert.equal((await acct('ap')).balanceCents, 0);
  });

  test('reconciling the bank: import, auto-match, record the fee, finish only when it agrees', async () => {
    const lines = [
      { date: '2025-07-11', cents: 105000, description: 'E-TRANSFER JANE SMITH' },
      { date: '2025-07-20', cents: -52500, description: 'CHEQUE 1001', ref: '1001' },
      { date: '2025-07-22', cents: -10500, description: 'CHEQUE 1003', ref: '1003' },
      { date: '2025-07-31', cents: -495, description: 'MONTHLY FEE' },
    ];
    assert.deepEqual(ok(await post(A.token, `/bank/${bank.id}/import`, { lines })), { added: 4, skipped: 0 });
    assert.deepEqual(ok(await post(A.token, `/bank/${bank.id}/import`, { lines })), { added: 0, skipped: 4 }, 'the same statement twice adds nothing');
    const start = { accountId: bank.id, statementDate: '2025-07-31', statementCents: 105000 - 52500 - 10500 - 495 };
    let d = ok(await post(A.token, '/recs', start));
    assert.equal((await post(A.token, '/recs', start)).status, 409, 'one in progress per account');
    assert.equal(d.statement.filter((s) => s.matched).length, 3, 'deposit and both cheques matched');
    assert.ok(d.lines.filter((l) => l.cleared).length >= 5, 'the voided cheque and its reversal cleared together');
    assert.equal(d.summary.differenceCents, -495);
    assert.equal((await post(A.token, `/recs/${d.rec.id}/finish`)).status, 422);
    const fee = d.statement.find((s) => !s.matched);
    const fees = await acct('exp.fees');
    d = ok(await post(A.token, `/recs/${d.rec.id}/record`, { bankLineId: fee.id, accountId: fees.id }));
    assert.equal(d.summary.balanced, true, JSON.stringify(d.summary));
    assert.equal((await post(A.token, `/recs/${d.rec.id}/record`, { bankLineId: fee.id, accountId: fees.id })).status, 409);
    d = ok(await post(A.token, `/recs/${d.rec.id}/finish`));
    assert.equal(d.rec.status, 'done');
    const b = ok(await get(office.token, '/bank')).accounts.find((x) => x.id === bank.id);
    assert.equal(b.lastRec.statementDate, '2025-07-31');
    assert.equal(b.balanceCents, start.statementCents);
    assert.equal((await post(A.token, '/recs', { ...start, statementDate: '2025-07-30' })).status, 400, 'statements move forward');
    ok(await post(A.token, `/recs/${d.rec.id}/reopen`, { reason: 'Check a line' }));
    ok(await post(A.token, `/recs/${d.rec.id}/finish`));
    await balanced('2025-07-31');
  });

  test('a GST/HST return: worked out from the ledger, filed (books closed), paid, undone', async () => {
    const pv = ok(await get(office.token, '/tax/preview?kind=gst&from=2025-07-01&to=2025-09-30'));
    assert.equal(pv.salesCents, 100000);
    assert.equal(pv.collectedCents, 5000);
    assert.equal(pv.creditsCents, 3000);
    assert.equal(pv.netCents, 2000);
    assert.deepEqual(pv.lines.map((l) => l.line), ['101', '105', '108', '109']);
    assert.equal((await post(office.token, '/tax/returns', { kind: 'gst', from: '2025-07-01', to: '2025-09-30' })).status, 403);
    const f = ok(await post(A.token, '/tax/returns', { kind: 'gst', from: '2025-07-01', to: '2025-09-30', reference: 'CRA-123', lockBooks: true }));
    assert.equal(f.return.netCents, 2000);
    assert.equal(f.booksThrough, '2025-09-30');
    assert.equal((await acct('tax.gst')).balanceCents, 0);
    assert.equal((await acct('tax.itc')).balanceCents, 0);
    assert.equal((await acct('tax.remit.gst')).balanceCents, 2000);
    assert.equal((await post(A.token, '/tax/returns', { kind: 'gst', from: '2025-09-01', to: '2025-09-30' })).status, 409, 'overlaps');
    const next = ok(await get(office.token, '/tax/preview?kind=gst&from=2025-10-01&to=2025-12-31'));
    assert.equal(next.netCents, 0, 'nothing carried twice');
    const paid = ok(await post(A.token, `/tax/returns/${f.return.id}/pay`, { date: '2025-10-15', accountId: bank.id }));
    assert.equal(paid.return.paidOn, '2025-10-15');
    assert.equal((await acct('tax.remit.gst')).balanceCents, 0);
    assert.equal((await post(A.token, `/tax/returns/${f.return.id}/pay`, { date: '2025-10-15', accountId: bank.id })).status, 409);
    const tax = ok(await get(office.token, '/tax'));
    assert.equal(tax.returns.length, 1);
    assert.equal(tax.kinds.find((k) => k.id === 'gst').used, true);
    ok(await post(A.token, `/tax/returns/${f.return.id}/undo`, { reason: 'Filed the wrong period' }));
    assert.equal((await acct('tax.gst')).balanceCents, 5000, 'undoing puts the tax back');
    assert.equal((await acct('tax.remit.gst')).balanceCents, 0);
    await balanced('2025-12-31');
    // File it again for the year-end test.
    ok(await post(A.token, '/tax/returns', { kind: 'gst', from: '2025-07-01', to: '2025-09-30' }));
  });

  test('the year-end close: profit to retained earnings, the P&L still shows the year, reopen', async () => {
    const y = ok(await get(office.token, '/yearend'));
    // Every finished year since, newest first: one more each January 1.
    assert.equal(y.ends.at(-1), '2025-12-31');
    assert.deepEqual(y.ends, y.ends.map((_, i) => `${2024 + y.ends.length - i}-12-31`), 'no year missing');
    const net = 100000 - 60000 - 495;
    assert.equal(ok(await get(office.token, '/yearend/preview?through=2025-12-31')).netCents, net);
    assert.equal((await post(A.token, '/yearend', { through: '2025-12-30' })).status, 400, 'not a year end');
    assert.equal((await post(office.token, '/yearend', { through: '2025-12-31' })).status, 403);
    const c = ok(await post(A.token, '/yearend', { through: '2025-12-31', lockBooks: true }));
    assert.equal(c.netCents, net);
    assert.equal(c.booksThrough, '2025-12-31');
    const e = (await get(A.token, '/entries?limit=2000')).body.entries.find((x) => x.id === c.entryId);
    assert.equal(e.date, '2025-12-31', 'dated the year end although the books are closed');
    const pl = ok(await get(office.token, '/reports/profit-loss?from=2025-01-01&to=2025-12-31'));
    assert.equal(pl.netCents, net, 'the statement for the year still shows it');
    let bs = await balanced('2025-12-31');
    assert.equal(bs.earningsCents, 0);
    assert.equal(bs.equity.rows.find((r) => r.account.key === 'retained').cents, net);
    assert.equal((await post(A.token, '/yearend', { through: '2025-12-31' })).status, 409);
    assert.equal((await post(A.token, `/yearend/${c.entryId}/reopen`, { reason: 'short' })).status, 400);
    ok(await post(A.token, `/yearend/${c.entryId}/reopen`, { reason: 'Accountant adjustment first' }));
    bs = await balanced('2025-12-31');
    assert.equal(bs.earningsCents, net);
    assert.equal(ok(await get(office.token, '/yearend')).closes[0].reversedBy != null, true);
  });

  test('every step is in the audit log', async () => {
    const audits = (await t.superPool.query("SELECT action FROM audit_events WHERE tenant_id = $1 AND collection = 'ledger'", [A.tenantId])).rows.map((r) => r.action);
    for (const a of ['ledger.payrun', 'ledger.payment.void', 'ledger.bank.import', 'ledger.rec.start', 'ledger.bank.record', 'ledger.rec.finish', 'ledger.rec.reopen', 'ledger.tax.file', 'ledger.tax.pay', 'ledger.tax.undo', 'ledger.yearend', 'ledger.yearend.reopen']) {
      assert.ok(audits.includes(a), a);
    }
  });
});
