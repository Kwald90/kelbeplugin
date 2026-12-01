// Photo checklists (docs/field/photo-proof.md, migrations 0187-0188): foremen and the office set them,
// crews upload photos against them (who took it is the signed-in member, never a header), photos are
// reviewed (flag = the person who took it is told), and an inspection can't be recorded as passed
// while its checklist is short, unless a foreman waived it.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skip, createTestDatabase } from './support/db.js';
import { addMember, call, ownerTenant, startApp } from './support/app.js';
import { readProofHeaders } from '../src/services/files.js';

const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0'), Buffer.from(String(tag)), Buffer.alloc(120, 7)]);
const PDF = Buffer.from('%PDF-1.4\n% x\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');

describe('proof headers are checked', () => {
  test('caption decoded and cleaned, time and place checked, no proof without a requirement', () => {
    assert.equal(readProofHeaders({}), null);
    const now = Date.UTC(2026, 11, 1, 12);
    const p = readProofHeaders({ 'x-proof-req': 'r1', 'x-caption': encodeURIComponent('Kitchen\n box #3'), 'x-taken-at': '2026-12-01T10:00:00Z', 'x-geo': '50.4452123,-104.6189,8.6' }, { now });
    assert.deepEqual(p, { reqId: 'r1', caption: 'Kitchen  box #3', takenAt: '2026-12-01T10:00:00.000Z', geo: { lat: 50.445212, lng: -104.6189, acc: 9 } });
    assert.throws(() => readProofHeaders({ 'x-proof-req': '../x' }), /not valid/);
    assert.throws(() => readProofHeaders({ 'x-proof-req': 'r1', 'x-geo': '91,0' }), /location/);
    assert.throws(() => readProofHeaders({ 'x-proof-req': 'r1', 'x-taken-at': '2031-01-01T00:00:00Z' }, { now }), /time/);
    assert.throws(() => readProofHeaders({ 'x-proof-req': 'r1', 'x-caption': '%E0%A4%A' }), /caption/);
  });
});

let t, app, A, sam, dir;
const ENV_KEYS = ['FILES_DIR', 'FILES_MAX_MB', 'FILES_QUOTA_MB'];
const saved = {};
const mut = (o) => ({ mid: `m-${Math.random().toString(36).slice(2)}`, baseVersion: null, ...o });
const push = (token, mutations) => call(app, { method: 'POST', url: '/api/v1/sync/push', token, body: { mutations } });
const upload = (token, buf, name, headers = {}) => call(app, {
  method: 'POST', url: '/api/v1/files', token, body: buf,
  headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), ...headers },
});
const proofUp = (token, tag, reqId, extra = {}) => upload(token, JPEG(tag), `IMG_${tag}.jpg`, { 'x-job-id': 'j-reno', 'x-proof-req': reqId, 'x-source': 'camera', ...extra });

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'ft-proof-test-'));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  Object.assign(process.env, { FILES_DIR: dir, FILES_MAX_MB: '1', FILES_QUOTA_MB: '5' });
  t = await createTestDatabase('photoproof');
  ({ app } = await startApp(t));
  A = await ownerTenant(t, app, 'Alpha Electric');
  const r = await push(A.token, [
    mut({ collection: 'clients', id: 'c-smith', op: 'upsert', data: { name: 'Jane Smith' } }),
    mut({ collection: 'jobs', id: 'j-reno', op: 'upsert', data: { number: 'J-1001', title: 'Smith basement', clientId: 'c-smith', status: 'in-progress' } }),
    mut({ collection: 'jobs', id: 'j-other', op: 'upsert', data: { number: 'J-1002', title: 'Other job', clientId: 'c-smith', status: 'in-progress' } }),
    mut({ collection: 'employees', id: 'e-sam', op: 'upsert', data: { name: 'Sam Rivera', role: 'electrician', active: true } }),
  ]);
  for (const x of r.body.results) assert.equal(x.status, 'ok', JSON.stringify(x));
  sam = await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'e-sam' });
});
after(async () => {
  await app?.close(); await t?.close();
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('photo checklists end to end', { skip }, () => {
  test('only foremen and the office set checklists', async () => {
    const crew = await push(sam.token, [mut({ collection: 'photoRequirements', id: 'r-sneaky', op: 'upsert', data: { jobId: 'j-reno', title: 'Mine', stage: 'cover-up', need: 1 } })]);
    assert.equal(crew.body.results[0].status, 'rejected');
    const ok = await push(A.token, [
      mut({ collection: 'photoRequirements', id: 'r-boxes', op: 'upsert', data: { jobId: 'j-reno', title: 'Box cover-up photos', stage: 'cover-up', total: 8, need: 2, assignees: ['e-sam'] } }),
      mut({ collection: 'photoRequirements', id: 'r-service', op: 'upsert', data: { jobId: 'j-reno', title: 'Service photos', stage: 'service', need: 3 } }),
    ]);
    for (const x of ok.body.results) assert.equal(x.status, 'ok', JSON.stringify(x));
    const seen = (await call(app, { url: '/api/v1/sync/pull?since=0', token: sam.token })).body;
    assert.ok(JSON.stringify(seen).includes('r-boxes'), 'the crew receives the checklists');
  });

  test('crew upload photos into the job Photos folder; who took it is the signed-in member', async () => {
    const up = await proofUp(sam.token, 'a', 'r-boxes', { 'x-caption': encodeURIComponent('Kitchen · Box #1'), 'x-taken-at': new Date().toISOString(), 'x-geo': '50.4452,-104.6189,7', 'x-taken-by': 'e-owner' });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const f = up.body.file;
    assert.equal(f.category, 'photos');
    assert.equal(f.jobId, 'j-reno');
    assert.equal(f.clientId, 'c-smith');
    assert.equal(f.proof.reqId, 'r-boxes');
    assert.equal(f.proof.caption, 'Kitchen · Box #1');
    assert.equal(f.proof.takenBy, 'e-sam', 'a header cannot claim someone else took it');
    assert.equal(f.proof.review, 'pending');
    assert.deepEqual(f.proof.geo, { lat: 50.4452, lng: -104.6189, acc: 7 });
    assert.equal(f.source, 'camera');
  });

  test('the checklist must be on that job, the upload must be a picture, the headers must be sane', async () => {
    assert.equal((await upload(sam.token, JPEG('b'), 'x.jpg', { 'x-job-id': 'j-other', 'x-proof-req': 'r-boxes' })).status, 404);
    assert.equal((await upload(sam.token, JPEG('b'), 'x.jpg', { 'x-proof-req': 'r-boxes' })).status, 400, 'no job');
    assert.equal((await upload(sam.token, JPEG('b'), 'x.jpg', { 'x-job-id': 'j-reno', 'x-proof-req': 'r-gone' })).status, 404);
    assert.equal((await upload(sam.token, PDF, 'scan.pdf', { 'x-job-id': 'j-reno', 'x-proof-req': 'r-boxes' })).status, 415);
    assert.equal((await proofUp(sam.token, 'b', 'r-boxes', { 'x-geo': 'north' })).status, 400);
  });

  test('the same picture twice on one checklist is one photo; on another checklist it is its own', async () => {
    const again = await proofUp(sam.token, 'a', 'r-boxes');
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    const other = await proofUp(sam.token, 'a', 'r-service');
    assert.equal(other.status, 201);
    assert.equal(other.body.file.proof.reqId, 'r-service');
  });

  test('review: foremen and the office only; a flag needs a note and tells the person who took it', async () => {
    const list = (await call(app, { url: '/api/v1/files', token: A.token })).body.files.filter((f) => f.proof?.reqId === 'r-boxes');
    assert.equal(list.length, 1);
    const id = list[0].id;
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/files/${id}/review`, token: sam.token, body: { status: 'ok' } })).status, 403);
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/files/${id}/review`, token: A.token, body: { status: 'flagged' } })).status, 400);
    const flag = await call(app, { method: 'POST', url: `/api/v1/files/${id}/review`, token: A.token, body: { status: 'flagged', note: 'Staple missing within 300 mm of the box' } });
    assert.equal(flag.status, 200, JSON.stringify(flag.body));
    assert.equal(flag.body.file.proof.review, 'flagged');
    const bell = (await call(app, { url: '/api/v1/notifications', token: sam.token })).body;
    const n = (bell.data || []).find((x) => x.kind === 'photo_flagged');
    assert.ok(n, `Sam is told: ${JSON.stringify(bell).slice(0, 300)}`);
    assert.match(n.body || '', /Staple missing/);
    assert.match(n.link, /tab=photos/);
    const audit = (await t.superPool.query("SELECT summary FROM audit_events WHERE tenant_id = $1 AND action = 'file.review.flagged'", [A.tenantId])).rows;
    assert.equal(audit.length, 1);
    // The crew member fixes the caption; nobody else on the crew could (only them or a manager).
    const cap = await call(app, { method: 'PATCH', url: `/api/v1/files/${id}`, token: sam.token, body: { caption: 'Kitchen · Box #1 (re-stapled)' } });
    assert.equal(cap.status, 200, JSON.stringify(cap.body));
    assert.equal(cap.body.file.proof.caption, 'Kitchen · Box #1 (re-stapled)');
  });

  test('a passed rough-in inspection needs the box photos; flagged ones do not count', async () => {
    const insp = { jobId: 'j-reno', type: 'rough-in', date: '2026-12-02', result: 'scheduled', inspector: 'Province' };
    const booked = await call(app, { method: 'POST', url: '/api/v1/inspections', token: A.token, body: { id: 'insp-1', ...insp } });
    assert.equal(booked.status, 201, 'booking is never blocked');
    let r = await call(app, { method: 'PATCH', url: '/api/v1/inspections/insp-1', token: A.token, body: { result: 'passed' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'photos_missing');
    assert.match(r.body.error.message, /Box cover-up photos \(0 of 2\)/, 'the flagged photo does not count');
    // Over sync too (the phone path).
    const viaSync = await push(A.token, [mut({ collection: 'inspections', id: 'insp-1', op: 'upsert', data: { ...insp, result: 'passed' } })]);
    assert.equal(viaSync.body.results[0].status, 'rejected');
    // Two good photos, then it goes through. The service checklist doesn't gate rough-in.
    assert.equal((await proofUp(sam.token, 'c', 'r-boxes')).status, 201);
    assert.equal((await proofUp(sam.token, 'd', 'r-boxes')).status, 201);
    r = await call(app, { method: 'PATCH', url: '/api/v1/inspections/insp-1', token: A.token, body: { result: 'passed' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test('a foreman can waive a checklist with a reason; then the service inspection passes', async () => {
    const svc = await call(app, { method: 'POST', url: '/api/v1/inspections', token: A.token, body: { id: 'insp-2', jobId: 'j-reno', type: 'service', date: '2026-12-03', result: 'passed' } });
    assert.equal(svc.status, 409, 'service photos: 1 of 3');
    const w = await push(A.token, [mut({ collection: 'photoRequirements', id: 'r-service', op: 'upsert', data: { jobId: 'j-reno', title: 'Service photos', stage: 'service', need: 3, waiver: { by: 'e-owner', byName: 'Owner', at: new Date().toISOString(), reason: 'Inspector saw it open on site' } } })]);
    assert.equal(w.body.results[0].status, 'ok');
    const again = await call(app, { method: 'POST', url: '/api/v1/inspections', token: A.token, body: { id: 'insp-2', jobId: 'j-reno', type: 'service', date: '2026-12-03', result: 'passed' } });
    assert.equal(again.status, 201, JSON.stringify(again.body));
  });
});
