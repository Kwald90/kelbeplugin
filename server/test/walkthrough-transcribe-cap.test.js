// AI transcription spends money on the platform's Gemini key, so it needs a cap as well as a signed-in
// member (master rule C.3): WALKTHROUGH_TRANSCRIBE_PER_DAY per company per 24 hours, then 429.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skip, createTestDatabase } from './support/db.js';
import { call, ownerTenant, startApp } from './support/app.js';

let t, app, A, B, dir;
const KEYS = ['GEMINI_API_KEY', 'WALKTHROUGH_TRANSCRIBE_PER_DAY', 'MEDIA_DIR'];
const saved = {};
const hex = () => [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');

before(async () => {
  if (skip) return;
  for (const k of KEYS) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'ft-wt-cap-'));
  Object.assign(process.env, { GEMINI_API_KEY: 'test-key-not-real', WALKTHROUGH_TRANSCRIBE_PER_DAY: '2', MEDIA_DIR: dir });
  t = await createTestDatabase('wtcap');
  ({ app } = await startApp(t));
  A = await ownerTenant(t, app, 'Alpha Electric');
  B = await ownerTenant(t, app, 'Bravo Electric');
});
after(async () => {
  await app?.close(); await t?.close();
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const video = async (tenantId, n) => (await t.superPool.query(
  "INSERT INTO walkthrough_media (tenant_id, walkthrough_id, owner_kind, status, output_file) VALUES ($1, $2, 'walkthrough', 'ready', $3) RETURNING id",
  [tenantId, `wt-${n}`, `${hex()}.mp4`])).rows[0].id;
const transcribe = (token, id) => call(app, { method: 'POST', url: `/api/v1/walkthrough-media/${id}/transcribe`, token, body: {} });

describe('AI transcription cap', { skip }, () => {
  test('the third transcription in 24 hours is refused; another company has its own allowance', async () => {
    const ids = [await video(A.tenantId, 1), await video(A.tenantId, 2), await video(A.tenantId, 3)];
    const r1 = await transcribe(A.token, ids[0]);
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal((await transcribe(A.token, ids[1])).status, 200);
    const r3 = await transcribe(A.token, ids[2]);
    assert.equal(r3.status, 429);
    assert.equal(r3.body.error.code, 'transcribe_limit');
    assert.equal((await transcribe(A.token, ids[0])).status, 200, 'asking again for one already queued costs nothing');
    assert.equal((await transcribe(B.token, await video(B.tenantId, 4))).status, 200);
  });

  test('not signed in: refused before anything is counted', async () => {
    const id = await video(A.tenantId, 5);
    assert.equal((await call(app, { method: 'POST', url: `/api/v1/walkthrough-media/${id}/transcribe`, body: {} })).status, 401);
  });
});
