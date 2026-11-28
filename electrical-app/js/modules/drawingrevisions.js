// Drawing revision control (#/drawingrevisions): a REGISTER of the construction drawings on a job and
// which revision is current. One row per drawing — number, title, discipline, the rev in force and a
// rev history — with a status (current / superseded / void) and a "mark superseded" action. This is a
// transmittal register, not the heavy drawings/canvas collection. Print a drawing register / transmittal.
// Pure logic: js/lib/drawing-revisions.js.
//   #/drawingrevisions             the register (filtered by job + status)
//   #/drawingrevisions?jobId=:id   the register for one job
import {
  newDrawing, addRevision, markSupersededPatch, markVoidPatch, reinstatePatch,
  isCurrent, latestRev, sortRevHistory, filterDrawings, currentSet, groupByDiscipline,
  summarize, statusLabel, statusTone, disciplineLabel, drawingLabel, DR_STATUSES, DISCIPLINES, MAX_REVISIONS,
} from '../lib/drawing-revisions.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { pickSheet, filterButton, jobItems, grouped } from '../lib/pick-sheet.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/drawingrevisions.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/drawingrevisions.css';
  document.head.append(link);
}

export default {
  id: 'drawingrevisions',
  title: 'Drawing register',
  icon: 'layers',
  group: 'work',
  perm: 'drawings',
  render(root, ctx) {
    loadCss();
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const STATUS_TILE = { current: 'green', superseded: 'orange', void: 'gray' };

/**
 * The register: large title, search, a Job filter (sheet), All / Current / Superseded / Void, then one
 * inset list per discipline. A row is a drawing (number, title, the rev in force); tap it for its
 * sheet, swipe it to supersede or reinstate. Add drawing is the one big action; Print sits in the nav bar.
 */
function listView(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one; "Show all" lifts it here.
  let jobId = query.jobId || jobFocus(store, auth);
  const newJobId = () => (jobId === '__none' ? null : jobId || jobFocus(store, auth) || null);
  let status = 'all';
  let q = '';
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')));
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  const host = h('div', { class: 'dr-list' });
  const subtitle = h('span');
  const filterHost = h('div', { class: 'dr-filters' });
  const segHost = h('div');
  const add = () => editDrawing(ctx, null, { jobId: newJobId(), onDraw: draw });

  const paintFilter = () => {
    const value = jobId === '__none' ? 'Not linked to a job' : jobId ? (jobById.get(jobId)?.number || 'This job') : 'All jobs';
    ui.clear(filterHost).append(filterButton(ui, { label: 'Job', value, dataset: { drFilter: 'job' }, onClick: async () => {
      const id = await pickSheet(ui, { title: 'Show the register for', items: jobItems(jobs, { label: jobLabel }), current: jobId || '', searchPlaceholder: 'Job number, name or street' });
      if (id != null) setJob(id);
    } }));
  };
  const setJob = (id) => { jobId = id; history.replaceState(null, '', '#/drawingrevisions' + (id ? '?jobId=' + id : '')); paintFilter(); draw(); };

  function row(d) {
    const cur = isCurrent(d);
    const job = jobById.get(d.jobId);
    const revs = (d.revHistory || []).length;
    return ui.listRow({
      icon: 'layers', tone: STATUS_TILE[d.status || 'current'] || 'gray',
      title: [d.number, d.title].filter(Boolean).join(' · ') || 'Untitled drawing',
      subtitle: [jobId ? null : job ? job.number : null, revs ? `${revs} rev${revs === 1 ? '' : 's'} logged` : 'No revisions logged'].filter(Boolean).join(' · '),
      multiline: true,
      value: latestRev(d) ? `Rev ${latestRev(d)}` : null,
      badge: cur ? null : ui.badge(statusLabel(d.status), statusTone(d.status)),
      onClick: () => editDrawing(ctx, d.id, { onDraw: draw }), dataset: { drRow: d.id },
      swipe: [
        d.status === 'void' ? null : { label: cur ? 'Supersede' : 'Current', icon: cur ? 'box' : 'check', tone: cur ? 'neutral' : 'success', onClick: () => {
          store.update('drawingRevisions', d.id, cur ? markSupersededPatch() : reinstatePatch());
          ui.toast(cur ? `${d.number || 'Drawing'} marked superseded` : `${d.number || 'Drawing'} marked current`, 'success');
          draw();
        } },
      ],
    });
  }

  function draw() {
    ui.clear(host);
    const all = store.list('drawingRevisions');
    const forJob = filterDrawings(all, { jobId });
    const sum = summarize(forJob);
    const needle = q.trim().toLowerCase();
    let shown = filterDrawings(forJob, { status: status === 'all' ? '' : status });
    if (needle) shown = shown.filter((d) => `${d.number} ${d.title} ${disciplineLabel(d.discipline)} ${d.discipline} ${latestRev(d)} ${jobById.get(d.jobId)?.number || ''}`.toLowerCase().includes(needle));
    subtitle.textContent = sum.total ? `${sum.current} current of ${sum.total}${jobId && jobId !== '__none' ? ` · ${jobById.get(jobId)?.number || ''}` : ''}` : 'The current revision of every construction drawing';

    ui.clear(segHost).append(ui.segmented([
      { id: 'all', label: 'All', count: sum.total },
      { id: 'current', label: 'Current', count: sum.current },
      { id: 'superseded', label: 'Superseded', count: sum.superseded },
      { id: 'void', label: 'Void', count: sum.void },
    ], status, (v) => { status = v; draw(); }, { label: 'Which drawings', className: 'dr-seg' }));

    h(host, null, focusNote(ctx, jobId, () => setJob('')));
    if (!shown.length) {
      host.append(ui.empty({
        icon: needle ? 'search' : 'layers',
        title: all.length ? 'Nothing here' : 'No drawings in the register yet',
        text: needle ? 'Try a drawing number, title or discipline.' : all.length ? 'No drawings match this job and status.' : 'Keep the current revision of every construction drawing straight (number, title, discipline and the rev in force) so the crew builds from the right set. Log each revision as it comes in and print a register for the trailer.',
      }));
      return;
    }
    for (const g of groupByDiscipline(shown)) host.append(ui.listGroup({ header: `${g.label} · ${g.items.length}` }, g.items.map(row)));
    host.append(h('p', { class: 'ios-group-footer dr-hint' }, 'Tap a drawing to log a revision. Swipe it to mark it superseded.'));
  }

  root.append(ui.page({
    title: 'Drawing register', subtitle, className: 'is-reading dr-page',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print register', onClick: () => printRegister(ctx, { jobId, jobById }) })],
    search: ui.searchField({ placeholder: 'Number, title, discipline', label: 'Search the register', onInput: (v) => { q = v; draw(); } }),
  }, filterHost, segHost, host,
  ui.actionBar({ label: 'Add drawing', icon: 'plus', onClick: add, dataset: { primary: 'add-drawing' } })));
  paintFilter();
  draw();
  const offStore = store.on('drawingRevisions', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { offStore(); offFocus(); };
}

/** A drawing's sheet: its details, the revision history as a list, log a revision, then status and delete as rows. */
function editDrawing(ctx, id, { jobId = null, onDraw } = {}) {
  const { store, ui } = ctx;
  const { h } = ui;
  const d = id ? store.get('drawingRevisions', id) : newDrawing({ job: jobId ? store.get('jobs', jobId) : null, by: store.actorId, rev: '', discipline: 'E' });
  if (!d) { ui.toast('That drawing is gone.', 'error'); return; }
  d.revHistory = d.revHistory || [];
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')));
  const discList = h('datalist', { id: 'dr-disciplines' }, DISCIPLINES.map((x) => h('option', { value: x.id }, x.label)));

  const grid = ui.formGrid([
    { label: 'Drawing number', name: 'number', value: d.number, placeholder: 'e.g. E-101' },
    { label: 'Discipline', name: 'discipline', value: d.discipline || 'E', placeholder: 'E' },
    { label: 'Title', name: 'title', value: d.title, placeholder: 'e.g. Second-floor power plan', span: true },
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: d.jobId || '', options: [{ value: '', label: '— none —' }, ...ui.recordOptions(jobs, (j) => jobLabel(j), '— none —').slice(1)] },
    { label: 'Status', name: 'status', type: 'select', value: d.status || 'current', options: DR_STATUSES.map((s) => ({ value: s.id, label: s.label })) },
    { label: 'Notes', name: 'notes', type: 'textarea', value: d.notes, span: true, rows: 2 },
  ]);
  grid.querySelector('[name="discipline"]')?.setAttribute('list', 'dr-disciplines');
  const statusSel = () => grid.querySelector('[name="status"]');

  // --- revision history: newest first, the one in force marked ---
  const revHost = h('div', { class: 'dr-revs' });
  const drawRevs = () => {
    ui.clear(revHost);
    const hist = sortRevHistory(d.revHistory);
    revHost.append(ui.listGroup({ header: `Revision history${hist.length ? ` · ${hist.length}` : ''}`, footer: hist.length ? null : 'No revisions logged yet. Log the first one below.' },
      hist.map((e) => ui.listRow({
        leading: h('span', { class: ['dr-revtag', e.superseded ? 'old' : 'live'], 'aria-hidden': 'true' }, e.rev || '—'),
        title: e.description || (e.superseded ? 'Earlier revision' : 'Revision in force'),
        subtitle: [e.superseded ? null : 'Current', e.date ? ui.fmtDate(e.date) : null, e.receivedFrom || null].filter(Boolean).join(' · ') || null,
        label: `Rev ${e.rev || '—'}${e.superseded ? '' : ', current'}`, dataset: { drRev: e.id },
        accessory: h('button', { type: 'button', class: 'dr-rev-del', title: `Remove rev ${e.rev || ''}`, 'aria-label': `Remove rev ${e.rev || ''}`, onClick: async (ev) => {
          ev.stopPropagation();
          if (!(await ui.confirmDialog(`Remove rev ${e.rev || ''} from the history?`, { title: 'Remove revision', okLabel: 'Remove' }))) return;
          d.revHistory = d.revHistory.filter((x) => x.id !== e.id);
          d.currentRev = latestRev({ ...d, currentRev: '' });
          persist({ revHistory: d.revHistory, currentRev: d.currentRev });
          drawRevs();
        } }, ui.icon('trash', 18)),
      }))));
  };
  drawRevs();

  const revForm = (() => {
    const rev = h('input', { class: 'input', placeholder: 'e.g. 2 or C', 'aria-label': 'New revision', autocomplete: 'off' });
    const date = h('input', { class: 'input', type: 'date', 'aria-label': 'Revision date' });
    const desc = h('input', { class: 'input', placeholder: 'What changed', 'aria-label': 'Revision description' });
    const from = h('input', { class: 'input', placeholder: 'Engineer, architect…', 'aria-label': 'Received from' });
    const field = (label, control, wide) => h('label', { class: ['field', wide ? 'span-2' : null] }, h('span', null, label), control);
    const add = ui.button('Log revision', { icon: 'plus', onClick: () => {
      if (!rev.value.trim()) { ui.toast('Give the revision a number or letter', 'error'); rev.focus(); return; }
      if ((d.revHistory || []).length >= MAX_REVISIONS) { ui.toast(`Up to ${MAX_REVISIONS} revisions`, 'error'); return; }
      const patch = addRevision(d, { rev: rev.value.trim(), date: date.value || null, description: desc.value.trim(), receivedFrom: from.value.trim() });
      Object.assign(d, patch);
      persist(patch);
      // reflect the new current status in the form
      if (statusSel()) statusSel().value = 'current';
      rev.value = ''; date.value = ''; desc.value = ''; from.value = '';
      drawRevs(); drawStatus();
      ui.toast(`Rev ${patch.currentRev} logged`, 'success');
    } });
    return h('section', { class: 'ios-group dr-addrev', 'aria-label': 'Log a revision' },
      h('div', { class: 'ios-group-header' }, h('h2', null, 'Log a revision')),
      h('div', { class: 'dr-addrev-card' },
        h('div', { class: 'form-grid' }, field('Revision', rev), field('Date', date), field('What changed', desc, true), field('Received from', from, true)),
        add));
  })();

  const collect = () => {
    const v = ui.readForm(body);
    return {
      jobId: v.jobId || null,
      clientId: (v.jobId && store.get('jobs', v.jobId)?.clientId) || d.clientId || null,
      number: (v.number || '').slice(0, 80),
      title: (v.title || '').slice(0, 200),
      discipline: (v.discipline || '').slice(0, 40),
      status: v.status || 'current',
      notes: v.notes || '',
      revHistory: d.revHistory,
      currentRev: d.currentRev,
    };
  };
  const persist = (extra = {}) => {
    const patch = { ...collect(), ...extra };
    if (id) return store.update('drawingRevisions', id, patch);
    const rec = store.add('drawingRevisions', { ...d, ...patch });
    id = rec.id;
    return rec;
  };

  // Status changes and delete: rows under the form (they save at once), not more footer buttons.
  const statusHost = h('div');
  const setStatus = (patch, msg) => { Object.assign(d, patch); persist(patch); if (statusSel()) statusSel().value = d.status; ui.toast(msg, 'success'); drawStatus(); onDraw?.(); };
  function drawStatus() {
    ui.clear(statusHost);
    if (!id) return;
    const cur = isCurrent(d);
    statusHost.append(
      ui.listGroup({ header: 'Status' },
        ui.listRow({ icon: cur ? 'box' : 'check', tone: cur ? 'orange' : 'green', title: cur ? 'Mark superseded' : 'Mark current', subtitle: cur ? 'A newer drawing replaces this one' : 'Build from this drawing again',
          chevron: false, dataset: { drAction: cur ? 'supersede' : 'current' }, onClick: () => setStatus(cur ? markSupersededPatch() : reinstatePatch(), cur ? 'Marked superseded' : 'Marked current') }),
        d.status === 'void' ? null : ui.listRow({ icon: 'x', tone: 'gray', title: 'Void', subtitle: 'Withdrawn: leave it off the register', chevron: false, dataset: { drAction: 'void' }, onClick: () => setStatus(markVoidPatch(), 'Marked void') })),
      ui.listGroup({}, ui.listRow({ title: 'Delete drawing', danger: true, onClick: remove })));
  }

  // An existing drawing opens on its history (logging a revision is why people come here); a new one on its details.
  const details = h('section', { class: 'ios-group dr-details', 'aria-label': 'Details' }, id ? h('div', { class: 'ios-group-header' }, h('h2', null, 'Details')) : null, grid, discList);
  const body = h('form', { class: 'stack dr-sheet', onSubmit: (e) => e.preventDefault() },
    id ? [revHost, revForm, details] : [details, revHost, revForm], statusHost);

  async function remove() {
    if (!id) { sheet.close(); return; }
    if (!(await ui.confirmDialog('Delete this drawing from the register?', { okLabel: 'Delete' }))) return;
    store.remove('drawingRevisions', id); ui.toast('Removed'); sheet.close(); onDraw?.();
  }
  drawStatus();

  const sheet = grouped(ui.openSheet({
    title: id ? drawingLabel(d) : 'Add drawing', subtitle: id && latestRev(d) ? `Rev ${latestRev(d)} · ${statusLabel(d.status)}` : null,
    detent: 'large', initialFocus: id ? '.sheet-grabber' : null,
    body,
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }),
      h('span', { class: 'grow' }),
      ui.button(id ? 'Save' : 'Add drawing', { variant: 'primary', icon: 'check', onClick: () => {
        if (!body.reportValidity()) return;
        persist();
        ui.toast('Saved', 'success');
        sheet.close();
        onDraw?.();
      } }),
    ],
    onClose: () => onDraw?.(),
  }));
}

// ---------- print: a drawing register / transmittal ----------
function printRegister(ctx, { jobId, jobById }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const all = filterDrawings(store.list('drawingRevisions'), { jobId });
  const job = jobId && jobId !== '__none' ? jobById.get(jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const sum = summarize(all);
  const current = currentSet(all);
  const groups = groupByDiscipline(current);

  const node = h('div', { class: 'dr-print' }, h('article', { class: 'dr-doc' },
    h('header', { class: 'dr-doc-top' },
      h('div', null, h('div', { class: 'dr-doc-brand' }, co.name || 'Company'), h('div', { class: 'dr-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'dr-doc-right' }, h('div', { class: 'dr-doc-kind' }, 'Drawing register'), h('div', null, ui.fmtDate(new Date())))),
    h('h1', null, 'Current drawing register'),
    h('p', { class: 'dr-doc-small' }, [job ? jobLabel(job) : 'All jobs', client?.name, job?.address, `${sum.current} current of ${sum.total}`].filter(Boolean).join(' · ')),
    groups.length ? groups.map((g) => [
      h('h2', null, g.label),
      h('table', null,
        h('thead', null, h('tr', null, ['Number', 'Title', 'Rev', 'Date', 'Received from'].map((x) => h('th', null, x)))),
        h('tbody', null, g.items.map((d) => {
          const live = sortRevHistory(d.revHistory).find((e) => !e.superseded) || sortRevHistory(d.revHistory)[0] || {};
          return h('tr', null,
            h('td', null, d.number || '—'),
            h('td', null, d.title || '—'),
            h('td', { class: 'dr-c' }, latestRev(d) || '—'),
            h('td', null, live.date ? ui.fmtDate(live.date) : '—'),
            h('td', null, live.receivedFrom || '—'));
        })))]) : h('p', null, 'No current drawings in the register.'),
    sum.superseded || sum.void ? h('p', { class: 'dr-doc-small dr-doc-note' }, `${sum.superseded} superseded and ${sum.void} void drawing(s) are not listed above.`) : null));

  document.body.append(node);
  document.body.classList.add('dr-printing');
  const done = () => { node.remove(); document.body.classList.remove('dr-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
