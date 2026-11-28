// Submittal log (#/submittals): the shop drawings, product data and samples a contractor submits to
// the GC or engineer for review on a job. Each submittal has an auto number per job, a spec section and
// description, a type, a status through the review cycle, submitted and returned dates, the reviewer and
// a revision number. The list is filtered by job + status; the register prints. Pure logic: js/lib/submittals.js.
//   #/submittals             the list (the job row on top picks the job)
//   #/submittals?jobId=:id   the list for one job
// Flow (docs/ux/flow-guide.md): the job row, a status card, Open / Drafts / Closed / All, rows
// that swipe to the next step, "New submittal" in the action bar, the submittal in a sheet.
import { newSubmittal, submitPatch, reviewPatch, revisePatch, isDraft, isOutstanding, isClosed, filterSubmittals, sortSubmittals, summarize, typeLabel, statusLabel, submittalNo, submittalLabel, TYPES, STATUSES, REVIEW_OUTCOMES } from '../lib/submittals.js';
import { photoStrip } from '../lib/safety-capture.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { jobScope, group, more, dangerRow, sheetFoot, dayLabel, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/submittals.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/submittals.css';
  document.head.append(link);
}

export default {
  id: 'submittals',
  title: 'Submittals',
  icon: 'file-text',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const statusTone = {
  draft: 'neutral', submitted: 'info', 'under-review': 'warning',
  approved: 'success', 'approved-as-noted': 'success', 'revise-resubmit': 'warning', rejected: 'danger',
};
const statusTile = { draft: 'gray', submitted: 'blue', 'under-review': 'orange', approved: 'green', 'approved-as-noted': 'green', 'revise-resubmit': 'orange', rejected: 'red' };

/** The review outcome picker (an alert-style sheet of rows). Resolves to an outcome id or null. */
function pickOutcome(ui, s) {
  return new Promise((resolve) => {
    let picked = null;
    const r = ui.openSheet({
      title: 'Record the review', subtitle: submittalLabel(s), dialog: true,
      body: ui.listGroup({}, REVIEW_OUTCOMES.map((o) => ui.listRow({ title: o.label, icon: 'check', tone: statusTile[o.id] || 'gray', chevron: false, dataset: { outcome: o.id }, onClick: () => { picked = o.id; r.close(); } }))),
      actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => r.close() })],
      onClose: () => resolve(picked),
    });
  });
}

/** The next step for a submittal where it is now, or null (approved / rejected: nothing to do). */
function nextStep(s) {
  if (isDraft(s)) return { label: 'Submit', title: 'Mark submitted', icon: 'send', tone: 'info', sub: 'Sent to the GC or engineer today' };
  if (isOutstanding(s)) return { label: 'Review', title: 'Record the review…', icon: 'check', tone: 'success', sub: 'Approved, as noted, revise or rejected' };
  if (s.status === 'revise-resubmit') return { label: 'Revise', title: 'Start revision', icon: 'undo', tone: 'accent', sub: `Revision ${(Number(s.revision) || 0) + 1}` };
  return null;
}

/** Apply the next step. Resolves to [patch, message] or null when nothing changed. */
async function runStep(ui, s) {
  if (isDraft(s)) return [submitPatch(s), 'Marked submitted'];
  if (isOutstanding(s)) {
    const o = await pickOutcome(ui, s);
    if (!o) return null;
    return [reviewPatch(s, o), `Marked ${(REVIEW_OUTCOMES.find((x) => x.id === o)?.label || o).toLowerCase()}`];
  }
  if (s.status === 'revise-resubmit') return [revisePatch(s), `Revision ${(Number(s.revision) || 0) + 1} started`];
  return null;
}

function listView(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one; the job row changes it.
  let jobId = query.jobId || jobFocus(store, auth);
  const newJobId = () => (jobId === '__none' ? null : jobId || jobFocus(store, auth) || null);
  let status = 'outstanding';
  let q = '';
  const body = h('div', { class: 'sub-list' });
  const setJob = (id) => { jobId = id; history.replaceState(null, '', '#/submittals' + (id ? '?jobId=' + id : '')); draw(); };
  const add = () => editSubmittal(ctx, null, { jobId: newJobId(), onDraw: draw });
  const step = async (s) => { const r = await runStep(ui, s); if (!r) return; store.update('submittals', s.id, r[0]); ui.toast(`${submittalNo(s)}: ${r[1].toLowerCase()}`, 'success'); draw(); };

  // The segments map to the status groups in the lib. 'outstanding' is everything sent and not closed
  // (submitted, under review, revise and resubmit), the same as summarize() counts it.
  const inGroup = (s, group) => {
    if (group === 'all') return true;
    if (group === 'draft') return isDraft(s);
    if (group === 'outstanding') return !isDraft(s) && !isClosed(s);
    if (group === 'closed') return isClosed(s);
    return true;
  };

  function draw() {
    ui.clear(body);
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const all = store.list('submittals');
    const forJob = filterSubmittals(all, { jobId });
    const needle = q.trim().toLowerCase();
    const shown = sortSubmittals(forJob.filter((s) => inGroup(s, status)))
      .filter((s) => matches(needle, submittalNo(s), s.specSection, s.description, s.reviewer, typeLabel(s.type), statusLabel(s.status), jobLabel(jobs.get(s.jobId))));
    const sum = summarize(forJob);
    const toRevise = forJob.filter((s) => s.status === 'revise-resubmit').length;

    body.append(jobScope(ctx, { jobId, onPick: setJob }));
    body.append(ui.statusCard({
      tone: toRevise ? 'warning' : sum.outstanding ? 'info' : sum.total ? 'success' : 'neutral', icon: 'file-text', eyebrow: 'Submittals',
      title: !sum.total ? 'No submittals yet' : sum.outstanding - toRevise ? `${sum.outstanding - toRevise} out for review` : toRevise ? `${toRevise} to revise and resubmit` : sum.draft ? `${sum.draft} draft${sum.draft === 1 ? '' : 's'} to send` : 'Nothing waiting',
      meta: sum.total ? [`${sum.draft} draft${sum.draft === 1 ? '' : 's'}`, toRevise ? `${toRevise} to revise` : null, `${sum.closed} closed`, `${sum.total} in all`].filter(Boolean).join(' · ') : 'Log shop drawings, product data and samples you send for review.',
      dataset: { subOut: String(sum.outstanding) },
    }));
    body.append(ui.segmented([{ id: 'outstanding', label: 'Open', count: sum.outstanding }, { id: 'draft', label: 'Drafts', count: sum.draft }, { id: 'closed', label: 'Closed', count: sum.closed }, { id: 'all', label: 'All', count: sum.total }],
      status, (v) => { status = v; draw(); }, { label: 'Which submittals', className: 'fd-seg' }));

    if (!shown.length) {
      body.append(ui.empty({
        icon: 'file-text',
        title: needle ? 'No submittals match' : all.length ? 'Nothing here' : 'No submittals yet',
        text: needle ? 'Try a number, a spec section or a word from the description.' : all.length ? 'No submittals match this job and status.' : 'Log the shop drawings, product data and samples you send to the GC or engineer for review: the spec section, the type and the review status. Then track approvals and print the register.',
        action: needle || ctx.readOnly ? null : ui.button('New submittal', { variant: 'primary', icon: 'plus', onClick: add }),
      }));
      return;
    }
    const showJob = !jobId || jobId === '__none';
    body.append(ui.listGroup({ header: `${shown.length} submittal${shown.length === 1 ? '' : 's'}`, className: 'fd-list' }, shown.map((s) => {
      const st = s.status || 'draft';
      const n = nextStep(s);
      return ui.listRow({
        icon: 'file-text', tone: statusTile[st] || 'gray',
        title: `${submittalNo(s)} · ${s.description || '(no description)'}`,
        subtitle: [showJob ? jobs.get(s.jobId)?.number : null, s.specSection ? `Spec ${s.specSection}` : null, typeLabel(s.type), s.submittedDate ? `sent ${dayLabel(ui, s.submittedDate)}` : null, Number(s.revision) ? `rev ${s.revision}` : null].filter(Boolean).join(' · '),
        badge: ui.badge(statusLabel(st), statusTone[st] || 'neutral'),
        onClick: () => editSubmittal(ctx, s.id, { onDraw: draw }), dataset: { submittal: s.id },
        swipe: ctx.readOnly || !n ? [] : [{ label: n.label, icon: n.icon, tone: n.tone, onClick: () => step(s) }],
      });
    })));
    if (!ctx.readOnly) body.append(h('p', { class: 'ios-group-footer fd-hint-row' }, 'Tip: swipe a submittal left to send it or record the review.'));
  }

  root.append(ui.page({
    title: 'Submittals',
    className: 'is-reading sub-page',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print submittal register', onClick: () => printRegister(ctx, { jobId, jobById: new Map(store.list('jobs').map((j) => [j.id, j])) }) })],
    search: ui.searchField({ placeholder: 'Number, spec section, description', label: 'Search submittals', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'New submittal', icon: 'plus', onClick: add, dataset: { primary: 'new-submittal' } })));
  draw();
  const offStore = store.on('submittals', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { offStore(); offFocus(); };
}

function editSubmittal(ctx, id, { jobId = null, onDraw } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const all = store.list('submittals');
  const s = id ? store.get('submittals', id) : newSubmittal({ job: jobId ? store.get('jobs', jobId) : null, items: all, by: store.actorId });
  if (!s) { ui.toast('That submittal is gone.', 'error'); return; }
  s.photos = s.photos || [];
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')), { focus: jobFocus(store, auth) });

  const main = ui.formGrid([
    { label: 'Description', name: 'description', type: 'textarea', rows: 2, value: s.description, span: true, placeholder: 'What is being submitted, e.g. Panelboards and distribution' },
    { label: 'Spec section', name: 'specSection', value: s.specSection, placeholder: 'e.g. 26 24 16' },
    { label: 'Type', name: 'type', type: 'select', value: s.type || 'shop-drawing', options: TYPES.map((t) => ({ value: t.id, label: t.label })) },
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: s.jobId || '', options: [{ value: '', label: '— none —' }, ...jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))], span: true },
  ]);
  const review = ui.formGrid([
    { label: 'Status', name: 'status', type: 'select', value: s.status || 'draft', options: STATUSES.map((st) => ({ value: st.id, label: st.label })) },
    { label: 'Reviewer', name: 'reviewer', value: s.reviewer, placeholder: 'GC / engineer reviewer' },
    { label: 'Submitted date', name: 'submittedDate', type: 'date', value: s.submittedDate },
    { label: 'Returned date', name: 'returnedDate', type: 'date', value: s.returnedDate },
    { label: 'Revision', name: 'revision', type: 'number', value: s.revision ?? 0, min: 0 },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 2, value: s.notes, span: true },
  ]);
  const reviewBox = more(ui, 'Review, dates, revision, notes', review);
  if (!isDraft(s)) reviewBox.open = true;

  const collect = () => {
    const v = ui.readForm(body);
    return {
      jobId: v.jobId || null,
      clientId: (v.jobId && store.get('jobs', v.jobId)?.clientId) || s.clientId || null,
      specSection: v.specSection || '', description: v.description || '',
      type: v.type || 'shop-drawing', status: v.status || 'draft',
      submittedDate: v.submittedDate || null, returnedDate: v.returnedDate || null,
      reviewer: v.reviewer || '', revision: Math.max(0, Number(v.revision) || 0),
      notes: v.notes || '', photos: s.photos,
    };
  };
  const persist = (extra = {}) => {
    const patch = { ...collect(), ...extra };
    if (id) return store.update('submittals', id, patch);
    const rec = store.add('submittals', { ...s, ...patch });
    id = rec.id;
    return rec;
  };

  // The next step for where the submittal is now (send a draft, record the review outcome, or start a
  // new revision after a revise-and-resubmit), as the first row rather than a second primary button.
  const n = nextStep(s);
  const stepGroup = id && !ctx.readOnly ? ui.listGroup({ className: 'sub-step', header: `${statusLabel(s.status)}${Number(s.revision) ? ` · revision ${s.revision}` : ''}` },
    n ? ui.listRow({ icon: n.icon, tone: n.tone === 'info' ? 'blue' : n.tone === 'success' ? 'green' : 'amber', title: n.title, subtitle: n.sub, dataset: { subStep: s.status || 'draft' },
      onClick: async () => { const r = await runStep(ui, s); if (!r) return; Object.assign(s, r[0]); persist(r[0]); ui.toast(r[1], 'success'); sheet.close(); onDraw?.(); } })
      : ui.listRow({ icon: 'check', tone: statusTile[s.status] || 'gray', title: 'Review recorded', subtitle: s.returnedDate ? `Returned ${ui.fmtDate(s.returnedDate)}` : 'Nothing more to do' })) : null;

  const remove = async () => {
    if (!(await ui.confirmDialog('Delete this submittal?', { okLabel: 'Delete' }))) return;
    store.remove('submittals', id); ui.toast('Submittal deleted'); sheet.close(); onDraw?.();
  };

  const body = h('form', { class: 'stack fd-sheet', onSubmit: (e) => e.preventDefault() },
    stepGroup,
    group(ui, {}, main),
    reviewBox,
    group(ui, { header: 'Attachments' }, photoStrip({ photos: s.photos, max: 8, label: 'Add attachment', toast: ui.toast })),
    id && !ctx.readOnly ? dangerRow(ui, 'Delete submittal', remove) : null);

  const sheet = ui.openSheet({
    title: id ? submittalLabel(s) : `New ${submittalNo(s)}`,
    subtitle: s.jobId ? jobLabel(store.get('jobs', s.jobId)) : null,
    detent: 'large',
    body,
    actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(id ? 'Save' : 'Create submittal', { variant: 'primary', icon: 'check', onClick: () => {
      if (!body.reportValidity()) return;
      const wasNew = !id;
      const rec = persist();
      ui.toast(wasNew ? `${submittalNo(rec)} created` : 'Saved', 'success');
      sheet.close();
      onDraw?.();
    } })).filter(Boolean),
  });
}

// ---------- print ----------
/** The submittal register: every submittal for the chosen job (or all), lowest number first. */
function printRegister(ctx, { jobId, jobById }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const all = filterSubmittals(store.list('submittals'), { jobId }).sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  const job = jobId && jobId !== '__none' ? jobById.get(jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const sum = summarize(all);

  const node = h('div', { class: 'sub-print' }, h('article', { class: 'sub-doc' },
    h('header', { class: 'sub-doc-top' },
      h('div', null, h('div', { class: 'sub-doc-brand' }, co.name || 'Company'), h('div', { class: 'sub-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'sub-doc-right' }, h('div', { class: 'sub-doc-kind' }, 'Submittal register'), h('div', null, ui.fmtDate(new Date())))),
    h('h1', null, 'Submittal register'),
    h('p', { class: 'sub-doc-small' }, [job ? jobLabel(job) : 'All jobs', client?.name, job?.address, `${sum.outstanding} out for review, ${sum.closed} closed of ${sum.total}`].filter(Boolean).join(' · ')),
    all.length ? h('table', null,
      h('thead', null, h('tr', null, ['No.', 'Spec', 'Description', 'Type', 'Submitted', 'Returned', 'Reviewer', 'Status'].map((x) => h('th', null, x)))),
      h('tbody', null, all.map((s) => h('tr', null,
        h('td', null, submittalNo(s)),
        h('td', null, s.specSection || '—'),
        h('td', null, s.description || '—'),
        h('td', null, typeLabel(s.type)),
        h('td', null, s.submittedDate ? ui.fmtDate(s.submittedDate) : '—'),
        h('td', null, s.returnedDate ? ui.fmtDate(s.returnedDate) : '—'),
        h('td', null, s.reviewer || '—'),
        h('td', null, statusLabel(s.status)))))) : h('p', null, 'No submittals logged.')));

  document.body.append(node);
  document.body.classList.add('sub-printing');
  const done = () => { node.remove(); document.body.classList.remove('sub-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
