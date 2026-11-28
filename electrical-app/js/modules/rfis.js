// RFI log (#/rfis): Requests for Information raised to the GC or engineer on a job. Each RFI carries an
// auto number per job, a subject and question, a discipline, who it is to, dates raised and needed-by,
// a status (open → answered → closed), the answer with its date, cost/schedule impact flags and
// attachments. The list is filtered by job + status; a single RFI prints. Pure logic: js/lib/rfis.js.
//   #/rfis               the list (the job row on top picks the job)
//   #/rfis?jobId=:id     the list for one job
// Flow (docs/ux/flow-guide.md): the job row, a status card (open, overdue, waiting to close), segments,
// rows that swipe to the next step, "New RFI" in the action bar, the RFI in a sheet.
import { newRfi, answerPatch, closePatch, reopenPatch, isOpen, isAnswered, isClosed, isOverdue, filterRfis, sortRfis, summarize, statusLabel, rfiNo, rfiLabel, DISCIPLINES, STATUSES } from '../lib/rfis.js';
import { photoStrip } from '../lib/safety-capture.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { jobScope, group, more, dangerRow, sheetFoot, dayLabel, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/rfis.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/rfis.css';
  document.head.append(link);
}

export default {
  id: 'rfis',
  title: 'RFIs',
  icon: 'send',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const statusTone = { open: 'info', answered: 'success', closed: 'neutral' };
const statusTile = { open: 'blue', answered: 'green', closed: 'gray' };

/** The next step for an RFI where it is now: [label, icon, patch(), toast]. */
function nextStep(r, store) {
  if (isClosed(r)) return { label: 'Reopen', icon: 'undo', tone: 'neutral', patch: () => reopenPatch(), done: 'Reopened' };
  if (isAnswered(r)) return { label: 'Close out', icon: 'check', tone: 'success', patch: () => closePatch(), done: 'RFI closed' };
  return { label: 'Answered', icon: 'check', tone: 'info', patch: () => answerPatch(r, { by: store.actorId }), done: 'Marked answered' };
}

function listView(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one; the job row changes it.
  let jobId = query.jobId || jobFocus(store, auth);
  const newJobId = () => (jobId === '__none' ? null : jobId || jobFocus(store, auth) || null);
  let status = 'open';
  let q = '';
  const body = h('div', { class: 'rfi-list' });
  const setJob = (id) => { jobId = id; history.replaceState(null, '', '#/rfis' + (id ? '?jobId=' + id : '')); draw(); };
  const add = () => editRfi(ctx, null, { jobId: newJobId(), onDraw: draw });
  const step = (r) => { const s = nextStep(r, store); store.update('rfis', r.id, s.patch()); ui.toast(`${rfiNo(r)}: ${s.done.toLowerCase()}`, 'success'); draw(); };

  function draw() {
    ui.clear(body);
    const today = ui.today();
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const all = store.list('rfis');
    const forJob = filterRfis(all, { jobId });
    const needle = q.trim().toLowerCase();
    const shown = sortRfis(filterRfis(forJob, { status: status === 'all' ? '' : status }))
      .filter((r) => matches(needle, rfiNo(r), r.subject, r.question, r.answer, r.toName, r.discipline, jobLabel(jobs.get(r.jobId))));
    const sum = summarize(forJob, today);

    body.append(jobScope(ctx, { jobId, onPick: setJob }));
    body.append(ui.statusCard({
      tone: sum.overdue ? 'warning' : sum.open ? 'info' : sum.total ? 'success' : 'neutral', icon: 'send', eyebrow: 'RFIs',
      title: !sum.total ? 'No RFIs yet' : sum.open ? `${sum.open} waiting for an answer` : sum.answered ? `${sum.answered} answered, ready to close` : 'Nothing open',
      meta: sum.total ? [`${sum.overdue} overdue`, `${sum.answered} answered`, `${sum.closed} closed`].join(' · ') : 'Ask the GC or engineer when the drawings are unclear, then log the answer.',
      dataset: { rfiOpen: String(sum.open) },
    }));
    body.append(ui.segmented([{ id: 'open', label: 'Open', count: sum.open }, { id: 'answered', label: 'Answered', count: sum.answered }, { id: 'closed', label: 'Closed', count: sum.closed }, { id: 'all', label: 'All', count: sum.total }],
      status, (v) => { status = v; draw(); }, { label: 'Which RFIs', className: 'fd-seg' }));

    if (!shown.length) {
      body.append(ui.empty({
        icon: 'send',
        title: needle ? 'No RFIs match' : all.length ? 'Nothing here' : 'No RFIs yet',
        text: needle ? 'Try an RFI number, a word from the subject or who it went to.' : all.length ? 'No RFIs match this job and status.' : 'Raise a Request for Information to the GC or engineer when the drawings are unclear: the question, who it is to and when you need it by. Then log the answer and print the register.',
        action: needle || ctx.readOnly ? null : ui.button('New RFI', { variant: 'primary', icon: 'plus', onClick: add }),
      }));
      return;
    }
    const showJob = !jobId || jobId === '__none';
    body.append(ui.listGroup({ header: `${shown.length} RFI${shown.length === 1 ? '' : 's'}`, className: 'fd-list' }, shown.map((r) => {
      const st = r.status || 'open';
      const late = isOverdue(r, today);
      const s = nextStep(r, store);
      return ui.listRow({
        icon: 'send', tone: late ? 'red' : statusTile[st] || 'gray',
        title: `${rfiNo(r)} · ${r.subject || '(no subject)'}`,
        subtitle: [showJob ? jobs.get(r.jobId)?.number : null, r.toName, r.neededBy && !isClosed(r) ? `${late ? 'overdue · ' : 'needed '}${dayLabel(ui, r.neededBy)}` : null, r.discipline].filter(Boolean).join(' · ') || 'No details yet',
        badge: late ? ui.badge('overdue', 'danger') : status === 'all' ? ui.badge(statusLabel(st), statusTone[st] || 'neutral') : null,
        onClick: () => editRfi(ctx, r.id, { onDraw: draw }), dataset: { rfi: r.id },
        swipe: ctx.readOnly ? [] : [{ label: s.label, icon: s.icon, tone: s.tone, onClick: () => step(r) }],
      });
    })));
    if (!ctx.readOnly) body.append(h('p', { class: 'ios-group-footer fd-hint-row' }, 'Tip: swipe an RFI left to move it to the next step.'));
  }

  root.append(ui.page({
    title: 'RFIs',
    className: 'is-reading rfi-page',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print RFI register', onClick: () => printRegister(ctx, { jobId, jobById: new Map(store.list('jobs').map((j) => [j.id, j])) }) })],
    search: ui.searchField({ placeholder: 'Number, subject, who it went to', label: 'Search RFIs', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'New RFI', icon: 'plus', onClick: add, dataset: { primary: 'new-rfi' } })));
  draw();
  const offStore = store.on('rfis', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { offStore(); offFocus(); };
}

function editRfi(ctx, id, { jobId = null, onDraw } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const all = store.list('rfis');
  const r = id ? store.get('rfis', id) : newRfi({ job: jobId ? store.get('jobs', jobId) : null, items: all, by: store.actorId, date: ui.today() });
  if (!r) { ui.toast('That RFI is gone.', 'error'); return; }
  r.photos = r.photos || [];
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')), { focus: jobFocus(store, auth) });
  const discList = h('datalist', { id: 'rfi-disc' }, DISCIPLINES.map((d) => h('option', { value: d })));

  const ask = ui.formGrid([
    { label: 'Subject', name: 'subject', value: r.subject, span: true, placeholder: 'Short title, e.g. Panel A location clash' },
    { label: 'Question', name: 'question', type: 'textarea', rows: 4, value: r.question, span: true, placeholder: 'What you need clarified, with the drawing / spec reference' },
    { label: 'To (GC / engineer)', name: 'toName', value: r.toName, placeholder: 'Who the RFI goes to' },
    { label: 'Needed by', name: 'neededBy', type: 'date', value: r.neededBy },
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: r.jobId || '', options: [{ value: '', label: '— none —' }, ...jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))], span: true },
  ]);
  const answerGrid = ui.formGrid([
    { label: 'Answer', name: 'answer', type: 'textarea', rows: 3, value: r.answer, span: true, placeholder: 'The response from the GC or engineer' },
    { label: 'Answered date', name: 'answeredDate', type: 'date', value: r.answeredDate },
  ]);
  const costImpact = h('input', { type: 'checkbox', checked: !!r.costImpact });
  const schedImpact = h('input', { type: 'checkbox', checked: !!r.scheduleImpact });
  const impacts = h('div', { class: 'rfi-impacts' },
    h('label', { class: 'field check' }, costImpact, h('span', null, 'Cost impact')),
    h('label', { class: 'field check' }, schedImpact, h('span', null, 'Schedule impact')));
  const moreGrid = ui.formGrid([
    { label: 'Discipline', name: 'discipline', value: r.discipline, placeholder: 'Electrical' },
    { label: 'Date raised', name: 'dateRaised', type: 'date', value: r.dateRaised },
    { label: 'Status', name: 'status', type: 'select', value: r.status || 'open', options: STATUSES.map((s) => ({ value: s.id, label: s.label })) },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 2, value: r.notes, span: true },
  ]);
  moreGrid.querySelector('[name="discipline"]')?.setAttribute('list', 'rfi-disc');

  const collect = () => {
    const v = ui.readForm(body);
    return {
      jobId: v.jobId || null,
      clientId: (v.jobId && store.get('jobs', v.jobId)?.clientId) || r.clientId || null,
      subject: v.subject || '', discipline: v.discipline || '', question: v.question || '',
      status: v.status || 'open', dateRaised: v.dateRaised || null, neededBy: v.neededBy || null,
      toName: v.toName || '', answer: v.answer || '', answeredDate: v.answeredDate || null,
      costImpact: costImpact.checked, scheduleImpact: schedImpact.checked,
      notes: v.notes || '', photos: r.photos,
    };
  };
  const persist = (extra = {}) => {
    const patch = { ...collect(), ...extra };
    if (id) return store.update('rfis', id, patch);
    const rec = store.add('rfis', { ...r, ...patch });
    id = rec.id;
    return rec;
  };

  // Answer / Close / Reopen: the next step as the first row, not a second primary in the footer.
  const s = nextStep(r, store);
  const finish = (p) => { Object.assign(r, p); persist(p); ui.toast(s.done, 'success'); sheet.close(); onDraw?.(); };
  // An open RFI: take the answer in a short sheet (today's date filled in), then mark it answered.
  const logAnswer = () => {
    const ans = h('textarea', { class: 'input', rows: 4, placeholder: 'The response from the GC or engineer', 'aria-label': 'Answer' }, body.querySelector('[name=answer]').value);
    const day = h('input', { class: 'input', type: 'date', value: body.querySelector('[name=answeredDate]').value || ui.today(), 'aria-label': 'Answered date' });
    const a = ui.openSheet({
      title: 'Log the answer', subtitle: rfiLabel(r), initialFocus: 'textarea',
      body: h('div', { class: 'stack fd-sheet' }, group(ui, {}, h('label', { class: 'field' }, h('span', null, 'Answer'), ans), h('label', { class: 'field' }, h('span', null, 'Answered date'), day))),
      actions: sheetFoot(ui, () => a, ui.button('Mark answered', { variant: 'primary', icon: 'check', onClick: () => {
        body.querySelector('[name=answer]').value = ans.value;
        body.querySelector('[name=answeredDate]').value = day.value;
        a.close();
        finish(answerPatch(r, { by: store.actorId, at: day.value || null }));
      } })),
    });
  };
  const stepGroup = id && !ctx.readOnly ? ui.listGroup({ className: 'rfi-step', header: `${statusLabel(r.status)}${r.answeredDate ? ` · answered ${ui.fmtDate(r.answeredDate)}` : ''}` },
    ui.listRow({ icon: s.icon, tone: s.tone === 'success' ? 'green' : s.tone === 'info' ? 'blue' : 'gray', title: isOpen(r) ? 'Log the answer' : s.label,
      subtitle: isOpen(r) ? 'Type what they said and mark it answered' : isAnswered(r) ? 'File it: nothing more to do' : null, dataset: { rfiStep: r.status || 'open' },
      onClick: () => (isOpen(r) ? logAnswer() : finish(s.patch())) })) : null;

  const remove = async () => {
    if (!(await ui.confirmDialog('Delete this RFI?', { okLabel: 'Delete' }))) return;
    store.remove('rfis', id); ui.toast('RFI deleted'); sheet.close(); onDraw?.();
  };
  const answerBox = isOpen(r) && !(r.answer || '').trim() ? more(ui, 'Answer', answerGrid) : group(ui, { header: 'Answer' }, answerGrid);

  const body = h('form', { class: 'stack fd-sheet', onSubmit: (e) => e.preventDefault() },
    stepGroup,
    group(ui, {}, ask),
    answerBox,
    group(ui, { header: 'Impact' }, impacts),
    more(ui, 'Discipline, dates, status, notes', moreGrid, discList),
    group(ui, { header: 'Attachments' }, photoStrip({ photos: r.photos, max: 8, label: 'Add photo', toast: ui.toast })),
    id ? ui.listGroup({}, ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print this RFI', onClick: () => { persist(); printOne(ctx, store.get('rfis', id)); } })) : null,
    id && !ctx.readOnly ? dangerRow(ui, 'Delete RFI', remove) : null);

  const sheet = ui.openSheet({
    title: id ? rfiLabel(r) : `New ${rfiNo(r)}`,
    subtitle: r.jobId ? jobLabel(store.get('jobs', r.jobId)) : null,
    detent: 'large',
    body,
    actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(id ? 'Save' : 'Create RFI', { variant: 'primary', icon: 'check', onClick: () => {
      if (!body.reportValidity()) return;
      const wasNew = !id;
      const rec = persist();
      ui.toast(wasNew ? `${rfiNo(rec)} created` : 'Saved', 'success');
      sheet.close();
      onDraw?.();
    } })).filter(Boolean),
  });
}

// ---------- print ----------
function rfiDocHead(ui, co, kind) {
  const { h } = ui;
  return h('header', { class: 'rfi-doc-top' },
    h('div', null, h('div', { class: 'rfi-doc-brand' }, co.name || 'Company'), h('div', { class: 'rfi-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
    h('div', { class: 'rfi-doc-right' }, h('div', { class: 'rfi-doc-kind' }, kind), h('div', null, ui.fmtDate(new Date()))));
}
function runPrint(node, cls) {
  document.body.append(node);
  document.body.classList.add(cls);
  const done = () => { node.remove(); document.body.classList.remove(cls); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}

/** One RFI as a printable form. */
function printOne(ctx, r) {
  const { store, ui } = ctx;
  const { h } = ui;
  if (!r) return;
  const co = store.settings().company || {};
  const job = r.jobId ? store.get('jobs', r.jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const row = (label, value) => h('tr', null, h('th', null, label), h('td', null, value || '—'));
  const node = h('div', { class: 'rfi-print' }, h('article', { class: 'rfi-doc' },
    rfiDocHead(ui, co, 'RFI'),
    h('h1', null, `${rfiNo(r)}${r.subject ? ` — ${r.subject}` : ''}`),
    h('table', { class: 'rfi-meta' }, h('tbody', null,
      row('Job', job ? jobLabel(job) : '—'),
      row('Client', client?.name),
      row('Discipline', r.discipline),
      row('To', r.toName),
      row('Date raised', r.dateRaised ? ui.fmtDate(r.dateRaised) : '—'),
      row('Needed by', r.neededBy ? ui.fmtDate(r.neededBy) : '—'),
      row('Status', statusLabel(r.status)),
      row('Impact', [r.costImpact ? 'Cost' : null, r.scheduleImpact ? 'Schedule' : null].filter(Boolean).join(', ') || 'None noted'))),
    h('h2', null, 'Question'),
    h('p', { class: 'rfi-doc-body' }, r.question || '—'),
    h('h2', null, 'Answer'),
    h('p', { class: 'rfi-doc-body' }, r.answer || '(awaiting response)'),
    r.answeredDate ? h('p', { class: 'rfi-doc-small' }, `Answered ${ui.fmtDate(r.answeredDate)}`) : null,
    r.photos?.length ? [h('h2', null, 'Attachments'), h('div', { class: 'rfi-doc-photos' }, r.photos.map((p) => h('figure', null, h('img', { src: p.dataUrl, alt: '' }), p.caption ? h('figcaption', null, p.caption) : null)))] : null));
  runPrint(node, 'rfi-printing');
}

/** The RFI register: every RFI for the chosen job (or all), lowest number first. */
function printRegister(ctx, { jobId, jobById }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const all = filterRfis(store.list('rfis'), { jobId }).sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  const job = jobId && jobId !== '__none' ? jobById.get(jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const sum = summarize(all);

  const node = h('div', { class: 'rfi-print' }, h('article', { class: 'rfi-doc' },
    rfiDocHead(ui, co, 'RFI register'),
    h('h1', null, 'RFI register'),
    h('p', { class: 'rfi-doc-small' }, [job ? jobLabel(job) : 'All jobs', client?.name, job?.address, `${sum.open} open of ${sum.total}`].filter(Boolean).join(' · ')),
    all.length ? h('table', null,
      h('thead', null, h('tr', null, ['No.', 'Subject', 'Discipline', 'To', 'Raised', 'Needed', 'Status'].map((x) => h('th', null, x)))),
      h('tbody', null, all.map((r) => h('tr', null,
        h('td', null, rfiNo(r)),
        h('td', null, r.subject || '—'),
        h('td', null, r.discipline || '—'),
        h('td', null, r.toName || '—'),
        h('td', null, r.dateRaised ? ui.fmtDate(r.dateRaised) : '—'),
        h('td', null, r.neededBy ? ui.fmtDate(r.neededBy) : '—'),
        h('td', null, statusLabel(r.status)))))) : h('p', null, 'No RFIs logged.')));
  runPrint(node, 'rfi-printing');
}
