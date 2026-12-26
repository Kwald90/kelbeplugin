// Connected apps: the words and decisions behind the consent page and the Connected apps screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AREAS, CONNECT_GUIDES, accessChoices, agoText, connectionLine, reachOf, returnAddress, roleLabel, splitConnections, trustOf } from '../js/lib/connectors.js';
import { COLLECTIONS } from '../../server/src/collections.js';
import { ALWAYS_ON } from '../js/lib/modules.js';

test('every collection an app can reach is in exactly one area', () => {
  const grouped = AREAS.flatMap((a) => a.of);
  assert.equal(new Set(grouped).size, grouped.length);
  const never = ['auditLog', 'locationPoints', 'locationConsents'];
  assert.deepEqual(COLLECTIONS.filter((c) => !grouped.includes(c) && !never.includes(c)), []);
  assert.deepEqual(grouped.filter((c) => !COLLECTIONS.includes(c)), []);
});

test('reach: areas the role opens; "can change" only with write access', () => {
  const company = { reads: ['jobs', 'payments', 'invoices'], writes: ['jobs'] };
  assert.deepEqual(reachOf(company, 'read'), [{ label: 'Jobs, schedule and tasks', write: false }, { label: 'Estimates, invoices and tickets', write: false }, { label: 'Payments', write: false }]);
  assert.deepEqual(reachOf(company, 'write').map((a) => a.write), [true, false, false]);
  assert.deepEqual(reachOf({ reads: ['somethingNew'], writes: [] }, 'write'), [{ label: 'Other records', write: false }]);
  assert.deepEqual(reachOf(), []);
});

test('write is offered only when the app asked and the role can change something', () => {
  const both = ['fishtape.read', 'fishtape.write'];
  assert.deepEqual(accessChoices(both, { writes: ['jobs'] }).map((c) => c.id), ['read', 'write']);
  assert.deepEqual(accessChoices(both, { writes: [] }).map((c) => c.id), ['read']);
  assert.deepEqual(accessChoices(['fishtape.read'], { writes: ['jobs'] }).map((c) => c.id), ['read']);
});

test('an unknown app is titled by its address, not by what it calls itself', () => {
  assert.deepEqual(trustOf({ known: true, local: false, name: 'Claude', claimedName: 'Claude', redirectHost: 'claude.ai' }), { title: 'Claude', host: 'claude.ai', warning: null });
  const fake = trustOf({ known: false, local: false, name: 'Claude', claimedName: 'Claude', redirectHost: 'other.example' });
  assert.equal(fake.title, 'other.example');
  assert.match(fake.warning, /calls itself “Claude”.*doesn't know it/);
  assert.match(trustOf({ known: true, local: true, name: 'Claude Code' }).warning, /just started this/);
  assert.match(trustOf({ known: false, local: true, claimedName: 'X' }).warning, /can't check/);
});

test('last used and the list', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const at = (min) => new Date(now - min * 60000).toISOString();
  assert.equal(agoText(at(0), now), 'just now');
  assert.equal(agoText(at(30), now), '30 minutes ago');
  assert.equal(agoText(at(60), now), 'an hour ago');
  assert.equal(agoText(at(60 * 24), now), 'yesterday');
  assert.equal(agoText(at(60 * 24 * 90), now), '3 months ago');
  assert.equal(agoText(null, now), 'never');
  assert.equal(connectionLine({ access: 'write', lastUsedAt: at(120) }, now), 'Read and write · Used 2 hours ago');
  assert.equal(connectionLine({ access: 'read', connectedAt: at(5) }, now), 'Read only · Connected 5 minutes ago, not used yet');
  const r = splitConnections([{ id: 1, mine: true }, { id: 2, person: 'Zoe' }, { id: 3, person: 'Abe' }, { id: 4, person: 'Zoe' }]);
  assert.deepEqual(r.mine.map((c) => c.id), [1]);
  assert.deepEqual(r.others.map((o) => [o.person, o.items.length]), [['Abe', 1], ['Zoe', 2]]);
  assert.equal(roleLabel('electrician'), 'Electrician');
});

test('after Google or Microsoft the page returns only to our own authorize address, and only soon', () => {
  const origin = 'https://app.example';
  const now = 1_000_000_000;
  const save = (url, at = now - 1000) => JSON.stringify({ url, at });
  const ok = `${origin}/api/oauth/authorize?client_id=x`;
  assert.equal(returnAddress(save(ok), origin, now), ok);
  for (const url of ['https://evil.example/api/oauth/authorize', `${origin}/api/oauth/other`, `${origin}/`, 'javascript:alert(1)', '//evil.example/api/oauth/authorize']) assert.equal(returnAddress(save(url), origin, now), null, url);
  assert.equal(returnAddress(save(ok, now - 16 * 60000), origin, now), null);
  assert.equal(returnAddress(null, origin, now), null);
  assert.equal(returnAddress('{', origin, now), null);
});

test('the screen is on for everyone and the guides cover both apps', () => {
  assert.ok(ALWAYS_ON.includes('mcp'));
  for (const id of ['claude', 'chatgpt']) { assert.ok(CONNECT_GUIDES[id].steps.length >= 3); assert.match(CONNECT_GUIDES[id].link.href, /^https:\/\//); }
  const src = readFileSync(new URL('../js/connect.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML/.test(src), 'the consent page writes text, never markup');
});
