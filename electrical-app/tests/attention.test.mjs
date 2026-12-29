import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionItems, needsYou, overdueInvoices } from '../js/lib/attention.js';
import { deriveNotifications, mergeNotifications } from '../js/lib/notify.js';

const DAY = '2026-10-20';
const daysUntil = (d) => (d ? Math.round((Date.parse(String(d).slice(0, 10)) - Date.parse(DAY)) / 86400000) : Infinity);
function fakeStore(data = {}, settings = {}) {
  const rows = (c) => data[c] || [];
  return {
    settings: () => ({ company: { province: 'MB', gstHstNo: '1' }, ...settings }),
    list: (c, pred) => rows(c).filter(pred || (() => true)), count: (c, pred) => rows(c).filter(pred || (() => true)).length,
    get: (c, id) => rows(c).find((r) => r.id === id) || null,
  };
}
const owner = { employeeId: 'me', manager: true, seesMoney: true, can: () => true };
const items = (data, me = owner, settings) => attentionItems({ store: fakeStore(data, settings), me, day: DAY, daysUntil, fmtDate: String, money: (c) => `$${c / 100}` });

test('follow-ups that are due are red, open their lead, and say how late they are', () => {
  const rows = items({ leads: [
    { id: 'l1', title: 'Hot tub', contactName: 'Ann', stage: 'quoted', nextActionAt: '2026-10-17' },
    { id: 'l2', title: 'EV charger', stage: 'new', nextActionAt: DAY },
    { id: 'l3', title: 'Later', stage: 'new', nextActionAt: '2026-10-21' }, { id: 'l4', title: 'Won', stage: 'won', nextActionAt: DAY },
  ] });
  assert.deepEqual(rows.map((r) => [r.tone, r.title, r.detail, r.href]), [
    ['danger', 'Follow up: Hot tub', 'Ann · 3 days late', '#/leads?lead=l1'], ['danger', 'Follow up: EV charger', 'Due today', '#/leads?lead=l2'],
  ]);
});

test('the red number counts what to do and unread notifications, not what is only good to know', () => {
  const rows = items({ leads: [{ id: 'l1', title: 'Hot tub', stage: 'new', nextActionAt: DAY }], outbox: [{ id: 'o', status: 'queued' }] });
  const bell = mergeNotifications([
    { id: 'n1', kind: 'payment', title: 'Card payment', createdAt: '2026-10-20T10:00:00Z' },
    { id: 'n2', kind: 'credit_hold', title: 'On credit hold', createdAt: '2026-10-19T10:00:00Z' },
    { id: 'n3', kind: 'payment', title: 'Old payment', createdAt: '2026-10-01T10:00:00Z', readAt: '2026-10-02T10:00:00Z' },
  ], []);
  const { items: list, count, unread } = needsYou(rows, bell);
  assert.deepEqual(list.map((i) => i.title), ['Follow up: Hot tub', 'On credit hold', 'Card payment', '1 follow-up message waiting in the outbox']);
  assert.equal(count, 3);
  assert.deepEqual(unread.map((n) => n.id).sort(), ['n1', 'n2'], 'a read one is gone');
  assert.deepEqual(needsYou([], []), { items: [], count: 0, unread: [] });
});

test('nothing is listed twice: a row stands in for the notification about the same thing', () => {
  const data = {
    employees: [{ id: 'e2', name: 'Sam', licenceExpiry: '2026-10-10' }], certifications: [{ id: 'c1', name: 'First aid', expiry: '2026-10-25' }],
    permits: [{ id: 'p1', number: 'EP-9', status: 'issued', expiryDate: '2026-10-24' }],
    timeEntries: [{ id: 't1', employeeId: 'e2', clockOut: '2026-10-18T22:00:00Z', approved: false }],
    workTasks: [{ id: 'w1', title: 'Hang panel', status: 'blocked', planId: 'p' }],
  };
  const bell = mergeNotifications([{ id: 'n1', kind: 'workplan', title: 'Sam is blocked on Hang panel: no parts', createdAt: '2026-10-20T10:00:00Z' }],
    deriveNotifications(fakeStore(data), owner, new Date(`${DAY}T15:00:00Z`)));
  assert.equal(bell.length, 5);
  const { items: list, unread } = needsYou(items(data), bell);
  assert.deepEqual(unread, []);
  assert.deepEqual(list.map((i) => i.title), ['Hang panel', "Sam's licence expired 10 days ago", '1 time entry to approve', 'First aid expires in 5 days', 'Permit EP-9 expires in 4 days']);
});

test('time stays on the list until it is approved, read or not; my own is not mine to approve', () => {
  const t = (id, employeeId, approved) => ({ id, employeeId, approved, clockOut: '2026-10-19T22:00:00Z' });
  assert.equal(items({ timeEntries: [t('a', 'e2', false), t('b', 'e3', false), t('c', 'me', false), t('d', 'e2', true)] })[0].title, '2 time entries to approve');
  assert.deepEqual(items({ timeEntries: [t('a', 'e2', false)] }, { ...owner, can: (p) => p !== 'time-approve' }), []);
});

test("the crew sees their own expiring tickets, not each other's, and no money", () => {
  const data = {
    employees: [{ id: 'me', name: 'Me' }, { id: 'e2', name: 'Sam', licenceExpiry: '2026-10-01' }],
    certifications: [{ id: 'c1', name: 'Fall arrest', employeeId: 'e2', expiry: '2026-10-22' }, { id: 'c2', name: 'WHMIS', employeeId: 'me', expiry: '2026-10-22' }],
    invoices: [{ id: 'i1', number: 'INV-1', status: 'sent', dueDate: '2020-01-01', lines: [{ qty: 1, unitCents: 10000 }] }],
  };
  const crew = { employeeId: 'me', manager: false, seesMoney: false, can: (p) => ['jobs', 'time', 'today', 'compliance'].includes(p) };
  assert.deepEqual(items(data, crew).map((r) => r.title), ['Me: WHMIS expires in 2 days']);
  assert.deepEqual(deriveNotifications(fakeStore(data), crew, new Date(`${DAY}T15:00:00Z`)).map((n) => n.title), ['WHMIS expires in 2 days']);
});

test('rows of a turned-off module are left out', () => {
  const data = { leads: [{ id: 'l1', title: 'Hot tub', stage: 'new', nextActionAt: DAY }] };
  assert.equal(items(data).length, 1);
  assert.deepEqual(items(data, owner, { modules: { leads: false } }), []);
});

test('overdue invoices: sent, past due and still owing', () => {
  const line = { qty: 1, unitCents: 10000 };
  const store = fakeStore({ invoices: [
    { id: 'late', status: 'sent', dueDate: '2020-01-01', lines: [line] }, { id: 'draft', status: 'draft', dueDate: '2020-01-01', lines: [line] },
    { id: 'paid', status: 'sent', dueDate: '2020-01-01', lines: [] }, { id: 'later', status: 'sent', dueDate: '2099-01-01', lines: [line] },
  ], payments: [] });
  const rows = overdueInvoices(store, DAY);
  assert.deepEqual(rows.map((r) => r.id), ['late']);
  assert.ok(rows[0].balanceCents > 0);
});
