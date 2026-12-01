// Photo checklists (docs/field/photo-proof.md): progress, the inspection gate, validation, headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../js/lib/photo-proof.js';
import { proofHeaders, queuedAsFiles } from '../js/lib/files-api.js';

const req = (o = {}) => ({ id: 'r1', jobId: 'j1', title: 'Box cover-up photos', stage: 'cover-up', total: 40, need: 10, ...o });
const photo = (review, o = {}) => ({ id: `f-${Math.random()}`, proof: { reqId: 'r1', review }, ...o });

test('"25% of 40 boxes" asks for 10; at least one photo always', () => {
  assert.equal(P.suggestNeed(40), 10);
  assert.equal(P.suggestNeed(41), 11);
  assert.equal(P.suggestNeed(0), 1);
  assert.equal(P.photosNeeded({ need: 0 }), 1);
  assert.equal(P.photosNeeded({ need: 9999 }), P.MAX_NEED);
});

test('progress: OK and unreviewed count, flagged do not, queued show as on their way', () => {
  const photos = [...Array(6)].map(() => photo('ok')).concat([photo('pending'), photo('pending'), photo('flagged'), { pending: true, proof: { reqId: 'r1' } }]);
  const p = P.proofProgress(req(), photos);
  assert.equal(p.have, 8);
  assert.equal(p.ok, 6);
  assert.equal(p.flagged, 1);
  assert.equal(p.queued, 1);
  assert.equal(p.met, false);
  assert.equal(p.metOnDevice, false);
  assert.equal(p.pct, 90);
  const two = P.proofProgress(req(), [...photos, photo('ok'), photo('ok')]);
  assert.equal(two.met, true);
  assert.equal(P.proofProgress(req({ waiver: { at: '2026-12-01T10:00:00Z', reason: 'Inspector saw it open' } }), []).met, true);
});

test('the inspection gate: cover-up and rough-in checklists gate rough-in; waived and other stages do not', () => {
  const reqs = [
    req(),
    req({ id: 'r2', title: 'Rough-in panel', stage: 'rough-in', need: 2 }),
    req({ id: 'r3', title: 'Service', stage: 'service', need: 3 }),
    req({ id: 'r4', title: 'Waived', stage: 'cover-up', need: 5, waiver: { at: '2026-12-01', reason: 'not needed here' } }),
    req({ id: 'r5', title: 'Photos only', stage: 'cover-up', need: 5, inspectionType: 'none' }),
    req({ id: 'r6', title: 'Moved to final', stage: 'cover-up', need: 5, inspectionType: 'final' }),
  ];
  const short = P.proofShortfalls(reqs, { r1: 7, r2: 2, r3: 0 }, 'rough-in');
  assert.deepEqual(short, [{ id: 'r1', title: 'Box cover-up photos', have: 7, need: 10 }]);
  assert.deepEqual(P.proofShortfalls(reqs, { r1: 10, r2: 2 }, 'rough-in'), []);
  assert.deepEqual(P.proofShortfalls(reqs, {}, 'service').map((s) => s.id), ['r3']);
  assert.deepEqual(P.proofShortfalls(reqs, {}, 'final').map((s) => s.id), ['r6']);
  assert.deepEqual(P.proofShortfalls(reqs, {}, 'other'), []);
});

test('a checklist is checked before it is saved', () => {
  assert.deepEqual(P.requirementProblems(req()), []);
  assert.ok(P.requirementProblems(req({ title: ' ' })).some((m) => /name/.test(m)));
  assert.ok(P.requirementProblems(req({ need: 50 })).some((m) => /more photos/.test(m)));
  assert.ok(P.requirementProblems(req({ jobId: null })).some((m) => /job/.test(m)));
  assert.ok(P.requirementProblems(req({ stage: 'later' })).some((m) => /when/.test(m)));
  assert.ok(P.requirementProblems(req({ waiver: { at: 'x', reason: 'no' } })).some((m) => /reason/.test(m)));
  const c = P.cleanRequirement({ jobId: 'j1', title: '  Boxes ', total: '40', need: '', assignees: ['e1', 'e1', ''], inspectionType: 'bogus' });
  assert.equal(c.title, 'Boxes');
  assert.equal(c.need, 10);
  assert.equal(c.stage, 'cover-up');
  assert.equal(c.inspectionType, '');
  assert.deepEqual(c.assignees, ['e1']);
});

test('job screen list: short checklists first, photos newest first, queued ones included', () => {
  const reqs = [req({ id: 'done', need: 1 }), req({ id: 'short', need: 3 })];
  const files = [
    { id: 'a', proof: { reqId: 'done', review: 'ok', takenAt: '2026-12-01T09:00:00Z' } },
    { id: 'b', proof: { reqId: 'short', review: 'ok', takenAt: '2026-12-01T08:00:00Z' } },
    { id: 'c', proof: { reqId: 'short', review: 'pending', takenAt: '2026-12-01T10:00:00Z' } },
    { id: 'gone', deletedAt: '2026-12-01', proof: { reqId: 'short', review: 'ok' } },
  ];
  const out = P.jobProof(reqs, files, [{ id: 'q', proof: { reqId: 'short', takenAt: '2026-12-01T11:00:00Z' } }]);
  assert.deepEqual(out.map((x) => x.req.id), ['short', 'done']);
  assert.deepEqual(out[0].photos.map((f) => f.id), ['q', 'c', 'b']);
  assert.equal(out[0].progress.queued, 1);
  assert.deepEqual(P.toReview(files).map((f) => f.id), ['c']);
  assert.equal(P.nextCaption(req(), 6), 'Box cover-up photos #7');
});

test('upload headers carry the proof; the queue keeps it', () => {
  assert.deepEqual(proofHeaders(null), {});
  assert.deepEqual(proofHeaders({ reqId: 'r1', caption: 'Kitchen · box #3', takenAt: '2026-12-01T10:00:00.000Z', geo: { lat: 50.44521, lng: -104.6189, acc: 8.4 } }), {
    'X-Proof-Req': 'r1', 'X-Caption': encodeURIComponent('Kitchen · box #3'), 'X-Taken-At': '2026-12-01T10:00:00.000Z', 'X-Geo': '50.44521,-104.6189,8',
  });
  assert.equal(proofHeaders({ reqId: 'r1', geo: { lat: 1, lng: 2 } })['X-Geo'], '1,2');
  const [f] = queuedAsFiles([{ id: 'queued-1', name: 'p.jpg', type: 'image/jpeg', size: 10, place: { jobId: 'j1', category: 'photos' }, proof: { reqId: 'r1', caption: 'x' }, at: '2026-12-01', status: 'queued' }]);
  assert.equal(f.pending, true);
  assert.deepEqual(f.proof, { reqId: 'r1', caption: 'x', review: 'pending' });
});
