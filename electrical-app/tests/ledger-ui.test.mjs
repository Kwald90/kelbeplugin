// The Accounting screen's pure helpers (js/modules/ledger.js): reading QuickBooks exports, the report
// models behind the tables, CSV and print, dates, and journal labels. The ledger itself is tested in
// ledger.test.mjs (js/lib/ledger.js) and on the server.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../js/modules/ledger.js';
import { ALWAYS_ON, moduleOn, nextModules, SWITCHES } from '../js/lib/modules.js';
import { FEATURE_PLAN } from '../js/plans.js';

describe('module registration', () => {
  test('Accounting is registered in the money group with the invoices permission', () => {
    const m = L.default;
    const index = readFileSync(new URL('../js/modules/index.js', import.meta.url), 'utf8');
    assert.match(index, /import ledger from '\.\/ledger\.js'/);
    assert.match(index, /books, ledger,/, 'listed in MODULES after Books');
    assert.equal(m.id, 'ledger');
    assert.deepEqual([m.title, m.icon, m.group, m.perm], ['Accounting', 'book', 'money', 'invoices']);
  });
  test('on whenever Books is, and on the same plan', () => {
    assert.ok(ALWAYS_ON.includes('books') && ALWAYS_ON.includes('ledger'));
    const allOff = { modules: nextModules(null, Object.fromEntries(SWITCHES.map((s) => [s.id, false]))) };
    assert.equal(moduleOn(allOff, 'ledger'), true);
    assert.equal(FEATURE_PLAN.ledger, FEATURE_PLAN.books);
  });
  test('the demo is offline: no company, no ledger', () => {
    assert.equal(L.online({ auth: { synced: false }, store: { synced: false } }), false);
    assert.equal(L.online({ auth: { synced: true }, store: { synced: false } }), false);
    assert.equal(L.online({ auth: { synced: true }, store: { synced: true } }), true);
  });
});

describe('dates', () => {
  test('addDays crosses months and years', () => {
    assert.equal(L.addDays('2026-12-01', -1), '2026-11-30');
    assert.equal(L.addDays('2026-01-01', -1), '2025-12-31');
    assert.equal(L.addDays('2028-02-28', 1), '2028-02-29');
  });
  test('fiscal year start: calendar by default, else the last MM-DD on or before the day', () => {
    assert.equal(L.fiscalYearStart('2026-12-01'), '2026-01-01');
    assert.equal(L.fiscalYearStart('2026-12-01', '04-01'), '2026-04-01');
    assert.equal(L.fiscalYearStart('2026-03-31', '04-01'), '2025-04-01');
    assert.equal(L.fiscalYearStart('2026-04-01', '04-01'), '2026-04-01');
    assert.equal(L.fiscalYearStart('2026-06-01', 'bogus'), '2026-01-01');
    assert.equal(L.firstOfMonth('2026-12-17'), '2026-12-01');
  });
});

describe('QuickBooks Account List', () => {
  // Reports → Account List → Export to Excel: title rows, then the header.
  const rows = [
    ['TG Electrical'], ['Account List'], [],
    ['Account', 'Type', 'Detail type', 'Description', 'Balance'],
    ['1000 Chequing', 'Bank', 'Chequing', 'RBC', '1,200.00'],
    ['Accounts Receivable (A/R)', 'Accounts receivable (A/R)', 'Accounts Receivable (A/R)', '', '5,000.00'],
    ['Vehicle expenses:Fuel', 'Expenses', 'Auto', '', ''],
    ['Weird one', 'Mystery', 'Unknown', '', ''],
    [],
    ['Accrual basis Monday, December 1, 2026'],
  ];
  test('finds the header under the titles, splits a leading number, keeps QuickBooks type words', () => {
    const r = L.accountListFromRows(rows);
    assert.equal(r.rows.length, 4);
    assert.deepEqual(r.rows[0], { name: 'Chequing', number: '1000', type: 'Bank', description: 'RBC' });
    assert.equal(r.rows[2].name, 'Vehicle expenses:Fuel');
    assert.deepEqual(r.unknownTypes, ['Mystery']);
  });
  test('a number column wins over the name', () => {
    const r = L.accountListFromRows([['Account #', 'Name', 'Type'], ['4000', 'Sales', 'Income']]);
    assert.deepEqual(r.rows[0], { name: 'Sales', number: '4000', type: 'Income', description: '' });
  });
  test('a file without Account and Type columns says what to export', () => {
    assert.throws(() => L.accountListFromRows([['Customer', 'Email'], ['A', 'b']]), /Account List/);
  });
});

describe('trial balance export', () => {
  test('QuickBooks: blank account header, totals and footer left out, amounts kept as text', () => {
    const rows = L.trialBalanceFromRows([
      ['TG Electrical'], ['Trial Balance'], ['As of November 30, 2026'], [],
      ['', 'Debit', 'Credit'],
      ['1000 Chequing', '12,345.67', ''],
      ['Accounts Payable (A/P)', '', '2,000.00'],
      ['Zero', '0.00', ''],
      ['TOTAL', '12,345.67', '2,000.00'],
      [], ['Accrual basis Monday, December 1, 2026'],
    ]);
    assert.deepEqual(rows, [{ account: '1000 Chequing', debit: '12,345.67', credit: '' }, { account: 'Accounts Payable (A/P)', debit: '', credit: '2,000.00' }]);
  });
  test('Sage: number and description columns are joined', () => {
    const rows = L.trialBalanceFromRows([['Account Number', 'Account Description', 'Debits', 'Credits'], ['1060', 'Chequing', '500.00', '']]);
    assert.deepEqual(rows, [{ account: '1060 Chequing', debit: '500.00', credit: '' }]);
  });
  test('no Debit/Credit header is an error', () => {
    assert.throws(() => L.trialBalanceFromRows([['Name', 'Amount']]), /Trial Balance/);
  });
});

describe('report models', () => {
  const cash = { id: 'a1', number: '1000', name: 'Bank', type: 'asset' };
  const ap = { id: 'a2', number: '2000', name: 'Accounts payable', type: 'liability' };
  test('trial balance: rows open accounts, blank zero sides, a total and the balanced flag', () => {
    const m = L.reportModel('tb', { rows: [{ account: cash, debitCents: 1000, creditCents: 0 }, { account: ap, debitCents: 0, creditCents: 1000 }], debitCents: 1000, creditCents: 1000, balanced: true }, { asOf: '2026-11-30' });
    assert.equal(m.balanced, true);
    assert.equal(m.rows[0].accountId, 'a1');
    assert.equal(m.rows.at(-1).kind, 'grand');
    const csv = L.reportCsv(m).trim().split('\r\n');
    assert.deepEqual(csv, ['Trial balance,As of 2026-11-30', 'Account,Debit,Credit', '1000 Bank,10.00,', '2000 Accounts payable,,10.00', 'Total,10.00,10.00']);
  });
  test('profit and loss: sections, gross profit with its percent, net income', () => {
    const sec = (cents) => ({ rows: cents ? [{ account: { id: 'x', name: 'X' }, cents }] : [], totalCents: cents });
    const m = L.reportModel('pl', { income: sec(10000), cogs: sec(4000), grossCents: 6000, grossPct: 60, expense: sec(1000), netCents: 5000 }, { from: '2026-01-01', to: '2026-11-30' });
    const labels = m.rows.map((r) => r.cells[0]);
    assert.ok(labels.includes('Gross profit (60%)'));
    assert.equal(m.rows.at(-1).cells[0], 'Net income');
    assert.equal(m.rows.at(-1).cells[1].cents, 5000);
    assert.equal(m.balanced, null);
  });
  test('balance sheet: unclosed profit sits in equity; liabilities and equity total', () => {
    const sec = (cents) => ({ rows: [], totalCents: cents });
    const m = L.reportModel('bs', { assets: sec(9000), liabilities: sec(2000), equity: sec(5000), earningsCents: 2000, equityTotalCents: 7000, balanced: true }, { asOf: '2026-11-30' });
    assert.ok(m.rows.some((r) => /not yet closed/.test(r.cells[0]) && r.cells[1].cents === 2000));
    assert.equal(m.rows.at(-1).cells[1].cents, 9000);
  });
  test('account detail: opening, lines with a running balance, closing', () => {
    const m = L.reportModel('account', { account: cash, openingCents: 500, rows: [{ date: '2026-11-02', memo: '', source: 'invoice:i1', debitCents: 100, creditCents: 0, balanceCents: 600 }], closingCents: 600 }, { from: '2026-11-01', to: '2026-11-30' });
    assert.equal(m.title, '1000 Bank');
    assert.equal(m.rows[1].cells[1], 'Invoice');
    assert.equal(m.rows.at(-1).cells[4].cents, 600);
  });
});

describe('journal', () => {
  test('source kinds and labels; anything that reverses is a Reversal', () => {
    assert.equal(L.sourceKind({ source: 'invoice:abc' }), 'invoice');
    assert.equal(L.sourceKind({ source: 'billpay:abc' }), 'billpay');
    assert.equal(L.SOURCE_LABEL[L.sourceKind({ source: 'billpay:abc' })], 'Bill paid');
    assert.equal(L.sourceKind({ source: 'invoice:abc', reverses: 'e1' }), 'reversal');
    assert.equal(L.sourceKind({ source: 'something' }), 'other');
    assert.equal(L.sourceHref('invoice:abc'), '#/invoices/abc');
    assert.equal(L.sourceHref('bill:b1'), '#/purchasing/bills/b1');
    assert.equal(L.sourceHref('manual'), null);
  });
  test('source names use the synced record number when there is one', () => {
    const store = { get: (c, id) => (c === 'invoices' && id === 'i1' ? { number: '1042' } : null) };
    assert.equal(L.sourceName(store, 'invoice:i1'), 'Invoice 1042');
    assert.equal(L.sourceName(store, 'bill:abcdefghijk'), 'Bill abcdefgh');
    assert.equal(L.sourceName(null, 'manual'), 'Manual');
  });
  test('only manual and opening entries reverse here, once', () => {
    assert.equal(L.canReverse({ source: 'manual' }), true);
    assert.equal(L.canReverse({ source: 'opening' }), true);
    assert.equal(L.canReverse({ source: 'manual', reversedBy: 'e2' }), false);
    assert.equal(L.canReverse({ source: 'invoice:i1' }), false);
    assert.equal(L.canReverse({ source: 'reversal:e1', reverses: 'e1' }), false);
  });
  test('totals', () => {
    assert.equal(L.entryTotalCents({ lines: [{ debitCents: 300, creditCents: 0 }, { debitCents: 0, creditCents: 300 }] }), 300);
    assert.deepEqual(L.draftTotals([{ debitCents: 500 }, { creditCents: 300 }]), { debitCents: 500, creditCents: 300, differenceCents: 200 });
  });
  test('sync result text and errors (two-step comes first)', () => {
    assert.equal(L.syncText({ posted: 3, reversed: 1, unchanged: 20, problems: [] }), '3 posted, 1 reversed, 20 unchanged');
    assert.equal(L.syncText({ posted: 0, reversed: 0, unchanged: 0, problems: [{}, {}] }), '0 posted, 0 reversed, 0 unchanged, 2 problems');
    assert.equal(L.errorText({ status: 403, code: 'mfa_required', message: 'x' }), L.MFA_TEXT);
    assert.equal(L.MFA_TEXT, 'Turn on and verify two-step sign-in first (Account)');
    assert.match(L.errorText({ code: 'offline' }, 'Posting'), /Posting needs a connection/);
  });
  test('report links keep the period', () => {
    assert.equal(L.reportHref({ r: 'tb', asOf: '2026-11-30' }), '#/ledger/reports?r=tb&asOf=2026-11-30');
    assert.equal(L.reportHref({ r: 'account', account: 'a1', from: '2026-01-01', to: '2026-11-30' }), '#/ledger/reports?r=account&from=2026-01-01&to=2026-11-30&account=a1');
  });
});
