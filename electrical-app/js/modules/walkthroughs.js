// Site walkthroughs (#/walkthroughs): a free-form video + photo record of a job site — the
// "CompanyCam walkthrough". You walk the site talking; it records video + audio and you grab stills
// as you go, then divide them into groups you name afterwards. No fixed room list — every job is
// different. Internal by default; the office can mark one visible to the client and print a report.
//   #/walkthroughs              the list (filter by job)
//   #/walkthroughs/new?jobId=   start one (pick a job + title)
//   #/walkthroughs/:id          record, capture stills, transcribe, organise, share, report
// Pure logic: js/lib/walkthroughs.js. Camera/stills: lib/safety-capture.js; video: lib/walkthrough-
// recorder.js + lib/local-blobs.js (device-local); transcript: lib/transcribe.js.
import {
  newWalkthrough, newCapture, progress, canShare, walkthroughLabel, legacyCaptures,
  withCapture, withoutCapture, assignCapture, relabelCapture, withGroup, renameGroup, withoutGroup,
  groupsWithCaptures, setRecording, mergeRecording, setTranscript, hasVideo, hasLocalVideo, videoStatus,
  hasTranscript, captureCount, MAX_CAPTURES,
} from '../lib/walkthroughs.js';
import { pickImages, downscaleImage } from '../lib/safety-capture.js';
import { recordingSupported, startRecording, fmtClock, MAX_UPLOAD_BYTES } from '../lib/walkthrough-recorder.js';
import { putBlob, getBlob, blobUrl, deleteBlob } from '../lib/local-blobs.js';
import { uploadWalkthroughVideo, fetchWalkthroughMedia, deleteWalkthroughMedia, transcribeWalkthroughVideo, mediaUrl, keepMediaFresh } from '../lib/walkthrough-upload.js';
import { askAi } from '../lib/ai-consent.js';
import { liveDictationSupported, startLiveDictation, appendPhrase, aiTranscriptionAvailable, setAiTranscription } from '../lib/transcribe.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { pickSheet, filterButton, jobItems, grouped } from '../lib/pick-sheet.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/walkthroughs.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/walkthroughs.css';
  document.head.append(link);
}

export default {
  id: 'walkthroughs',
  title: 'Walkthroughs',
  icon: 'image',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss();
    const [sub] = ctx.params;
    if (sub === 'new') { startNew(ctx); return; }
    if (sub) return detailView(root, ctx, sub);
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? `${j.number || ''}${j.number ? ' · ' : ''}${j.title || 'Job'}`.trim() : '—');
const clientName = (store, id) => (id ? store.get('clients', id)?.name || null : null);

/// ---------- list ----------
/** The walkthroughs: search, a Job filter (sheet), then rows with the first photo; New walkthrough at the bottom. */
function listView(root, ctx) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one.
  let jobId = ctx.query.jobId || jobFocus(store, auth);
  let q = '';
  const host = h('div', { class: 'wt-list' });
  const filterHost = h('div', { class: 'wt-filters' });
  const subtitle = h('span');
  const setJob = (id) => { jobId = id; history.replaceState(null, '', `#/walkthroughs${id ? `?jobId=${id}` : ''}`); draw(); };
  const newHref = () => `#/walkthroughs/new${jobId ? `?jobId=${jobId}` : ''}`;

  const draw = () => {
    ui.clear(host);
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const ranked = rankJobs([...jobs.values()].sort((a, b) => String(b.number).localeCompare(String(a.number))));
    ui.clear(filterHost).append(filterButton(ui, { label: 'Job', value: jobId ? (jobs.get(jobId)?.number || 'This job') : 'All jobs', dataset: { wtFilter: 'job' }, onClick: async () => {
      const id = await pickSheet(ui, { title: 'Show walkthroughs for', items: jobItems(ranked, { none: null, label: jobLabel }), current: jobId || '', searchPlaceholder: 'Job number, name or street' });
      if (id != null) setJob(id);
    } }));
    const scoped = store.list('walkthroughs').filter((w) => !jobId || w.jobId === jobId);
    const needle = q.trim().toLowerCase();
    const all = scoped
      .filter((w) => !needle || `${w.title} ${jobLabel(jobs.get(w.jobId))} ${clientName(store, w.clientId) || ''} ${w.transcript || ''}`.toLowerCase().includes(needle))
      .sort((a, b) => String(b.date || b.createdAt).localeCompare(String(a.date || a.createdAt)));
    subtitle.textContent = scoped.length ? `${scoped.length} walkthrough${scoped.length === 1 ? '' : 's'}` : 'Video and photo walks of the job site';
    h(host, null, focusNote(ctx, jobId, () => setJob('')));
    if (!all.length) {
      host.append(needle ? ui.empty({ icon: 'search', title: 'No walkthroughs match', text: 'Try a job number, a title or a word from the transcript.' })
        : ui.empty({ icon: 'image', title: 'No walkthroughs yet', text: 'Walk a job site talking as you go: it records video and audio, you grab photos along the way, and afterwards you divide them into sections you name. Great for a before/after record, inspections and handing a visual report to the client.' }));
      return;
    }
    const open = all.filter((w) => w.status !== 'complete');
    const done = all.filter((w) => w.status === 'complete');
    const row = (w) => {
      const first = (w.captures || []).find((c) => c.photo);
      return ui.listRow({
        leading: first ? h('img', { class: 'wt-row-thumb', src: first.photo, alt: '', loading: 'lazy' }) : h('span', { class: 'ios-tile tone-purple', 'aria-hidden': 'true' }, ui.icon(hasVideo(w) ? 'play' : 'image', 18)),
        title: w.title || 'Walkthrough',
        subtitle: [ui.fmtDate(w.date || w.createdAt), jobId ? null : jobs.get(w.jobId)?.number, mediaSummary(w)].filter(Boolean).join(' · '),
        badge: w.sharedWithClient ? ui.badge('shared', 'info') : null,
        href: `#/walkthroughs/${w.id}`, dataset: { wtRow: w.id },
      });
    };
    if (open.length) host.append(ui.listGroup({ header: `In progress · ${open.length}` }, open.map(row)));
    if (done.length) host.append(ui.listGroup({ header: `Complete · ${done.length}` }, done.map(row)));
  };

  root.append(ui.page({
    title: 'Walkthroughs', subtitle, className: 'is-reading wt-page',
    search: ui.searchField({ placeholder: 'Walkthroughs, jobs, transcript', label: 'Search walkthroughs', onInput: (v) => { q = v; draw(); } }),
  }, filterHost, host,
  ui.actionBar({ label: 'New walkthrough', icon: 'plus', onClick: () => nav(newHref()), dataset: { primary: 'new-walkthrough' } })));
  draw();
  const off = store.on('walkthroughs', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { off(); offFocus(); };
}

function mediaSummary(w) {
  const n = captureCount(w) + (legacyCaptures(w)?.captures.length || 0);
  const bits = [];
  if (hasVideo(w)) bits.push('video');
  bits.push(`${n} photo${n === 1 ? '' : 's'}`);
  if (hasTranscript(w)) bits.push('transcript');
  return bits.join(' · ');
}

// ---------- start a new one ----------
function startNew(ctx) {
  const { store, ui, nav, auth } = ctx;
  const jobs = rankJobs(store.list('jobs').filter((j) => (j.status || 'active') !== 'archived')
    .sort((a, b) => String(b.number).localeCompare(String(a.number))));
  if (!jobs.length) { ui.toast('Add a job first, then start a walkthrough for it.', 'info', 4000); nav('#/walkthroughs'); return; }
  // The job in the link, else the "Working on" job, else the one used most.
  const preJob = [ctx.query.jobId, jobFocus(store, auth)].find((id) => id && jobs.some((j) => j.id === id)) || jobs[0].id;

  ui.formSheet({
    title: 'New walkthrough',
    fields: [
      { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', required: true, value: preJob, options: jobs.map((j) => ({ value: j.id, label: jobLabel(j) })) },
      { label: 'Title', name: 'title', placeholder: 'Site walkthrough', span: true, hint: 'e.g. "Service call — 12 Main St" or "Rough-in walk".' },
    ],
    submitLabel: 'Start walkthrough',
    onSubmit: (v) => {
      const job = store.get('jobs', v.jobId);
      if (!job) { ui.toast('Pick a job', 'error'); return false; }
      const w = newWalkthrough({ job, title: v.title, by: store.actorId, date: ui.today() });
      store.add('walkthroughs', w);
      nav(`#/walkthroughs/${w.id}`);
    },
    onClose: () => { if (location.hash.includes('/new')) nav('#/walkthroughs'); },
  });
}

// ---------- the walkthrough ----------
/**
 * One walkthrough: a status card (what's captured), the video, the transcript, the photos by group,
 * then sharing and finishing as rows. The action bar changes with the state: Record walk, or Snap
 * photo + Stop while recording. Tap a photo for its sheet (label, group, delete).
 */
function detailView(root, ctx, id) {
  const { store, ui, auth, nav } = ctx;
  const { h } = ui;
  let w = store.get('walkthroughs', id);
  if (!w) { ui.toast('That walkthrough is gone.', 'error'); nav('#/walkthroughs'); return; }
  const office = auth.can('invoices') || auth.isManager();
  const readOnly = w.status === 'complete';

  // One person walks a site; last-writer-wins is fine. Keep the local copy in step with each save.
  const save = (patch) => { w = store.update('walkthroughs', id, patch); };

  // One-time migration of an old room-by-room walkthrough into the free-form model.
  if (!captureCount(w) && !hasVideo(w)) {
    const legacy = legacyCaptures(w);
    if (legacy) save({ groups: legacy.groups, captures: legacy.captures, stops: null });
  }

  const job = store.get('jobs', w.jobId);
  const cName = clientName(store, w.clientId);

  const statusHost = h('div');
  const recHost = h('div', { class: 'wt-rec' });
  const capsHost = h('div', { class: 'wt-caps' });
  const transHost = h('div', { class: 'wt-trans' });
  const barHost = h('div', { class: 'wt-bar' });

  // ---- recording ----
  let rec = null; // active recorder controller
  let tick = null; // elapsed-clock interval
  let dictation = null;
  let serverPoll = null;  // interval polling the server while a video transcodes
  let lastMedia = null;   // last media view fetched from the server { id, status, url, posterUrl }
  let transPoll = null;   // interval polling while an AI transcription runs
  let transcribing = false;

  // Keep the record's video status in step with the server, and resolve playback urls.
  async function refreshMedia() {
    const mid = w.recording?.mediaId;
    if (!mid) { lastMedia = null; return null; }
    try {
      const m = await fetchWalkthroughMedia(mid);
      lastMedia = m;
      if (typeof m?.aiTranscription === 'boolean') setAiTranscription(m.aiTranscription);
      if (m?.status && m.status !== w.recording?.status) save(mergeRecording(w, { status: m.status }));
      return m;
    } catch { return lastMedia; }
  }
  function stopMediaPolling() { if (serverPoll) { clearInterval(serverPoll); serverPoll = null; } }
  function startMediaPolling() {
    stopMediaPolling();
    if (!['uploading', 'processing'].includes(videoStatus(w))) return;
    serverPoll = setInterval(async () => {
      const m = await refreshMedia();
      if (!m || ['ready', 'failed'].includes(m.status)) { stopMediaPolling(); drawRec(); drawTrans(); }
    }, 4000);
  }

  // Send the recorded blob to the server store (so it plays fast and syncs across devices).
  async function uploadVideo({ silent = false } = {}) {
    const r = w.recording;
    if (!r || !r.localId) return; // nothing local to send (already server-only)
    save(mergeRecording(w, { status: 'uploading' })); drawRec();
    try {
      const blob = await getBlob(r.localId);
      if (!blob || !blob.size) throw Object.assign(new Error('The recording is no longer on this device.'), { code: 'no_video' });
      if (blob.size > MAX_UPLOAD_BYTES) throw Object.assign(new Error('That recording is too long to upload. Record a shorter walk.'), { code: 'too_large' });
      const resp = await uploadWalkthroughVideo(blob, { walkthroughId: id, durationMs: r.durationMs });
      lastMedia = resp;
      save(mergeRecording(w, { mediaId: resp.id, status: resp.status || 'processing', bytes: blob.size }));
      if (!silent) ui.toast(resp.status === 'ready' ? 'Video uploaded.' : 'Video uploaded — optimising for fast playback.', 'success', 2500);
      startMediaPolling();
    } catch (e) {
      save(mergeRecording(w, { status: w.recording?.mediaId ? 'processing' : 'failed' }));
      if (!silent) {
        const msg = e?.code === 'offline' ? 'Saved on this device. It will upload when you tap Upload with a connection.' : (e?.message || 'Upload failed.');
        ui.toast(msg, 'warning', 5000);
      }
    }
    drawRec();
  }

  /** What's captured so far, on top: one status card. */
  function drawStatus() {
    ui.clear(statusHost);
    const n = captureCount(w);
    const bits = [hasVideo(w) ? `Video ${fmtClock(w.recording?.durationMs || 0)}` : null, `${n} photo${n === 1 ? '' : 's'}`, hasTranscript(w) ? 'transcript' : null].filter(Boolean);
    statusHost.append(ui.statusCard({
      tone: rec ? 'live' : readOnly ? 'success' : n || hasVideo(w) ? 'accent' : 'neutral',
      icon: rec ? 'play' : readOnly ? 'check' : 'image',
      eyebrow: rec ? 'Recording' : readOnly ? `Complete${w.completedAt ? ` · ${ui.fmtDate(w.completedAt)}` : ''}` : 'In progress',
      title: rec ? 'Walk and talk; snap photos as you go' : bits.join(' · '),
      meta: rec ? 'Stop when you are done. The video saves on this device, then uploads.' : readOnly ? (w.sharedWithClient ? 'Shared with the client' : 'Internal: the client can’t see it') : !n && !hasVideo(w) ? 'Record the walk, or add photos from the camera.' : 'Group the photos below, then mark it complete.',
      dataset: { wtState: rec ? 'recording' : readOnly ? 'complete' : 'active' },
    }));
  }

  /** The one big action: Record walk (or Add photos), and while recording Snap photo + Stop. */
  function drawBar() {
    ui.clear(barHost);
    if (readOnly) return;
    if (rec) {
      barHost.append(ui.actionBar({ label: 'Snap photo', icon: 'image', onClick: snap, dataset: { primary: 'snap' } }, { label: 'Stop', icon: 'stop', variant: 'danger solid', title: 'Stop recording', onClick: stopRec }));
      return;
    }
    const canRec = recordingSupported();
    barHost.append(canRec
      ? ui.actionBar({ label: hasVideo(w) ? 'Record again' : 'Record walk', icon: 'play', onClick: startRec, dataset: { primary: 'record' } }, { label: 'Photos', icon: 'image', title: 'Add photos', onClick: addPhotos })
      : ui.actionBar({ label: 'Add photos', icon: 'image', onClick: addPhotos, dataset: { primary: 'photos' } }));
  }

  function drawRec() {
    ui.clear(recHost);
    clearInterval(tick); tick = null;
    drawStatus();
    drawBar();
    if (rec) {
      const clock = h('span', { class: 'wt-rec-clock', role: 'timer' }, '0:00');
      tick = setInterval(() => { clock.textContent = fmtClock(rec.elapsedMs()); }, 500);
      const interim = h('div', { class: 'wt-rec-interim muted' });
      recHost.append(
        h('div', { class: 'wt-rec-live' },
          rec.previewEl,
          h('div', { class: 'wt-rec-badge' }, h('span', { class: 'wt-rec-dot' }), 'REC ', clock)),
        liveDictationSupported() ? interim : h('p', { class: 'ios-group-footer' }, 'Audio is recorded with the video; the transcript can be added after.'));
      if (liveDictationSupported()) startDictation(interim);
      return;
    }
    if (hasVideo(w)) recHost.append(videoCard());
    else if (!readOnly && !recordingSupported()) recHost.append(h('p', { class: 'ios-group-footer wt-note' }, 'Video recording needs camera access in the app; you can still add photos from the camera or library.'));
  }

  function videoCard() {
    const r = w.recording || {};
    const status = videoStatus(w);
    const badge = status === 'ready' ? ui.badge('on server', 'success')
      : status === 'processing' ? ui.badge('optimising…', 'warning')
      : status === 'uploading' ? ui.badge('uploading…', 'warning')
      : status === 'failed' ? ui.badge('upload failed', 'danger')
      : ui.badge('on this device', 'info');
    const player = h('div', { class: 'wt-player' });
    const playInto = async () => {
      let src = '';
      let poster;
      // Always a fresh row: its playback links are signed and expire after about 15 minutes.
      const m = r.mediaId ? await refreshMedia() : null;
      if (m && m.url) { src = mediaUrl(m.url); if (m.posterUrl) poster = mediaUrl(m.posterUrl); }
      if (!src && r.localId) src = await blobUrl(r.localId);
      ui.clear(player);
      if (!src) {
        player.append(h('p', { class: 'ios-group-footer' }, status === 'processing'
          ? 'The video is still being optimised on the server — try again in a moment.'
          : 'The video was recorded on another device and isn’t stored here. Photos and the transcript are still available.'));
        return;
      }
      const video = h('video', { class: 'wt-video-el', controls: true, src, playsInline: true, ...(poster ? { poster } : {}) });
      if (m && m.url && src === mediaUrl(m.url)) keepMediaFresh(video, refreshMedia); // a link that expires mid-watch is renewed
      player.append(video);
      video.play?.().catch(() => {});
    };
    return h('div', { class: 'wt-video' },
      ui.listGroup({ header: 'Video', footer: status === 'failed' && r.error ? 'The server couldn’t process this video; it still plays from this device. You can try Upload again.' : null },
        ui.listRow({ icon: 'play', tone: 'red', title: 'Play video', subtitle: [fmtClock(r.durationMs || 0), r.startedAt ? ui.fmtDate(r.startedAt) : null].filter(Boolean).join(' · '), badge, chevron: false, onClick: playInto, dataset: { wtPlay: '1' } }),
        !readOnly && r.localId && (status === 'failed' || status === 'local') ? ui.listRow({ icon: 'upload', tone: 'blue', title: 'Upload to server', subtitle: 'So it plays fast on every device', chevron: false, onClick: () => uploadVideo() }) : null),
      player);
  }

  async function startRec() {
    try {
      rec = await startRecording();
      drawRec();
    } catch (e) {
      rec = null;
      const msg = /denied|NotAllowed/i.test(String(e)) ? 'Camera/mic permission was blocked. Allow it for the app, or use Add photos.' : 'Couldn’t start the camera. You can still add photos.';
      ui.toast(msg, 'error', 4500);
      drawRec();
    }
  }

  async function snap() {
    if (!rec) return;
    try {
      const atMs = rec.elapsedMs();
      const shot = await rec.grabStill();
      save({ captures: withCapture(w, newCapture({ photo: shot.dataUrl, atMs })) });
      drawCaps();
      ui.toast('Photo grabbed', 'success', 1200);
    } catch { ui.toast('Couldn’t grab that frame', 'error'); }
  }

  async function stopRec() {
    if (!rec) return;
    const controller = rec; rec = null;
    clearInterval(tick); tick = null;
    stopDictation();
    let out;
    try { out = await controller.stop(); } catch { out = null; }
    if (out && out.blob && out.blob.size) {
      const prevMediaId = w.recording?.mediaId;
      try {
        const localId = await putBlob(out.blob);
        const prev = w.recording?.localId;
        save(setRecording({ localId, durationMs: out.durationMs, mimeType: out.mimeType, bytes: out.blob.size, status: 'local' }));
        if (prev && prev !== localId) deleteBlob(prev);
        if (prevMediaId) deleteWalkthroughMedia(prevMediaId).catch(() => {}); // a re-record replaces the old server video
        ui.toast('Walk recorded', 'success');
        drawRec();
        uploadVideo({ silent: true }); // send it up in the background so it plays fast everywhere
        return;
      } catch { ui.toast('Recorded, but this device can’t store the video. Photos and transcript were kept.', 'warning', 5000); }
    }
    drawRec();
  }

  async function addPhotos() {
    const room = MAX_CAPTURES - captureCount(w);
    if (room <= 0) { ui.toast('That’s the most photos one walkthrough can hold.', 'info'); return; }
    const files = await pickImages({ multiple: room > 1 });
    let added = 0;
    for (const f of files.slice(0, room)) {
      try { const p = await downscaleImage(f); save({ captures: withCapture(w, newCapture({ photo: p.dataUrl })) }); added++; }
      catch { ui.toast(`Couldn’t read ${f.name}`, 'error'); }
    }
    if (added) { drawCaps(); drawStatus(); ui.toast(`${added} photo${added === 1 ? '' : 's'} added`, 'success', 1500); }
  }

  // ---- transcript ----
  function startDictation(interimEl) {
    stopDictation();
    dictation = startLiveDictation({
      onText: (phrase) => { save({ transcript: appendPhrase(w.transcript, phrase), transcriptSource: w.transcriptSource || 'ios-speech' }); if (interimEl) interimEl.textContent = ''; drawTrans(); },
      onInterim: (txt) => { if (interimEl) interimEl.textContent = txt; },
      onError: () => { /* unsupported or a transient engine hiccup — manual transcript still works */ },
    });
  }
  function stopDictation() { if (dictation) { dictation.stop(); dictation = null; } }

  function stopTransPoll() { if (transPoll) { clearInterval(transPoll); transPoll = null; } }
  function startTransPoll(mid) {
    stopTransPoll();
    transPoll = setInterval(async () => {
      let m; try { m = await fetchWalkthroughMedia(mid); } catch { return; }
      if (!m || m.transcribeStatus === 'processing') return;
      stopTransPoll(); transcribing = false;
      if (m.transcribeStatus === 'ready') {
        if (m.transcript) save(setTranscript(m.transcript, 'gemini'));
        ui.toast('Transcribed', 'success', 1500);
      } else if (m.transcribeStatus === 'failed') {
        ui.toast(m.transcribeError || 'The transcription failed.', 'error', 5000);
      }
      drawTrans();
    }, 4000);
  }
  async function runAiTranscribe() {
    const mid = w.recording?.mediaId;
    if (!mid || transcribing) return;
    if (!(await askAi(ui, 'gemini'))) return;
    if (w.transcript && !(await ui.confirmDialog('Replace the current transcript with the AI transcription?', { title: 'Transcribe with AI', okLabel: 'Replace', danger: false }))) return;
    transcribing = true; drawTrans();
    try {
      await transcribeWalkthroughVideo(mid);
      startTransPoll(mid);
    } catch (e) {
      transcribing = false; drawTrans();
      ui.toast(e.message || 'Could not start transcription.', 'error', 4000);
    }
  }

  function drawTrans() {
    ui.clear(transHost);
    const canAi = !readOnly && aiTranscriptionAvailable() && w.recording?.mediaId && videoStatus(w) === 'ready';
    const source = w.transcriptSource ? ui.badge(w.transcriptSource === 'gemini' ? 'AI' : w.transcriptSource === 'ios-speech' ? 'voice' : 'typed', 'info') : null;
    const header = h('span', { class: 'wt-trans-title' }, 'Transcript', source);
    if (readOnly) {
      transHost.append(ui.listGroup({ header }, h('div', { class: 'wt-card' }, w.transcript ? h('p', { class: 'wt-trans-ro' }, w.transcript) : h('p', { class: 'muted wt-trans-ro' }, 'No transcript.'))));
      return;
    }
    const ta = h('textarea', { class: 'wt-trans-ta', rows: 4, 'aria-label': 'Transcript', placeholder: liveDictationSupported() ? 'Dictated as you record where the phone supports it. Edit here, or type your own notes.' : 'Type what you walked through, or dictate on a device that supports it.', value: w.transcript || '' });
    let t = null;
    ta.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => save(setTranscript(ta.value, 'manual')), 600); });
    ta.addEventListener('blur', () => { clearTimeout(t); save(setTranscript(ta.value, w.transcriptSource === 'manual' || !w.transcriptSource ? 'manual' : w.transcriptSource)); });
    transHost.append(ui.listGroup({ header },
      h('div', { class: 'wt-card' }, ta),
      canAi ? ui.listRow({ icon: 'star', tone: 'purple', title: transcribing ? 'Transcribing…' : 'Transcribe with AI', subtitle: 'From the video’s audio', chevron: false, onClick: transcribing ? null : runAiTranscribe, dataset: { wtAi: '1' } }) : null));
  }

  // ---- captures / organise ----
  function drawCaps() {
    ui.clear(capsHost);
    const total = captureCount(w);
    const head = (extra) => h('div', { class: 'ios-group-header' }, h('h2', null, `Photos${total ? ` · ${total}` : ''}`), extra || null);
    if (!total) {
      capsHost.append(h('section', { class: 'ios-group' }, head(), h('p', { class: 'ios-group-footer wt-note' }, readOnly ? 'No photos were captured.' : 'Snap photos while you record, or add them from the camera. You can group them after.')));
      return;
    }
    const sections = groupsWithCaptures(w);
    capsHost.append(h('section', { class: 'ios-group wt-photos', 'aria-label': 'Photos' },
      head(readOnly ? null : h('button', { type: 'button', class: 'wt-link', onClick: addGroup, dataset: { wtNewGroup: '1' } }, ui.icon('plus', 16), 'New group')),
      sections.map(groupSection)));
  }

  function groupSection({ group, captures }) {
    const many = groupsWithCaptures(w).length > 1;
    const title = group
      ? h('div', { class: 'wt-grp-head' },
        h('h3', null, group.name || 'Group', h('span', { class: 'muted' }, ` ${captures.length}`)),
        readOnly ? null : h('button', { type: 'button', class: 'wt-icon-btn', title: `Options for ${group.name || 'group'}`, 'aria-label': `Options for ${group.name || 'group'}`, onClick: () => groupMenu(group) }, ui.icon('more', 20)))
      : (captures.length && many ? h('div', { class: 'wt-grp-head' }, h('h3', { class: 'muted' }, 'Ungrouped')) : null);
    const grid = h('div', { class: 'wt-grid' }, captures.map((c) => captureTile(c)));
    return h('div', { class: 'wt-grp' }, title, grid);
  }

  /** A photo: tap it for its sheet (label, group, delete). */
  function captureTile(c) {
    return h('button', { type: 'button', class: 'wt-tile', dataset: { capture: c.id }, 'aria-label': c.label ? `Photo: ${c.label}` : 'Photo', onClick: () => photoSheet(c) },
      h('img', { class: 'wt-tile-img', src: c.photo, alt: '', loading: 'lazy' }),
      c.atMs != null ? h('span', { class: 'wt-tile-ts' }, fmtClock(c.atMs)) : null,
      h('span', { class: ['wt-tile-cap', c.label ? null : 'empty'] }, c.label || (readOnly ? '' : 'Add a label')));
  }

  function photoSheet(c) {
    const groups = w.groups || [];
    const img = h('img', { class: 'wt-photo-big', src: c.photo, alt: c.label || 'Photo' });
    if (readOnly) {
      ui.openSheet({ title: c.label || 'Photo', subtitle: c.atMs != null ? `At ${fmtClock(c.atMs)} in the video` : null, wide: true, body: img });
      return;
    }
    const label = h('input', { class: 'input', placeholder: 'What this shows', value: c.label || '', 'aria-label': 'Photo label', enterkeyhint: 'done' });
    let saved = c.label || '';
    const saveLabel = () => { if (label.value !== saved) { saved = label.value; save({ captures: relabelCapture(w, c.id, label.value) }); drawCaps(); } };
    label.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveLabel(); s.close(); } });
    const cur = w.captures?.find((x) => x.id === c.id)?.groupId || '';
    const move = (gid) => { saveLabel(); s.close(); save({ captures: assignCapture(w, c.id, gid || null) }); drawCaps(); };
    const s = grouped(ui.openSheet({
      title: c.label || 'Photo', subtitle: c.atMs != null ? `At ${fmtClock(c.atMs)} in the video` : null, detent: 'large',
      body: h('div', { class: 'wt-photo-sheet' },
        img,
        ui.listGroup({ header: 'Label' }, h('div', { class: 'wt-card' }, label)),
        ui.listGroup({ header: 'Group' },
          ui.listRow({ title: 'Ungrouped', chevron: false, accessory: !cur ? ui.icon('check', 20) : null, onClick: () => move('') }),
          groups.map((g) => ui.listRow({ title: g.name || 'Group', chevron: false, accessory: cur === g.id ? ui.icon('check', 20) : null, onClick: () => move(g.id) })),
          ui.listRow({ icon: 'plus', tone: 'blue', title: 'New group…', chevron: false, onClick: () => { saveLabel(); s.close(); addThenAssign(c); } })),
        ui.listGroup({}, ui.listRow({ title: 'Delete photo', danger: true, onClick: () => { s.close(); delCapture(c); } }))),
      actions: [h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: () => { saveLabel(); s.close(); } })],
      onClose: saveLabel,
      initialFocus: '.sheet-grabber',
    }));
  }

  function groupMenu(group) {
    const s = grouped(ui.openSheet({
      title: group.name || 'Group', subtitle: 'Photo group',
      body: h('div', null,
        ui.listGroup({}, ui.listRow({ icon: 'pencil', tone: 'blue', title: 'Rename group', chevron: false, onClick: () => { s.close(); renameGrp(group); } })),
        ui.listGroup({ footer: 'Its photos move back to Ungrouped.' }, ui.listRow({ title: 'Remove group', danger: true, onClick: () => { s.close(); removeGrp(group); } }))),
    }));
  }

  function addGroup() {
    ui.promptDialog('Name this group (a room, an area, "before", "after"…)', { title: 'New group', okLabel: 'Add' }).then((name) => {
      if (name == null) return;
      const groups = withGroup(w, name);
      if (groups.length === (w.groups || []).length) { ui.toast('Give the group a name.', 'info'); return; }
      save({ groups }); drawCaps();
    });
  }
  function renameGrp(group) {
    ui.promptDialog('Group name', { title: 'Rename group', value: group.name || '', okLabel: 'Save' }).then((name) => {
      if (name == null) return;
      save({ groups: renameGroup(w, group.id, name) }); drawCaps();
    });
  }
  async function removeGrp(group) {
    if (!(await ui.confirmDialog(`Remove the group "${group.name}"? Its photos move back to ungrouped.`, { okLabel: 'Remove' }))) return;
    save(withoutGroup(w, group.id)); drawCaps();
  }
  function addThenAssign(c) {
    ui.promptDialog('Name the new group', { title: 'New group', okLabel: 'Add' }).then((name) => {
      if (name == null) return;
      const groups = withGroup(w, name);
      if (groups.length === (w.groups || []).length) return;
      const g = groups[groups.length - 1];
      save({ groups }); save({ captures: assignCapture(w, c.id, g.id) }); drawCaps();
    });
  }
  async function delCapture(c) {
    if (!(await ui.confirmDialog('Delete this photo?', { okLabel: 'Delete' }))) return;
    save({ captures: withoutCapture(w, c.id) }); drawCaps(); drawStatus();
  }

  // ---- share / complete / report ----
  function shareGroup() {
    const can = canShare(w) || w.sharedWithClient;
    const cb = h('input', { type: 'checkbox', class: 'wt-switch', role: 'switch', checked: !!w.sharedWithClient, disabled: !office || !w.clientId, 'aria-label': 'Visible to client', onChange: (e) => {
      const on = e.target.checked;
      save(on ? { sharedWithClient: true, sharedAt: new Date().toISOString(), sharedBy: store.actorId } : { sharedWithClient: false });
      ui.toast(on ? 'This walkthrough is now visible to the client.' : 'No longer shared with the client.', on ? 'success' : 'info');
    } });
    const note = !w.clientId ? 'This job has no client, so there is nobody to share with.'
      : !office ? 'The office decides what the client sees.'
      : !can ? 'Capture a photo or the video first, then you can share it.'
      : 'Shared walkthroughs appear in the client’s portal; you can also print or hand over the report.';
    return ui.listGroup({ header: 'Client', footer: note },
      h('label', { class: 'wt-share' }, h('span', { class: 'ios-tile tone-blue', 'aria-hidden': 'true' }, ui.icon('users', 18)), h('span', { class: 'wt-share-text' }, 'Visible to client'), cb));
  }

  function complete() {
    if (w.status === 'complete') { save({ status: 'active', completedAt: null }); ui.toast('Reopened.', 'info'); nav(`#/walkthroughs/${id}`); return; }
    if (!captureCount(w) && !hasVideo(w)) { ui.toast('Record or capture something first.', 'error'); return; }
    save({ status: 'complete', completedAt: new Date().toISOString() });
    ui.toast('Walkthrough complete.', 'success');
    nav(`#/walkthroughs/${id}`);
  }

  const finishGroup = () => h('div', null,
    ui.listGroup({},
      ui.listRow({ icon: readOnly ? 'undo' : 'check', tone: readOnly ? 'gray' : 'green', title: readOnly ? 'Reopen' : 'Mark complete', subtitle: readOnly ? 'Add or change photos again' : 'Locks the photos and transcript', chevron: false, onClick: complete, dataset: { wtComplete: readOnly ? 'reopen' : 'complete' } }),
      ui.listRow({ icon: 'printer', tone: 'gray', title: 'Report', subtitle: 'Print or save a PDF for the client', chevron: false, onClick: () => printReport(w, ctx) })),
    office ? ui.listGroup({}, ui.listRow({ title: 'Delete walkthrough', danger: true, onClick: async () => {
      if (await ui.confirmDialog('Delete this walkthrough and its photos?', { okLabel: 'Delete' })) { if (w.recording?.localId) deleteBlob(w.recording.localId); if (w.recording?.mediaId) deleteWalkthroughMedia(w.recording.mediaId).catch(() => {}); store.remove('walkthroughs', id); nav('#/walkthroughs'); }
    } })) : null);

  root.append(ui.page({
    title: w.title || walkthroughLabel(w),
    subtitle: [jobLabel(job), cName, ui.fmtDate(w.date || w.createdAt)].filter(Boolean).join(' · ') || 'Walkthrough',
    back: { href: '#/walkthroughs', label: 'Back' }, className: 'is-reading wt-detail',
    trailing: [ui.navButton({ icon: 'printer', label: 'Report', onClick: () => printReport(w, ctx) })],
  },
  statusHost, recHost, transHost, capsHost, shareGroup(), finishGroup(), barHost));

  drawRec();
  drawTrans();
  drawCaps();
  // If the video is still uploading/processing from a previous visit, resume watching the server.
  startMediaPolling();
  // Fetch the video row once on load (even when ready) so the AI-transcription flag is known and
  // the "Transcribe with AI" button can show.
  if (w.recording?.mediaId) refreshMedia().then(() => drawTrans());

  // stop the camera/dictation/pollers if the user navigates away mid-record
  return () => { if (rec) rec.cancel(); clearInterval(tick); stopDictation(); stopMediaPolling(); stopTransPoll(); };
}

// ---------- printable / shareable report ----------
function printReport(w, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const job = store.get('jobs', w.jobId);
  const company = store.settings().company || {};
  const cName = clientName(store, w.clientId);
  const sections = groupsWithCaptures(w);
  const n = captureCount(w);

  const node = h('div', { class: 'wt-print' },
    h('header', { class: 'wt-print-head' },
      h('div', null, h('h1', null, w.title || 'Site walkthrough'),
        h('div', { class: 'wt-print-sub' }, [jobLabel(job), cName, ui.fmtDate(w.date || w.createdAt)].filter(Boolean).join(' · '))),
      h('div', { class: 'wt-print-co' }, company.name || '', company.phone ? h('div', null, company.phone) : null)),
    h('div', { class: 'wt-print-meta' }, `${n} photo${n === 1 ? '' : 's'}${hasVideo(w) ? ' · video on file' : ''}${w.status === 'complete' ? ' · complete' : ''}`),
    hasTranscript(w) ? h('section', { class: 'wt-print-trans' }, h('h2', null, 'What was walked'), h('p', null, w.transcript)) : null,
    sections.map((sec) => (sec.captures.length ? h('section', { class: 'wt-print-grp' },
      h('h2', null, sec.group ? (sec.group.name || 'Group') : (sections.length > 1 ? 'Ungrouped' : 'Photos')),
      h('div', { class: 'wt-print-photos' }, sec.captures.map((c) => h('figure', null, h('img', { src: c.photo, alt: c.label || '' }), c.label ? h('figcaption', null, c.label) : null)))) : null)));

  document.body.append(node);
  document.body.classList.add('printing-walkthrough');
  const done = () => {
    node.remove();
    document.body.classList.remove('printing-walkthrough');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 50);
}
