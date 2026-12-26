// How people use the app, against a real Postgres: what is stored, who can add and read it, the off switch,
// HQ's pages (with the audit entry the company sees), old visits from the audit log, and the 90-day clean-up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, apiKey, call, ownerTenant } from './support/app.js';
import { hqUser, startHqApp } from './support/hq.js';
import { HANDLERS } from '../src/services/queue.js';

let t, app, A, B, office, admin, staff;
const send = (token, body) => call(app, { method: 'POST', url: '/api/v1/usage', token, body });
const rows = async (sql, p = []) => (await t.superPool.query(sql, p)).rows;
const batch = (visit, events, extra = {}) => ({ visit, device: 'computer', native: false, can: ['parts', 'jobs', 'bending'], events, ...extra });

before(async () => {
  if (skip) return;
  t = await createTestDatabase('usage');
  ({ app } = await startHqApp(t));
  A = await ownerTenant(t, app, 'Alpha Wiring');
  B = await ownerTenant(t, app, 'Bravo Power');
  office = await addMember(t, app, A.tenantId, { role: 'office' });
  admin = await hqUser(t, app, 'hq_admin');
  staff = await hqUser(t, app, 'hq_staff');
});
after(async () => { await app?.close(); await t?.close(); });

test('a visit is kept once, cleaned, and never moves to another person', { skip }, async () => {
  const visit = randomUUID();
  const events = [{ n: 0, k: 'open', s: 'parts/prices', ago: 60_000 }, { n: 1, k: 'error', s: 'parts/prices', d: 'No invoice 12345 for Pat Smith', ago: 30_000 }, { n: 2, k: 'open', s: 'Pat Smith' }];
  assert.equal((await send(office.token, batch(visit, events))).status, 204);
  assert.equal((await send(office.token, batch(visit, events))).status, 204);
  const kept = await rows('SELECT n, kind, screen, detail, tenant_id FROM usage_events WHERE visit_id = $1 ORDER BY n', [visit]);
  assert.deepEqual(kept.map((r) => [r.n, r.kind, r.screen, r.detail]), [[0, 'open', 'parts/prices', null], [1, 'error', 'parts/prices', 'No invoice … for …']]);
  assert.ok(kept.every((r) => r.tenant_id === A.tenantId));
  const v = (await rows('SELECT user_id, last_at - started_at >= interval \'59 seconds\' AS spans FROM usage_visits WHERE id = $1', [visit]))[0];
  assert.equal(v.user_id, office.userId); assert.ok(v.spans);
  // Somebody else sending the same visit id adds nothing to it.
  assert.equal((await send(B.token, batch(visit, [{ n: 5, k: 'open', s: 'jobs' }]))).status, 204);
  assert.equal((await rows('SELECT count(*)::int AS n FROM usage_events WHERE visit_id = $1', [visit]))[0].n, 2);
});

test('signed out, API keys and bad batches are refused', { skip }, async () => {
  const b = batch(randomUUID(), [{ n: 0, k: 'open', s: 'parts' }]);
  assert.equal((await send(null, b)).status, 401);
  const k = await apiKey(app, A.token, ['jobs:read']);
  assert.equal((await send(k, b)).status, 403);
  assert.equal((await send(office.token, { ...b, visit: 'nope' })).status, 400);
  assert.equal((await send(office.token, { ...b, events: [] })).status, 400);
  assert.equal((await send(office.token, { ...b, typed: 'secret' })).status, 400); // nothing beyond the listed fields gets in
  assert.equal((await call(app, { url: '/api/hq/usage', token: A.token })).status, 403);
  assert.equal((await call(app, { url: '/api/hq/usage' })).status, 401);
});

test('the app role can add but never read', { skip }, async () => {
  for (const table of ['usage_visits', 'usage_events']) {
    await assert.rejects(t.db.query(`SELECT * FROM ${table}`), /permission denied/);
    await assert.rejects(t.db.query(`DELETE FROM ${table}`), /permission denied/);
  }
});

test('HQ sees the people, the steps and where they got stuck, and the company can see that it looked', { skip }, async () => {
  const over = (await call(app, { url: '/api/hq/usage?days=7', token: staff.token })).body;
  const p = over.people.find((x) => x.userId === office.userId);
  assert.equal(p.tenantName, 'Alpha Wiring'); assert.ok(p.visits >= 1); assert.equal(p.off, false);
  assert.ok(over.stuck.some((s) => s.kind === 'error' && s.text === 'No invoice … for …'));
  await t.superPool.query("INSERT INTO audit_events (tenant_id, actor_type, actor_id, actor_label, action, collection, summary) VALUES ($1, 'user', $2, 'Office', 'record.create', 'jobs', 'J-1')", [A.tenantId, office.userId]);
  const one = await call(app, { url: `/api/hq/usage/${A.tenantId}/${office.userId}`, token: staff.token });
  assert.equal(one.status, 200);
  const v = one.body.visits.find((x) => x.tracked);
  assert.ok(v.steps.some((s) => s.type === 'open' && s.text === 'Parts & prices, prices'));
  assert.ok(one.body.visits.flatMap((x) => x.steps).some((s) => s.type === 'save' && s.text === 'Added to jobs: J-1'));
  assert.deepEqual(one.body.reach.never.map((s) => s.id), ['jobs', 'bending']);
  assert.equal((await rows("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'hq.usage_view'", [A.tenantId]))[0].n, 1);
  assert.equal((await call(app, { url: `/api/hq/usage/${B.tenantId}/${office.userId}`, token: admin.token })).status, 404);
  // The list and the person's own page tell the same story.
  for (const p of (await call(app, { url: '/api/hq/usage?days=30', token: staff.token })).body.people) {
    const one = (await call(app, { url: `/api/hq/usage/${p.tenantId}/${p.userId}?days=30`, token: admin.token })).body;
    assert.deepEqual([p.visits, p.saves, p.stuck], [one.visits.length, one.visits.reduce((n, v) => n + v.saves, 0), one.visits.reduce((n, v) => n + v.stuck.length, 0)]);
  }
  assert.equal((await call(app, { url: '/api/hq/usage?days=400', token: admin.token })).status, 400);
});

test('turning it off deletes what was kept and keeps nothing more', { skip }, async () => {
  const pref = (usage) => call(app, { method: 'PATCH', url: '/api/v1/me/prefs', token: office.token, body: { usage } });
  assert.equal((await pref('off')).body.prefs.usage, 'off');
  const count = async () => (await rows('SELECT count(*)::int AS n FROM usage_visits WHERE user_id = $1', [office.userId]))[0].n;
  assert.equal(await count(), 0);
  assert.equal((await send(office.token, batch(randomUUID(), [{ n: 0, k: 'open', s: 'parts' }]))).status, 204);
  assert.equal(await count(), 0);
  assert.equal((await call(app, { url: `/api/hq/usage/${A.tenantId}/${office.userId}`, token: staff.token })).body.off, true);
  await pref('on');
  await send(office.token, batch(randomUUID(), [{ n: 0, k: 'open', s: 'parts' }]));
  assert.equal(await count(), 1);
});

test('gone after 90 days', { skip }, async () => {
  const old = randomUUID();
  await send(A.token, batch(old, [{ n: 0, k: 'open', s: 'parts' }]));
  await t.superPool.query("UPDATE usage_visits SET last_at = now() - interval '91 days' WHERE id = $1", [old]);
  await HANDLERS.purge_expired({ db: t.db });
  assert.equal((await rows('SELECT 1 FROM usage_visits WHERE id = $1', [old])).length, 0);
  assert.equal((await rows('SELECT 1 FROM usage_events WHERE visit_id = $1', [old])).length, 0);
  assert.ok((await rows('SELECT 1 FROM usage_visits')).length);
});
