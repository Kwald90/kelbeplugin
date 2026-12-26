// J-, E-, INV-, PO- and T- numbers (store.js nextNumber): never one that a record already has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { store } from '../js/store.js';

test('the next number skips the ones that are taken', async () => {
  await store.open({ kind: 'demo' });
  const first = store.nextNumber('job'), n = Number(first.slice(2));
  assert.match(first, /^J-\d+$/);
  // Two brought in from somewhere else with their own numbers.
  store.add('jobs', { number: `J-${n + 1}`, title: 'Brought in' });
  store.add('jobs', { number: `J-${n + 2}`, title: 'Brought in too' });
  assert.equal(store.nextNumber('job'), `J-${n + 3}`);
  assert.equal(store.nextNumber('job'), `J-${n + 4}`);
  const po = store.nextNumber('po');
  assert.notEqual(store.nextNumber('po'), po);
});
