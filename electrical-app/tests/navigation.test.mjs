import test from 'node:test';
import assert from 'node:assert/strict';
import { primaryNavigation, navigationLabel, tabNavigation, tabLabel, activeTab, transitionFor } from '../js/lib/navigation.js';

const modules = ['dashboard', 'today', 'clients', 'jobs', 'files', 'invoices', 'time', 'drawings', 'schedule', 'calcs'].map((id) => ({ id, title: id }));
const ids = (role, available = modules) => primaryNavigation(available, role).map((m) => m.id);
test('office and field roles receive relevant primary destinations', () => {
  for (const role of ['owner', 'admin', 'office']) assert.deepEqual(ids(role), ['dashboard', 'clients', 'jobs', 'invoices']);
  for (const role of ['electrician', 'apprentice']) assert.deepEqual(ids(role), ['today', 'jobs', 'time', 'drawings']);
  assert.deepEqual(ids('foreman'), ['today', 'jobs', 'schedule', 'time']);
});
test('restricted or disabled destinations cannot be reintroduced by preference order', () => {
  const available = modules.filter((m) => !['clients', 'invoices', 'today'].includes(m.id));
  const selected = primaryNavigation(available, 'owner');
  assert.equal(selected.length, 4);
  assert.equal(new Set(selected.map((m) => m.id)).size, 4);
  assert.ok(selected.every((m) => available.includes(m)));
  assert.deepEqual(ids('apprentice', [modules.find((m) => m.id === 'drawings')]), ['drawings']);
  assert.deepEqual(ids('owner', []), []);
});
test('plan-locked modules stay discoverable and unknown roles still respect availability', () => {
  const locked = { id: 'invoices', locked: true };
  assert.ok(primaryNavigation([...modules.filter((m) => m.id !== locked.id), locked], 'owner').includes(locked));
  assert.deepEqual(ids('custom', [{ id: 'time' }]), ['time']);
});
test('labels improve language without changing destination identities', () => {
  assert.equal(navigationLabel({ id: 'dashboard', title: 'Today' }), 'Dashboard');
  assert.equal(navigationLabel({ id: 'today', title: 'Today' }), 'Today');
  assert.equal(tabLabel({ id: 'time', title: 'Time clock' }), 'Time');
  assert.equal(navigationLabel({ id: 'clients', title: 'Clients' }), 'Customers');
  assert.equal(navigationLabel({ id: 'jobs', title: 'Jobs' }), 'Jobs');
});

const tabs = (role, available = modules) => tabNavigation(available, role).map((m) => m.id);
test('every role gets the same tab bar: Today, Jobs, Time, Files', () => {
  for (const role of ['owner', 'admin', 'office', 'foreman', 'electrician', 'apprentice']) assert.deepEqual(tabs(role), ['today', 'jobs', 'time', 'files']);
});
test('a tab the person cannot open is replaced, never left as a hole', () => {
  const noTime = modules.filter((m) => !['time', 'files'].includes(m.id));
  assert.deepEqual(tabs('electrician', noTime), ['today', 'jobs', 'drawings', 'clients']); // dashboard is not a second home
  assert.deepEqual(tabs('owner', noTime), ['today', 'jobs', 'clients', 'invoices']);
  // Without Today the dashboard is home.
  assert.deepEqual(tabs('owner', modules.filter((m) => m.id !== 'today')), ['dashboard', 'jobs', 'time', 'files']);
  assert.deepEqual(tabs('apprentice', []), []);
  const picked = tabNavigation(noTime, 'owner');
  assert.ok(picked.every((m) => noTime.includes(m)));
});
test('routes outside the tabs select More', () => {
  const ids4 = ['today', 'jobs', 'time', 'files'];
  assert.equal(activeTab(ids4, 'jobs'), 'jobs');
  assert.equal(activeTab(ids4, 'calcs'), 'more');
  assert.equal(activeTab(ids4, 'more'), 'more');
});
test('transitions: deeper pushes, shallower pops, tabs fade', () => {
  const t = ['today', 'jobs', 'time', 'files'];
  assert.equal(transitionFor({ id: 'jobs', depth: 0 }, { id: 'jobs', depth: 1 }, t), 'push');
  assert.equal(transitionFor({ id: 'jobs', depth: 2 }, { id: 'jobs', depth: 1 }, t), 'pop');
  assert.equal(transitionFor({ id: 'jobs', depth: 0 }, { id: 'today', depth: 0 }, t), 'fade');
  assert.equal(transitionFor({ id: 'more', depth: 0 }, { id: 'calcs', depth: 0 }, t), 'push');
  assert.equal(transitionFor({ id: 'jobs', depth: 1 }, { id: 'jobs', depth: 1 }, t), null);
  assert.equal(transitionFor(null, { id: 'jobs', depth: 0 }, t), null);
});
