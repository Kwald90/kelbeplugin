// Photo checklists (docs/field/photo-proof.md): "photograph at least 10 of the 40 boxes before
// cover-up", so the job folder holds the proof for the permit and a foreman can catch problems the
// same day. Pure functions shared by the PWA (lib/photo-proof-ui.js, the job's Photos section) and the
// server (services/write-guards.js: an inspection can't be recorded as passed while its checklist is
// short, unless a foreman waived it).
//
// A requirement (collection photoRequirements):
//   { id, jobId, title, stage, inspectionType, total, need, dueDate, assignees: [employeeId],
//     instructions, waiver: { by, byName, at, reason } | null, createdAt }
// Its photos are files in the job's Photos folder with proof: { reqId, caption, takenAt, geo, takenBy,
// review: 'pending'|'ok'|'flagged', reviewNote, reviewedBy, reviewedAt } (server migration 0188).

/** When the photos are needed, and the inspection that checks them. */
export const STAGES = [
  { id: 'cover-up', label: 'Before cover-up', hint: 'Boxes, cable and fastening before drywall or insulation', inspection: 'rough-in' },
  { id: 'rough-in', label: 'Rough-in', hint: 'Rough-in work ready for inspection', inspection: 'rough-in' },
  { id: 'service', label: 'Service', hint: 'Service entrance, meter base, grounding and bonding', inspection: 'service' },
  { id: 'final', label: 'Final', hint: 'Devices, panel directory and finished work', inspection: 'final' },
  { id: 'other', label: 'Other', hint: 'Anything else worth proving with photos', inspection: null },
];
export const INSPECTION_TYPES = ['rough-in', 'service', 'final'];
export const MAX_NEED = 500;

const int = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : 0; };
export const stageOf = (id) => STAGES.find((s) => s.id === id) || STAGES[STAGES.length - 1];

/** The inspection type a requirement gates: its own choice ('' / 'none' = none), else its stage's. */
export function inspectionTypeFor(req) {
  const t = req?.inspectionType;
  if (t === 'none' || t === '') return null;
  if (INSPECTION_TYPES.includes(t)) return t;
  return stageOf(req?.stage).inspection;
}

/** Photos the requirement asks for (at least 1). */
export const photosNeeded = (req) => Math.min(MAX_NEED, Math.max(1, int(req?.need) || 1));

/** "At least 25% of 40 boxes" → 10. */
export const suggestNeed = (total, pct = 25) => (int(total) > 0 ? Math.max(1, Math.ceil(int(total) * pct / 100)) : 1);

/** Is this file a live photo for the requirement? */
export const isProofOf = (f, reqId) => Boolean(f && !f.deletedAt && f.proof?.reqId === reqId);

/**
 * Progress on one requirement from its photos (server files, plus ones still waiting in this device's
 * upload queue, which count as pending). Flagged photos don't count.
 */
export function proofProgress(req, photos = []) {
  const need = photosNeeded(req);
  let ok = 0, pending = 0, flagged = 0, queued = 0;
  for (const f of photos) {
    if (f.pending) { queued++; continue; }
    const r = f.proof?.review || 'pending';
    if (r === 'ok') ok++; else if (r === 'flagged') flagged++; else pending++;
  }
  const have = ok + pending;
  const waived = Boolean(req?.waiver?.at);
  return {
    need, have, ok, pending, flagged, queued, waived,
    // Counted once uploaded; queued photos show as on their way.
    met: waived || have >= need,
    metOnDevice: waived || have + queued >= need,
    pct: Math.min(100, Math.round(((have + queued) / need) * 100)),
  };
}

/** Requirements on a job gating an inspection type that are still short: [{ id, title, have, need }]. */
export function proofShortfalls(reqs, haveById, inspectionType) {
  const out = [];
  for (const r of reqs || []) {
    if (!r || r.waiver?.at) continue;
    if (inspectionTypeFor(r) !== inspectionType) continue;
    const have = int(haveById?.[r.id]);
    const need = photosNeeded(r);
    if (have < need) out.push({ id: r.id, title: String(r.title || 'Photo checklist'), have, need });
  }
  return out;
}

/** What's wrong with a requirement before it can be saved: [message]. */
export function requirementProblems(r) {
  const out = [];
  if (!String(r?.title || '').trim()) out.push('Give the checklist a name, e.g. "Box cover-up photos".');
  if (String(r?.title || '').length > 120) out.push('Keep the name under 120 characters.');
  if (!r?.jobId) out.push('A photo checklist belongs to a job.');
  if (!STAGES.some((s) => s.id === r?.stage)) out.push('Pick when the photos are needed.');
  const need = int(r?.need), total = int(r?.total);
  if (need < 1) out.push('Ask for at least one photo.');
  if (need > MAX_NEED) out.push(`Ask for at most ${MAX_NEED} photos.`);
  if (total < 0) out.push('The number of items can\'t be negative.');
  if (total > 0 && need > total) out.push(`That's more photos (${need}) than items (${total}).`);
  if (r?.waiver && r.waiver.at && String(r.waiver.reason || '').trim().length < 5) out.push('Give a reason for the waiver.');
  return out;
}

/** A tidy requirement from form values. */
export function cleanRequirement(v) {
  const stage = STAGES.some((s) => s.id === v?.stage) ? v.stage : 'cover-up';
  const total = Math.max(0, int(v?.total));
  return {
    ...v,
    title: String(v?.title || '').trim().slice(0, 120),
    stage,
    inspectionType: v?.inspectionType === 'none' ? 'none' : INSPECTION_TYPES.includes(v?.inspectionType) ? v.inspectionType : '',
    total,
    need: Math.min(MAX_NEED, Math.max(1, int(v?.need) || suggestNeed(total))),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(v?.dueDate || '')) ? v.dueDate : '',
    assignees: [...new Set((v?.assignees || []).filter(Boolean).map(String))].slice(0, 50),
    instructions: String(v?.instructions || '').trim().slice(0, 2000),
    waiver: v?.waiver?.at ? { by: v.waiver.by || null, byName: String(v.waiver.byName || '').slice(0, 120), at: v.waiver.at, reason: String(v.waiver.reason || '').trim().slice(0, 500) } : null,
  };
}

/** Templates offered when adding a checklist (a foreman edits the numbers). */
export const TEMPLATES = [
  { title: 'Box cover-up photos', stage: 'cover-up', instructions: 'Show the box, cable entry, staples within 300 mm and the stud. Caption each with the room and box number.', pct: 25 },
  { title: 'Panel and service photos', stage: 'service', instructions: 'Service entrance, meter base, main breaker, grounding electrode and bonding.', need: 6 },
  { title: 'Final device photos', stage: 'final', instructions: 'Finished devices and the completed panel directory.', need: 10 },
];

/** Next caption for a new photo: "Box cover-up photos #7". */
export const nextCaption = (req, count) => `${String(req?.title || 'Photo').trim()} #${int(count) + 1}`;

/** Jobs' requirements and their progress for a screen: [{ req, progress, photos }], short ones first. */
export function jobProof(reqs, files, queued = []) {
  return (reqs || []).map((req) => {
    const photos = [...(files || []).filter((f) => isProofOf(f, req.id)), ...queued.filter((q) => q.proof?.reqId === req.id).map((q) => ({ ...q, pending: true }))]
      .sort((a, b) => String(b.proof?.takenAt || b.createdAt || '').localeCompare(String(a.proof?.takenAt || a.createdAt || '')));
    return { req, photos, progress: proofProgress(req, photos) };
  }).sort((a, b) => (a.progress.met - b.progress.met) || String(a.req.dueDate || '9999').localeCompare(String(b.req.dueDate || '9999')));
}

/** Photos waiting for a foreman's look, across requirements (newest first). */
export const toReview = (files) => (files || []).filter((f) => !f.deletedAt && f.proof && (f.proof.review || 'pending') === 'pending')
  .sort((a, b) => String(b.proof.takenAt || b.createdAt || '').localeCompare(String(a.proof.takenAt || a.createdAt || '')));
