// The job's Photos section (#/jobs/<id>?tab=photos): photo checklists such as "at least 10 of the 40
// boxes before cover-up" (docs/field/photo-proof.md).
//
//   crew       take photos against a checklist (camera, or several from the library). Each photo is
//              downscaled, stamped with the time, place and a caption, and queued on this device; it
//              uploads into the job's Photos folder as soon as there is a connection.
//   foremen    add and edit checklists (templates, "25% of 40 boxes" suggests 10), review each photo
//   + office   (OK, or flag with a note: the person who took it is told), waive with a reason, and
//              print or save a permit package (every photo with caption, time and place).
//
// Rules are pure in lib/photo-proof.js; the server checks them again (inspections can't be recorded
// as passed while short, services/write-guards.js).
import { filesBackend, createQueue, queuedAsFiles, isOfflineError } from './files-api.js';
import { getBlob } from './local-blobs.js';
import { loadCss } from './planning-ui.js';
import { printNode } from './doc-view.js';
import {
  STAGES, INSPECTION_TYPES, TEMPLATES, stageOf, inspectionTypeFor, suggestNeed, requirementProblems, cleanRequirement,
  jobProof, nextCaption, proofShortfalls, toReview, isProofOf,
} from './photo-proof.js';

const PHOTO_MAX_SIDE = 2048;
const PHOTO_QUALITY = 0.82;
const thumbs = new Map(); // file id -> object URL, kept for the session
const withData = (el, d) => { Object.assign(el.dataset, d); return el; };

// ---- uploads -------------------------------------------------------------------------------------

/** A photo file downscaled to a JPEG (longest side 2048 px), so a day of photos fits on a phone plan. */
export async function shrinkPhoto(file) {
  if (typeof document === 'undefined' || !/^image\//.test(file?.type || '') || /heic|heif/i.test(file.type)) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    if (k === 1 && file.size < 1.5 * 1024 * 1024 && file.type === 'image/jpeg') return file;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', PHOTO_QUALITY));
    if (!blob) return file;
    return new File([blob], String(file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Where the phone is (or null after 6 s, or when location is refused). */
export function hereNow({ timeout = 6000 } = {}) {
  return new Promise((resolve) => {
    const geo = globalThis.navigator?.geolocation;
    if (!geo) { resolve(null); return; }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => finish(null), timeout + 500);
    try {
      geo.getCurrentPosition(
        (p) => finish({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
        () => finish(null),
        { enableHighAccuracy: true, timeout, maximumAge: 60000 });
    } catch { finish(null); }
  });
}

/** Pick photos: the camera (one shot) or the library (several). Resolves to File[]. */
function pickPhotos({ camera }) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (camera) input.setAttribute('capture', 'environment'); else input.multiple = true;
    input.style.display = 'none';
    const done = (files) => { input.remove(); resolve(files); };
    input.addEventListener('change', () => done([...(input.files || [])]));
    input.addEventListener('cancel', () => done([]));
    document.body.append(input);
    input.click();
  });
}

let uploaderStarted = false;
/**
 * Send queued checklist photos whenever the app is online (app.js, once). Files' own screen sends
 * everything else in the queue; both share one queue and never send the same entry twice.
 */
export function startProofUploader(store, { onSent } = {}) {
  if (uploaderStarted || typeof addEventListener === 'undefined') return;
  uploaderStarted = true;
  const run = async () => {
    if (!store.synced || globalThis.navigator?.onLine === false) return;
    const queue = createQueue(store);
    const q = await queue.list().catch(() => []);
    if (!q.some((e) => e.proof)) return;
    const sent = await queue.flush(filesBackend(store), () => {}, { only: (e) => Boolean(e.proof) }).catch(() => 0);
    if (sent) onSent?.(sent);
  };
  addEventListener('online', run);
  setInterval(run, 60000);
  setTimeout(run, 3000);
}

// ---- the section ---------------------------------------------------------------------------------

/**
 * Render the job's photo checklists into `host`. opts.reqId opens one checklist.
 * @returns {() => void} cleanup
 */
export function jobPhotosSection(ctx, job, host, { reqId = null } = {}) {
  loadCss('css/photo-proof.css');
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const backend = filesBackend(store);
  const queue = createQueue(store);
  const isManager = auth.isManager() && !ctx.readOnly;
  const me = auth.current?.() || {};
  let files = [];
  let queued = [];
  let offline = false;
  let open = reqId;
  let reviewOnly = false;
  let alive = true;

  const empName = (id) => store.get('employees', id)?.name || '';
  const reqs = () => store.list('photoRequirements', (r) => r.jobId === job.id);

  async function load() {
    try {
      const data = await backend.load();
      files = (data.files || []).filter((f) => f.jobId === job.id && f.proof);
      offline = Boolean(data.offline);
    } catch { offline = true; }
    queued = queuedAsFiles((await queue.list().catch(() => [])).filter((e) => e.proof && e.place?.jobId === job.id));
    if (alive) draw();
  }

  async function sendQueued() {
    const sent = await queue.flush(backend, () => {}, { only: (e) => Boolean(e.proof) && e.place?.jobId === job.id }).catch(() => 0);
    if (sent) await load();
  }
  const onOnline = () => sendQueued();
  addEventListener('online', onOnline);
  const offStore = store.on('photoRequirements', () => alive && draw());

  // ---- drawing ----

  function draw() {
    if (!host.isConnected && host.dataset.drawn) { cleanup(); return; }
    host.dataset.drawn = '1';
    ui.clear(host);
    const list = jobProof(reqs(), files, queued);
    if (open && !list.some((x) => x.req.id === open)) open = null;
    if (open) { host.append(detail(list.find((x) => x.req.id === open))); return; }

    const waiting = isManager ? toReview(files) : [];
    // h() skips null children; Element.append would print "null", so the pieces go through h().
    h(host, null,
      offline ? h('div', { class: 'pp-note', role: 'status' }, ui.icon('info', 16), 'Offline: photos you take wait on this phone and upload when you are back online.') : null,
      isManager && waiting.length ? ui.listGroup({ className: 'pp-review-group' }, ui.listRow({
        icon: 'eye', tone: 'orange', title: `${waiting.length} photo${waiting.length === 1 ? '' : 's'} to review`, subtitle: 'OK them, or flag a problem so the crew fixes it today',
        onClick: () => { reviewOnly = true; reviewSheet(waiting); }, dataset: { ppReview: String(waiting.length) },
      })) : null,
      list.length ? ui.listGroup({ header: 'Photo checklists', className: 'pp-list' }, list.map(({ req, progress }) => ui.listRow({
        icon: 'image', tone: progress.met ? 'green' : 'orange', multiline: true,
        title: req.title,
        subtitle: [stageOf(req.stage).label, req.total ? `${req.total} items` : null, req.dueDate ? `due ${ui.fmtDate(req.dueDate)}` : null,
          (req.assignees || []).map(empName).filter(Boolean).join(', ') || null].filter(Boolean).join(' · '),
        accessory: progressPill(progress),
        onClick: () => { open = req.id; draw(); },
        dataset: { ppReq: req.id },
      }))) : ui.empty({
        icon: 'image', title: 'No photo checklists',
        text: isManager ? 'Ask the crew for proof photos before cover-up, service or final: "at least 10 of the 40 boxes". Photos land in this job\'s folder, ready for the permit.' : 'When the foreman asks for photos on this job, the checklist shows here.',
        action: isManager ? ui.button('Add a photo checklist', { variant: 'primary', icon: 'plus', onClick: () => editReq(null) }) : null,
      }),
      isManager && list.length ? ui.actionBar({ label: 'Add a photo checklist', icon: 'plus', onClick: () => editReq(null) }) : null);
  }

  function progressPill(p) {
    const text = p.waived ? 'Waived' : `${p.have}${p.queued ? `+${p.queued}` : ''} / ${p.need}`;
    return h('span', { class: ['pp-pill', p.met ? 'met' : null, p.waived ? 'waived' : null], 'aria-label': p.waived ? 'Waived' : `${p.have} of ${p.need} photos${p.queued ? `, ${p.queued} waiting to upload` : ''}` },
      h('span', { class: 'pp-pill-bar', style: { width: `${p.waived ? 100 : p.pct}%` } }), h('span', { class: 'pp-pill-text num' }, text));
  }

  function detail({ req, photos, progress }) {
    const stage = stageOf(req.stage);
    const gate = inspectionTypeFor(req);
    const canShoot = !ctx.readOnly && !req.waiver?.at;
    const labelInput = h('input', { class: 'input', placeholder: 'Where? e.g. Kitchen', 'aria-label': 'Label for the next photos', maxlength: 80, value: sessionLabel.get(req.id) || '',
      onInput: (e) => sessionLabel.set(req.id, e.target.value) });
    return h('div', { class: 'pp-detail', dataset: { ppDetail: req.id } },
      h('div', { class: 'pp-back' }, ui.button('All checklists', { variant: 'ghost', icon: 'chevron-left', size: 'sm', onClick: () => { open = null; draw(); } })),
      ui.statusCard({
        tone: progress.met ? 'success' : 'warning', icon: 'image', eyebrow: stage.label,
        title: req.title,
        meta: [
          progress.waived ? `Waived by ${req.waiver.byName || 'a foreman'}: ${req.waiver.reason}` : `${progress.have} of ${progress.need} photos${req.total ? ` (${req.total} items)` : ''}`,
          progress.queued ? `${progress.queued} waiting to upload` : null,
          progress.flagged ? `${progress.flagged} flagged` : null,
          gate ? `Needed before the ${gate} inspection is passed` : null,
        ].filter(Boolean).join(' · '),
        dataset: { ppProgress: `${progress.have}/${progress.need}` },
      }),
      req.instructions ? h('p', { class: 'pp-instructions' }, req.instructions) : null,
      canShoot ? h('div', { class: 'pp-shoot' },
        h('label', { class: 'field pp-label' }, h('span', null, 'Label for the next photos'), labelInput),
        h('div', { class: 'pp-shoot-buttons' },
          withData(ui.button('Take photo', { variant: 'primary', icon: 'image', onClick: () => shoot(req, { camera: true }) }), { ppShoot: 'camera' }),
          withData(ui.button('From library', { variant: 'secondary', icon: 'upload', onClick: () => shoot(req, { camera: false }) }), { ppShoot: 'library' }))) : null,
      photos.length ? h('div', { class: 'pp-grid', role: 'list' }, photos.map((f) => tile(f, req))) : h('p', { class: 'muted pp-none' }, 'No photos yet.'),
      ui.listGroup({ className: 'pp-actions' },
        photos.some((f) => !f.pending) ? ui.listRow({ icon: 'printer', tone: 'blue', title: 'Permit package', subtitle: 'Print or save as PDF: every photo with its caption, time and place', onClick: () => permitPackage(req, photos.filter((f) => !f.pending && f.proof?.review !== 'flagged')), dataset: { ppPackage: req.id } }) : null,
        isManager ? ui.listRow({ icon: 'edit', tone: 'gray', title: 'Edit checklist', onClick: () => editReq(req) }) : null,
        isManager && !req.waiver?.at ? ui.listRow({ icon: 'alert', tone: 'orange', title: 'Waive these photos', subtitle: 'With a reason, e.g. "inspector saw it open"', onClick: () => waive(req) }) : null,
        isManager && req.waiver?.at ? ui.listRow({ icon: 'undo', tone: 'gray', title: 'Remove the waiver', onClick: () => { store.update('photoRequirements', req.id, { waiver: null }, { summary: `${req.title}: waiver removed` }); ui.toast('Waiver removed'); } }) : null));
  }

  function tile(f, req) {
    const img = h('img', { alt: f.proof?.caption || f.name, loading: 'lazy', decoding: 'async' });
    fillThumb(img, f);
    const review = f.pending ? (f.status === 'failed' ? 'failed' : 'queued') : (f.proof?.review || 'pending');
    const badge = { queued: ['Uploading', 'neutral'], failed: ['Upload failed', 'danger'], pending: [isManager ? 'To review' : 'Sent', 'info'], ok: ['OK', 'success'], flagged: ['Flagged', 'danger'] }[review];
    return h('button', { type: 'button', class: ['pp-tile', `is-${review}`], role: 'listitem', onClick: () => photoSheet(f, req), dataset: { ppPhoto: f.id, ppReview: review } },
      img,
      h('span', { class: 'pp-tile-cap' }, f.proof?.caption || 'Photo'),
      ui.badge(badge[0], badge[1]));
  }

  async function fillThumb(img, f) {
    try {
      let url = thumbs.get(f.id);
      if (!url) {
        const blob = f.pending ? await getBlob(f.id) : await backend.content(f.id, { inline: true });
        if (!blob) return;
        url = URL.createObjectURL(blob);
        thumbs.set(f.id, url);
      }
      img.src = url;
    } catch { img.classList.add('pp-missing'); }
  }

  // ---- taking photos ----

  async function shoot(req, { camera }) {
    const picked = await pickPhotos({ camera });
    if (!picked.length) return;
    const geo = await hereNow();
    const count = jobProof([req], files, queued)[0]?.photos.length || 0;
    const label = String(sessionLabel.get(req.id) || '').trim();
    let n = 0;
    for (const raw of picked) {
      const file = await shrinkPhoto(raw);
      const caption = label ? `${label} · ${nextCaption(req, count + n)}` : nextCaption(req, count + n);
      await queue.add(file, {
        place: { jobId: job.id, clientId: job.clientId || null, category: 'photos' }, source: 'camera', auto: false,
        // The camera's shot is now; a library photo keeps the time its file says it was taken.
        proof: { reqId: req.id, caption, takenAt: new Date(camera ? Date.now() : (raw.lastModified || Date.now())).toISOString(), geo },
      });
      n++;
    }
    ui.toast(`${n} photo${n === 1 ? '' : 's'} saved${navigator.onLine === false ? ' on this phone; they upload when you are back online' : ''}`, 'success');
    queued = queuedAsFiles((await queue.list().catch(() => [])).filter((e) => e.proof && e.place?.jobId === job.id));
    draw();
    sendQueued();
  }

  // ---- one photo ----

  function photoSheet(f, req) {
    const big = h('img', { class: 'pp-big', alt: f.proof?.caption || f.name });
    fillThumb(big, f);
    const p = f.proof || {};
    const where = p.geo ? h('a', { href: `https://maps.apple.com/?ll=${p.geo.lat},${p.geo.lng}&q=${encodeURIComponent(p.caption || 'Photo')}`, target: '_blank', rel: 'noopener' },
      `${p.geo.lat.toFixed(5)}, ${p.geo.lng.toFixed(5)}${p.geo.acc ? ` (±${Math.round(p.geo.acc)} m)` : ''}`) : 'Not recorded';
    const mine = !f.pending && (isManager || f.createdBy === me.userId || (p.takenBy && p.takenBy === me.id));
    const s = ui.openSheet({
      title: p.caption || 'Photo', subtitle: req.title, detents: ['large'], detent: 'large',
      body: h('div', { class: 'pp-sheet' },
        big,
        h('dl', { class: 'pp-facts' },
          h('dt', null, 'Taken'), h('dd', null, p.takenAt ? ui.fmtDateTime(p.takenAt) : f.createdAt ? ui.fmtDateTime(f.createdAt) : '—'),
          h('dt', null, 'By'), h('dd', null, empName(p.takenBy) || (p.takenBy === me.id ? me.name : '') || '—'),
          h('dt', null, 'Where'), h('dd', null, where),
          h('dt', null, 'Review'), h('dd', null, f.pending ? (f.status === 'failed' ? `Upload failed: ${f.error || ''}` : 'Waiting to upload') : p.review === 'flagged' ? `Flagged: ${p.reviewNote}` : p.review === 'ok' ? 'OK' : 'Not reviewed yet'))),
      actions: [
        mine ? ui.button('Caption', { variant: 'ghost', icon: 'edit', onClick: async () => {
          const v = await ui.promptDialog('What does this photo show?', { title: 'Caption', value: p.caption || '' });
          if (v == null) return;
          try { await backend.caption(f.id, v); s.close(); await load(); } catch (e) { ui.toast(e.message || 'Could not save the caption', 'error'); }
        } }) : null,
        h('span', { class: 'grow' }),
        isManager && !f.pending ? ui.button('Flag', { variant: 'ghost danger', icon: 'alert', onClick: async () => { if (await flag(f)) s.close(); } }) : null,
        isManager && !f.pending && p.review !== 'ok' ? ui.button('OK', { variant: 'primary', icon: 'check', onClick: async () => { await setReview(f, 'ok'); s.close(); } }) : null,
      ].filter(Boolean),
    });
  }

  async function setReview(f, status, note = '') {
    try { await backend.review(f.id, status, note); ui.toast(status === 'ok' ? 'Marked OK' : 'Flagged: the crew has been told', status === 'ok' ? 'success' : 'info'); await load(); return true; } catch (e) {
      ui.toast(isOfflineError(e) ? 'Reviews need a connection.' : (e.message || 'Could not save the review'), 'error'); return false;
    }
  }
  async function flag(f) {
    const note = await ui.promptDialog('What needs fixing or re-shooting?', { title: 'Flag this photo', okLabel: 'Flag' });
    if (note == null) return false;
    if (!note.trim()) { ui.toast('Say what is wrong so the crew can fix it.', 'error'); return false; }
    return setReview(f, 'flagged', note.trim());
  }

  function reviewSheet(list) {
    let i = 0;
    const s = ui.openSheet({ title: 'Review photos', detents: ['large'], detent: 'large', body: h('div', { class: 'pp-sheet' }), onClose: () => { reviewOnly = false; } });
    const show = () => {
      if (i >= list.length) { s.close(); ui.toast('All reviewed', 'success'); return; }
      const f = list[i];
      const req = reqs().find((r) => r.id === f.proof.reqId);
      const big = h('img', { class: 'pp-big', alt: f.proof.caption || f.name });
      fillThumb(big, f);
      ui.clear(s.body).append(h('div', { class: 'pp-sheet' },
        h('div', { class: 'muted' }, `${i + 1} of ${list.length} · ${req?.title || 'Checklist'}`),
        big,
        h('div', { class: 'pp-review-cap' }, h('strong', null, f.proof.caption || 'Photo'), ' · ', f.proof.takenAt ? ui.fmtDateTime(f.proof.takenAt) : '', f.proof.takenBy ? ` · ${empName(f.proof.takenBy)}` : ''),
        h('div', { class: 'pp-review-buttons' },
          ui.button('Flag', { variant: 'ghost danger', icon: 'alert', onClick: async () => { if (await flag(f)) { i++; show(); } } }),
          ui.button('Skip', { variant: 'ghost', onClick: () => { i++; show(); } }),
          withData(ui.button('OK', { variant: 'primary', icon: 'check', onClick: async () => { if (await setReview(f, 'ok')) { i++; show(); } } }), { ppOk: f.id }))));
    };
    show();
  }

  // ---- checklists ----

  function editReq(req) {
    const crew = store.list('employees', (e) => e.active !== false).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const v = req || { jobId: job.id, stage: 'cover-up', total: 0, need: 0, assignees: job.crewIds || [], title: '', instructions: '' };
    const templateRow = req ? null : h('div', { class: 'pp-templates' }, h('span', { class: 'muted' }, 'Start from: '),
      TEMPLATES.map((t) => h('button', { type: 'button', class: 'pp-chip', onClick: () => {
        const f = sheet.el.querySelector('form');
        f.title.value = t.title; f.stage.value = t.stage; f.instructions.value = t.instructions;
        if (t.need) f.need.value = t.need;
        else if (t.pct && Number(f.total.value) > 0) f.need.value = suggestNeed(f.total.value, t.pct);
      } }, t.title)));
    const assignees = h('fieldset', { class: 'pp-assignees span-2' }, h('legend', null, 'Who takes them'),
      crew.length ? crew.map((e) => h('label', { class: 'field check' }, h('input', { type: 'checkbox', name: `as_${e.id}`, checked: (v.assignees || []).includes(e.id) }), h('span', null, e.name)))
        : h('p', { class: 'muted' }, 'No employees yet.'));
    const sheet = ui.formSheet({
      title: req ? 'Edit photo checklist' : 'New photo checklist', submitLabel: req ? 'Save' : 'Add checklist', wide: true,
      fields: [
        templateRow,
        { label: 'Name', name: 'title', value: v.title, required: true, placeholder: 'Box cover-up photos', span: true },
        { label: 'When', name: 'stage', type: 'select', value: v.stage, options: STAGES.map((s) => ({ value: s.id, label: `${s.label}: ${s.hint}` })) },
        { label: 'Gates the inspection', name: 'inspectionType', type: 'select', value: v.inspectionType || '',
          options: [{ value: '', label: 'The one for this stage' }, ...INSPECTION_TYPES.map((t) => ({ value: t, label: t })), { value: 'none', label: 'None (photos only)' }] },
        { label: 'How many items (e.g. boxes)', name: 'total', type: 'number', min: 0, step: 1, value: v.total || '', hint: 'Leave empty if not counted' },
        { label: 'Photos required', name: 'need', type: 'number', min: 1, max: 500, step: 1, value: v.need || '', hint: 'Empty = a quarter of the items' },
        { label: 'Due', name: 'dueDate', type: 'date', value: v.dueDate || '' },
        { label: 'What to show', name: 'instructions', type: 'textarea', rows: 3, value: v.instructions || '', span: true, placeholder: 'Box, cable entry, staples within 300 mm…' },
        assignees,
      ].filter(Boolean),
      danger: req ? { label: 'Delete checklist', onClick: async () => {
        if (!(await ui.confirmDialog(`Delete "${req.title}"? Its photos stay in the job's Photos folder.`, { okLabel: 'Delete' }))) return;
        store.remove('photoRequirements', req.id); open = null; draw();
      } } : null,
      onSubmit: (vals) => {
        const rec = cleanRequirement({ ...v, ...vals, assignees: crew.filter((e) => vals[`as_${e.id}`]).map((e) => e.id) });
        for (const k of Object.keys(rec)) if (k.startsWith('as_')) delete rec[k];
        const problems = requirementProblems(rec);
        if (problems.length) { ui.toast(problems[0], 'error', 4000); return false; }
        if (req) store.update('photoRequirements', req.id, rec, { summary: rec.title });
        else { const saved = store.add('photoRequirements', { ...rec, status: 'open', createdBy: me.id || null }); open = saved.id; }
        ui.toast(req ? 'Checklist saved' : 'Checklist added: the crew sees it on this job', 'success');
        draw();
      },
    });
  }

  async function waive(req) {
    const reason = await ui.promptDialog('Why are these photos not needed?', { title: `Waive "${req.title}"`, okLabel: 'Waive' });
    if (reason == null) return;
    if (reason.trim().length < 5) { ui.toast('Give a reason for the waiver.', 'error'); return; }
    store.update('photoRequirements', req.id, { waiver: { by: me.id || null, byName: me.name || '', at: new Date().toISOString(), reason: reason.trim().slice(0, 500) } }, { summary: `${req.title}: waived` });
    ui.toast('Waived', 'success');
  }

  // ---- permit package ----

  async function permitPackage(req, photos) {
    const company = store.settings().company || {};
    const client = store.get('clients', job.clientId);
    const permit = store.list('permits', (p) => p.jobId === job.id)[0];
    ui.toast('Preparing the package…', 'info');
    const items = [];
    for (const f of photos.slice().reverse()) {
      try {
        let url = thumbs.get(f.id);
        if (!url) { url = URL.createObjectURL(await backend.content(f.id, { inline: true })); thumbs.set(f.id, url); }
        items.push({ f, url });
      } catch { /* skipped: not reachable offline */ }
    }
    const progress = jobProof([req], files, [])[0].progress;
    printNode(h('div', { class: 'pp-print' },
      h('header', { class: 'pp-print-head' },
        h('div', null, h('h1', null, req.title),
          h('div', null, [job.number, job.title, job.address].filter(Boolean).join(' · ')),
          h('div', null, [client?.name, permit?.number ? `Permit ${permit.number}` : null, permit?.authority].filter(Boolean).join(' · '))),
        h('div', { class: 'pp-print-co' }, company.name || '', company.licence ? h('div', null, `Licence ${company.licence}`) : null, company.phone ? h('div', null, company.phone) : null)),
      h('p', { class: 'pp-print-meta' }, `${stageOf(req.stage).label} · ${progress.have} of ${progress.need} photos${req.total ? ` of ${req.total} items` : ''} · printed ${ui.fmtDateTime(new Date().toISOString())}`),
      req.instructions ? h('p', { class: 'pp-print-meta' }, req.instructions) : null,
      h('div', { class: 'pp-print-grid' }, items.map(({ f, url }) => h('figure', null,
        h('img', { src: url, alt: f.proof?.caption || '' }),
        h('figcaption', null, h('strong', null, f.proof?.caption || f.name),
          h('div', null, [f.proof?.takenAt ? ui.fmtDateTime(f.proof.takenAt) : null, empName(f.proof?.takenBy) || null,
            f.proof?.geo ? `${f.proof.geo.lat.toFixed(5)}, ${f.proof.geo.lng.toFixed(5)}` : null, f.proof?.review === 'ok' ? 'reviewed OK' : null].filter(Boolean).join(' · ')))))),
      items.length < photos.length ? h('p', { class: 'pp-print-meta' }, `${photos.length - items.length} photo(s) could not be loaded (offline).`) : null));
  }

  function cleanup() {
    if (!alive) return;
    alive = false;
    removeEventListener('online', onOnline);
    offStore?.();
  }

  draw();
  load().then(sendQueued);
  return cleanup;
}

const sessionLabel = new Map(); // requirement id -> the label typed for the next photos

// ---- the inspection gate on this device ----------------------------------------------------------

/**
 * Before recording an inspection as passed: the checklists still short on this job (from the last
 * file listing, so it works offline). The server checks again. Resolves to [{ id, title, have, need }].
 */
export async function inspectionShortfalls(store, inspection) {
  if (!inspection?.jobId || !['passed', 'partial'].includes(inspection.result)) return [];
  const reqs = store.list('photoRequirements', (r) => r.jobId === inspection.jobId);
  if (!reqs.length) return [];
  let files = [];
  try { files = (await filesBackend(store).load()).files || []; } catch { files = []; }
  const have = Object.fromEntries(reqs.map((r) => [r.id, files.filter((f) => isProofOf(f, r.id) && f.proof.review !== 'flagged').length]));
  return proofShortfalls(reqs, have, inspection.type);
}
