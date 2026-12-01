// The general ledger (migration 0189, services/ledger.js, routes/v1/ledger.js): turning it on, automatic
// postings that follow their records (edits and voids reverse), manual and opening entries, reports that
// balance, who may do what, and the database refusing unbalanced or edited entries.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, call, ownerTenant, startApp } from './support/app.js';
import { yearStartFor } from '../src/routes/v1/ledger.js';

let t, app, A, B, office, sparky;
const mut = (o) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, ...o });
const push = async (token, mutations) => {
  const r = await call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations } });
  for (const x of r.body.results || []) assert.equal(x.status, 'ok', JSON.stringify(x));
  return r;
};
const get = (token, url) => call(app, { url: `/api/v1/ledger${url}`, token });
const post = (token, url, body = {}) => call(app, { method: 'POST', url: `/api/v1/ledger${url}`, token, body });
const GST = [{ id: 'GST', label: 'GST', pct: 5 }];
const invoice = (o = {}) => ({ number: 'INV-1001', clientId: 'c1', jobId: 'j1', status: 'sent', issueDate: '2026-11-03', dueDate: '2026-12-03', taxes: GST, lines: [{ kind: 'labour', qty: 10, unitCents: 9000, description: 'Labour' }, { kind: 'material', qty: 1, unitCents: 50000, description: 'Panel' }], ...o });
const entriesFor = async (token, source) => (await get(token, '/entries?limit=2000')).body.entries.filter((e) => e.source === source);
const acct = async (token, key) => (await get(token, '/accounts')).body.accounts.find((a) => a.key === key);

before(async () => {
  if (skip) return;
  t = await createTestDatabase('ledger');
  ({ app } = await startApp(t));
  A = await ownerTenant(t, app, 'Alpha Electric');
  B = await ownerTenant(t, app, 'Bravo Electric');
  office = await addMember(t, app, A.tenantId, { role: 'office' });
  sparky = await addMember(t, app, A.tenantId, { role: 'electrician' });
  await push(A.token, [
    mut({ collection: 'clients', id: 'c1', op: 'upsert', data: { name: 'Jane Smith' } }),
    mut({ collection: 'jobs', id: 'j1', op: 'upsert', data: { number: 'J-1', title: 'Basement', clientId: 'c1', status: 'in-progress' } }),
    mut({ collection: 'vendors', id: 'v1', op: 'upsert', data: { name: 'EECOL' } }),
    // Before the ledger is on and before its start date: posts nothing even later.
    mut({ collection: 'invoices', id: 'inv-old', op: 'upsert', data: invoice({ number: 'INV-900', issueDate: '2026-10-15' }) }),
  ]);
});
after(async () => { await app?.close(); await t?.close(); });

describe('pure helpers', () => {
  test('fiscal year start', () => {
    assert.equal(yearStartFor('2026-11-30'), '2026-01-01');
    assert.equal(yearStartFor('2026-03-31', '04-01'), '2025-04-01');
    assert.equal(yearStartFor('2026-04-01', '04-01'), '2026-04-01');
  });
});

describe('the general ledger', { skip }, () => {
  test('who may see and change the books', async () => {
    assert.equal((await get(sparky.token, '/status')).status, 403, 'crew never see the books');
    const s = await get(office.token, '/status');
    assert.equal(s.status, 200);
    assert.equal(s.body.enabled, false);
    assert.equal((await post(office.token, '/setup', { startDate: '2026-11-01' })).status, 403, 'the office reads; owners and admins change');
    assert.equal((await call(app, { url: '/api/v1/ledger/status' })).status, 401);
  });

  test('turning it on adds the chart and posts records from the start date', async () => {
    await push(A.token, [mut({ collection: 'invoices', id: 'inv-1', op: 'upsert', data: invoice() })]);
    const r = await post(A.token, '/setup', { startDate: '2026-11-01' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.enabled, true);
    assert.ok(r.body.accountCount >= 40);
    assert.equal(r.body.sync.posted, 1, 'INV-1001 posted; INV-900 is before the start date');
    const e = await entriesFor(A.token, 'invoice:inv-1');
    assert.equal(e.length, 1);
    const debit = e[0].lines.reduce((s, l) => s + l.debitCents, 0), credit = e[0].lines.reduce((s, l) => s + l.creditCents, 0);
    assert.equal(debit, credit);
    assert.equal(debit, Math.round((90000 + 50000) * 1.05));
    assert.equal((await entriesFor(A.token, 'invoice:inv-old')).length, 0);
  });

  test('new records post as they are saved; payments and bills too', async () => {
    await push(A.token, [
      mut({ collection: 'payments', id: 'pay-1', op: 'upsert', data: { invoiceId: 'inv-1', clientId: 'c1', amountCents: 50000, method: 'transfer', date: '2026-11-10' } }),
      mut({ collection: 'bills', id: 'bill-1', op: 'upsert', data: { kind: 'bill', status: 'open', number: 'EECOL-55', vendorId: 'v1', date: '2026-11-05', lines: [{ description: 'Wire', qty: 2, unitCents: 10000, costType: 'material', jobId: 'j1' }], taxes: [{ id: 'GST', cents: 1000 }] } }),
    ]);
    assert.equal((await entriesFor(A.token, 'payment:pay-1')).length, 1);
    assert.equal((await entriesFor(A.token, 'bill:bill-1')).length, 1);
    assert.equal((await acct(A.token, 'ar')).balanceCents, 147000 - 50000);
    assert.equal((await acct(A.token, 'ap')).balanceCents, 21000);
    assert.equal((await acct(A.token, 'tax.itc')).balanceCents, 1000);
  });

  test('an edit posts a reversal and the new amount; paying a bill; a void reverses; a delete reverses', async () => {
    await push(A.token, [mut({ collection: 'invoices', id: 'inv-1', op: 'upsert', data: invoice({ lines: [{ kind: 'labour', qty: 12, unitCents: 9000 }, { kind: 'material', qty: 1, unitCents: 50000 }] }) })]);
    let e = await entriesFor(A.token, 'invoice:inv-1');
    assert.equal(e.length, 3, 'original, reversal, new');
    assert.ok(e.some((x) => x.reverses));
    // Marking it paid changes nothing in the ledger.
    await push(A.token, [mut({ collection: 'invoices', id: 'inv-1', op: 'upsert', data: invoice({ status: 'paid', lines: [{ kind: 'labour', qty: 12, unitCents: 9000 }, { kind: 'material', qty: 1, unitCents: 50000 }] }) })]);
    assert.equal((await entriesFor(A.token, 'invoice:inv-1')).length, 3);
    await push(A.token, [mut({ collection: 'bills', id: 'bill-1', op: 'upsert', data: { kind: 'bill', status: 'paid', paidOn: '2026-11-20', number: 'EECOL-55', vendorId: 'v1', date: '2026-11-05', lines: [{ description: 'Wire', qty: 2, unitCents: 10000, costType: 'material', jobId: 'j1' }], taxes: [{ id: 'GST', cents: 1000 }] } })]);
    assert.equal((await entriesFor(A.token, 'billpay:bill-1')).length, 1);
    assert.equal((await acct(A.token, 'ap')).balanceCents, 0);
    await push(A.token, [mut({ collection: 'invoices', id: 'inv-2', op: 'upsert', data: invoice({ number: 'INV-1002' }) })]);
    await push(A.token, [mut({ collection: 'invoices', id: 'inv-2', op: 'upsert', data: invoice({ number: 'INV-1002', status: 'void' }) })]);
    e = await entriesFor(A.token, 'invoice:inv-2');
    assert.equal(e.length, 2);
    const net = e.flatMap((x) => x.lines).reduce((s, l) => s + l.debitCents - l.creditCents, 0);
    assert.equal(net, 0);
    const del = await call(app, { method: 'DELETE', url: '/api/v1/payments/pay-1', token: A.token });
    assert.ok([200, 204].includes(del.status), JSON.stringify(del.body));
    assert.equal((await entriesFor(A.token, 'payment:pay-1')).length, 2, 'deleting the payment reversed it');
  });

  test('the reports balance and tie out', async () => {
    const tb = (await get(office.token, '/reports/trial-balance?asOf=2026-12-31')).body;
    assert.equal(tb.balanced, true);
    assert.equal(tb.debitCents, tb.creditCents);
    const pl = (await get(office.token, '/reports/profit-loss?from=2026-11-01&to=2026-12-31')).body;
    assert.equal(pl.income.totalCents, 12 * 9000 + 50000);
    assert.equal(pl.cogs.totalCents, 20000);
    assert.equal(pl.netCents, 12 * 9000 + 50000 - 20000);
    const bs = (await get(office.token, '/reports/balance-sheet?asOf=2026-12-31')).body;
    assert.equal(bs.balanced, true, JSON.stringify({ a: bs.assets.totalCents, l: bs.liabilities.totalCents, e: bs.equityTotalCents }));
    const ar = await acct(A.token, 'ar');
    const detail = (await get(office.token, `/reports/account/${ar.id}?from=2026-11-01`)).body;
    assert.equal(detail.closingCents, ar.balanceCents);
    const k = (await get(office.token, '/reports/kpis?asOf=2026-12-31')).body;
    assert.equal(k.arCents, ar.balanceCents);
  });

  test('manual entries: balanced only, owner/admin with two-step; reversing them; automatic ones follow their records', async () => {
    const bank = await acct(A.token, 'bank'), equity = await acct(A.token, 'equity');
    const bad = await post(A.token, '/entries', { date: '2026-11-15', memo: 'Owner loan', lines: [{ accountId: bank.id, debitCents: 100000 }, { accountId: equity.id, creditCents: 90000 }] });
    assert.equal(bad.status, 400);
    assert.equal((await post(office.token, '/entries', { date: '2026-11-15', memo: 'x', lines: [{ accountId: bank.id, debitCents: 1 }, { accountId: equity.id, creditCents: 1 }] })).status, 403);
    const ok = await post(A.token, '/entries', { date: '2026-11-15', memo: 'Owner put money in', lines: [{ accountId: bank.id, debitCents: 100000 }, { accountId: equity.id, creditCents: 100000 }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.entry.source, 'manual');
    const rev = await post(A.token, `/entries/${ok.body.entry.id}/reverse`, { memo: 'Entered twice' });
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    assert.equal((await post(A.token, `/entries/${ok.body.entry.id}/reverse`, {})).status, 409);
    const auto = (await entriesFor(A.token, 'bill:bill-1'))[0];
    assert.equal((await post(A.token, `/entries/${auto.id}/reverse`, {})).status, 400);
    const audits = (await t.superPool.query("SELECT action FROM audit_events WHERE tenant_id = $1 AND collection = 'ledger'", [A.tenantId])).rows.map((r) => r.action);
    for (const a of ['ledger.setup', 'ledger.entry.manual', 'ledger.entry.reverse']) assert.ok(audits.includes(a), a);
  });

  test('opening balances from a QuickBooks trial balance; account list import', async () => {
    const imp = await post(A.token, '/accounts/import', { rows: [
      { name: 'Truck loan', number: '2600', type: 'Long Term Liabilities' },
      { name: 'Bank: chequing', number: '1000', type: 'Bank' },
      { name: 'Parent:Shop supplies', type: 'Expenses' },
      { name: 'Weird', type: 'Nonsense' },
    ] });
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    assert.equal(imp.body.created, 2);
    assert.equal(imp.body.skipped.length, 2);
    const o = await post(A.token, '/opening', { date: '2026-10-31', rows: [
      { account: '1000 Bank: chequing', debit: '25,000.00', credit: '' },
      { account: 'Truck loan', debit: '', credit: '18,000.00' },
      { account: 'Unknown thing', debit: '5.00', credit: '' },
    ] });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    assert.deepEqual(o.body.missing.map((m) => m.name), ['Unknown thing']);
    assert.equal(o.body.outOfBalanceCents, 700000);
    const lines = o.body.entry.lines;
    assert.equal(lines.reduce((s, l) => s + l.debitCents, 0), lines.reduce((s, l) => s + l.creditCents, 0), 'the difference went to opening balance equity');
    assert.equal((await get(office.token, '/reports/trial-balance')).body.balanced, true);
  });

  test('the database: entries balance, nothing posted changes, companies never see each other', async () => {
    await assert.rejects(t.superPool.query("UPDATE gl_lines SET cents = cents + 1 WHERE tenant_id = $1", [A.tenantId]), /append-only/);
    await assert.rejects(t.superPool.query("DELETE FROM gl_entries WHERE tenant_id = $1", [A.tenantId]), /append-only/);
    const c = await t.superPool.connect();
    try {
      await c.query('BEGIN');
      const acc = (await c.query("SELECT id FROM gl_accounts WHERE tenant_id = $1 AND key = 'bank'", [A.tenantId])).rows[0].id;
      const e = (await c.query("INSERT INTO gl_entries (tenant_id, date, source) VALUES ($1, '2026-11-30', 'manual') RETURNING id", [A.tenantId])).rows[0].id;
      await c.query('INSERT INTO gl_lines (tenant_id, entry_id, account_id, cents) VALUES ($1, $2, $3, 100)', [A.tenantId, e, acc]);
      await assert.rejects(c.query('COMMIT'), /does not balance/);
    } finally { await c.query('ROLLBACK').catch(() => {}); c.release(); }
    const other = (await get(B.token, '/status')).body;
    assert.equal(other.enabled, false);
    assert.equal(other.entryCount, 0);
    assert.equal(other.accountCount, 0);
  });
});
