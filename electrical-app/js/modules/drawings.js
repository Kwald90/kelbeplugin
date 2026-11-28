// Plans & drawings: the gallery (S01) and the canvas editor (S02–S10).
// A drawing may hold rooms[] (walls, doors, counters) for auto-place and the
// code check; older drawings without it open fine (normalizeDrawing adds it).
// A multi-page PDF imports as a plan set: one drawing per sheet, each with
// planSet { id, name, page, label, pageCount } (js/lib/plansets.js). The gallery
// shows a set as one card that opens up to its sheets; single drawings are unchanged.
// Each customer gets their own set (planSet.customer, id cust-<clientId>): "Drawings" on a
// client or job opens it, or makes its first sheet (#/drawings/customer?clientId=…&jobId=…).
// Cards say who edited last and when (editedBy/editedAt, stamped by canvas/collab.js).
import { openEditor } from '../canvas/editor.js';
import { uid } from '../store.js';
import {
  DEFAULT_LAYERS, groupDrawings, makePlanSet, sheetRecord, sheetLabel, hasOwnScale, renameSheet,
  customerSetId, customerSheets, sheetToOpen, customerSheetRecord,
} from '../lib/plansets.js';
import { firstName } from '../lib/drawing-collab.js';
import { isPdf, openPdf, pickPages, importPages, chooseDialog } from '../canvas/plansets-ui.js';
import { jobFocus, onJobFocus, rankJobs, noteJobUse } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { pickSheet, filterButton, jobItems, grouped } from '../lib/pick-sheet.js';

const PAPER_LABEL = { none: 'Blank', dots: 'Dots', grid: 'Grid', iso: 'Isometric' };
/** What the gallery doesn't need from a drawing: copying every sheet's underlay would cost megabytes per card. */
const GALLERY_OMIT = ['underlay', 'strokes', 'texts', 'codeOptions', 'placement', 'view', 'history', 'tombstones'];
const UPLOAD_SET_ICON = '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M4 14v4a2 2 0 002 2h12a2 2 0 002-2v-4"/><path d="M7 20h10" opacity=".5"/>';

function createDrawing(store, jobId) {
  const job = jobId && store.get('jobs', jobId);
  const n = store.count('drawings', (d) => (jobId ? d.jobId === jobId : true)) + 1;
  return store.add('drawings', {
    name: job ? `${job.title} — plan ${n}` : `Untitled plan ${n}`,
    jobId: job ? job.id : null, clientId: job?.clientId || null, paper: 'grid', scale: 24,
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    strokes: [], objects: [], texts: [], rooms: [], underlay: null, view: null, thumb: null, tombstones: {}, history: [],
  });
}

/**
 * Open a customer's drawing set, making its first sheet when there is none yet.
 * From a job: the job's client's set (a job without a client gets its own set).
 * @returns {string|null} the drawing id to open
 */
export function openCustomerSet(store, { clientId = null, jobId = null } = {}) {
  const job = jobId ? store.get('jobs', jobId) : null;
  const cid = clientId || job?.clientId || null;
  const setId = customerSetId({ clientId: cid, jobId: job?.id || null });
  if (!setId) return null;
  const sheets = customerSheets(store.list('drawings', (d) => d.planSet?.id === setId, { omit: GALLERY_OMIT }), setId);
  // from a job, prefer a sheet already on that job
  const pick = (job && sheetToOpen(sheets.filter((d) => d.jobId === job.id))) || sheetToOpen(sheets);
  if (pick) return pick.id;
  const client = cid ? store.get('clients', cid) : null;
  const name = client?.name || job?.title || 'Customer';
  const rec = store.add('drawings', customerSheetRecord({ setId, name, clientId: cid, jobId: job?.id || null, page: 1, layers: DEFAULT_LAYERS.map((l) => ({ ...l })) }));
  return rec.id;
}

/** "Edited by Jackson · Oct 19, 2:14 pm", or the plain date for drawings from before tracking. */
export function lastEdited(ui, d) {
  if (d?.editedBy?.name && d.editedAt) return `Edited by ${firstName(d.editedBy.name)} · ${ui.fmtDateTime(d.editedAt)}`;
  return `Edited ${ui.fmtDate(d?.updatedAt)}`;
}

/**
 * The gallery (#/drawings): large title, search, a Job filter (a sheet, not a <select>), then the
 * drawings as thumbnails grouped by job, like iOS Files in icon view. A plan set is one stacked card.
 * New drawing is the one big action at the bottom; Import plan set (PDF) sits beside it.
 */
function gallery(root, ctx) {
  const { store, ui, nav, query, auth } = ctx;
  const { h, icon } = ui;
  let q = '';
  const clientFilter = query.clientId || '';
  // "Working on" a job: the gallery opens on it (a client's link shows that client instead).
  const focus = () => jobFocus(store, auth);
  let jobFilter = query.jobId || (clientFilter ? '' : focus());
  // New sheets go to the job on screen, else the focused job.
  const newJob = () => (jobFilter === '__none' ? '' : jobFilter || focus());
  const jobs = rankJobs(store.list('jobs'), { focus: focus() });
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const grid = h('div', { class: 'dw-body' });
  const expanded = new Set(query.set ? [query.set] : []);
  let all = [];
  const reload = () => { all = store.list('drawings', null, { omit: GALLERY_OMIT }); };
  const jobText = (j) => `${j.number} · ${j.title}`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const filterHost = h('div', { class: 'dw-filters' });
  const paintFilter = () => {
    const value = jobFilter === '__none' ? 'Not linked to a job' : jobFilter ? (jobById.get(jobFilter)?.number || 'This job') : 'All jobs';
    const client = clientFilter ? store.get('clients', clientFilter) : null;
    ui.clear(filterHost);
    h(filterHost, null,
      filterButton(ui, { label: 'Job', value, dataset: { dwFilter: 'job' }, onClick: pickJobFilter }),
      client ? h('span', { class: 'dw-filter-note' }, icon('users', 14), h('span', null, client.name)) : null);
  };
  async function pickJobFilter() {
    const id = await pickSheet(ui, { title: 'Show drawings for', items: jobItems(jobs, { label: jobText }), current: jobFilter || '', searchPlaceholder: 'Job number, name or street' });
    if (id == null) return;
    if (id && id !== '__none') noteJobUse(id);
    setFilter(id);
  }

  const newDrawing = () => nav('#/drawings/new' + (newJob() ? '?jobId=' + newJob() : '?jobId='));
  const setFilter = (id) => { jobFilter = id; history.replaceState(null, '', '#/drawings' + (id ? '?jobId=' + id : '')); paintFilter(); draw(); };
  const thumbOf = (d, emptyIcon = 'pen') => (d.thumb ? h('img', { src: d.thumb, alt: '', loading: 'lazy' }) : h('span', { class: 'dw-thumb-empty' }, icon(emptyIcon, 28)));
  const countSymbols = (list) => list.reduce((a, d) => a + (d.objects || []).length, 0);

  function card(d) {
    const job = d.jobId && jobById.get(d.jobId);
    const symbols = (d.objects || []).length;
    const rooms = (d.rooms || []).length;
    const layers = (d.layers || []).length;
    return h('a', { class: 'dw-card', href: '#/drawings/' + d.id, 'aria-label': `Open ${d.name}` },
      h('div', { class: ['dw-thumb', `paper-${d.paper || 'grid'}`] },
        thumbOf(d),
        Number(d.underlayW) > 0 ? h('span', { class: 'dw-flag' }, icon('image', 14), 'Plan') : null),
      h('div', { class: 'dw-meta' },
        h('div', { class: 'dw-name' }, d.name || 'Untitled'),
        h('div', { class: 'dw-edited' }, [job ? `${job.number} · ` : '', lastEdited(ui, d)].join('')),
        h('div', { class: 'dw-facts' }, [PAPER_LABEL[d.paper] || 'Grid', symbols ? plural(symbols, 'symbol') : null, rooms ? plural(rooms, 'room') : null, layers > 1 ? `${layers} layers` : null].filter(Boolean).join(' · '))));
  }

  function sheetCard(d) {
    const symbols = (d.objects || []).length;
    return h('a', { class: 'dw-card dw-sheet', href: '#/drawings/' + d.id, 'aria-label': `Open ${d.name}` },
      h('div', { class: ['dw-thumb', `paper-${d.paper || 'grid'}`] }, thumbOf(d, 'image')),
      h('div', { class: 'dw-meta' },
        h('div', { class: 'dw-name' }, sheetLabel(d.planSet)),
        h('div', { class: 'dw-facts' }, [d.planSet?.label && !d.planSet.customer ? `p.${d.planSet.page}` : null, hasOwnScale(d) ? 'Scale set' : 'No scale yet', symbols ? plural(symbols, 'symbol') : null].filter(Boolean).join(' · ')),
        d.editedBy ? h('div', { class: 'dw-edited' }, lastEdited(ui, d)) : null));
  }

  /** A plan set: one card (first sheet's thumbnail, sheet count) that opens up to its sheets. */
  function setCard(g) {
    const first = g.sheets[0];
    const job = first.jobId && jobById.get(first.jobId);
    const open = expanded.has(g.id);
    const symbols = countSymbols(g.sheets);
    const scaled = g.sheets.filter(hasOwnScale).length;
    const latest = [...g.sheets].sort((a, b) => String(b.editedAt || b.updatedAt || '').localeCompare(String(a.editedAt || a.updatedAt || '')))[0];
    const customer = Boolean(first.planSet?.customer);
    const toggle = h('button', { type: 'button', class: 'dw-set-toggle', 'aria-expanded': String(open), onClick: () => { if (open) expanded.delete(g.id); else expanded.add(g.id); draw(); } },
      h('span', null, open ? 'Hide sheets' : `Show ${g.sheets.length} sheets`), icon(open ? 'chevron-up' : 'chevron-down', 16));
    const out = [h('div', { class: ['dw-card', 'dw-set', open ? 'open' : null], dataset: { set: g.id } },
      h('a', { class: 'dw-set-open', href: '#/drawings/' + first.id, 'aria-label': `Open ${g.name} at ${sheetLabel(first.planSet)}` },
        h('div', { class: ['dw-thumb', 'dw-thumb-set', `paper-${first.paper || 'grid'}`] },
          thumbOf(first, 'image'),
          h('span', { class: 'dw-flag' }, icon('layers', 14), `${customer ? 'Customer set' : 'Plan set'} · ${g.sheets.length} sheets`)),
        h('div', { class: 'dw-meta' },
          h('div', { class: 'dw-name' }, g.name),
          h('div', { class: 'dw-edited' }, [job ? `${job.number} · ` : '', lastEdited(ui, latest)].join('')),
          h('div', { class: 'dw-facts' }, [`${sheetLabel(first.planSet)} – ${sheetLabel(g.sheets[g.sheets.length - 1].planSet)}`, symbols ? plural(symbols, 'symbol') : null,
            scaled === g.sheets.length ? 'All scaled' : `${scaled}/${g.sheets.length} scaled`].filter(Boolean).join(' · ')))),
      h('div', { class: 'dw-set-actions' },
        toggle,
        h('button', { type: 'button', class: 'dw-set-more', title: `Options for ${g.name}`, 'aria-label': `Options for ${g.name}`, onClick: () => setMenu(g) }, icon('more', 20))))];
    if (open) out.push(h('div', { class: 'dw-set-sheets', role: 'group', 'aria-label': `Sheets in ${g.name}` }, g.sheets.map(sheetCard)));
    return out;
  }

  function setMenu(g) {
    const act = (fn) => () => { s.close(); fn(); };
    const s = grouped(ui.openSheet({
      title: g.name, subtitle: `${g.sheets.length} sheets`,
      body: h('div', { class: 'dw-menu' },
        ui.listGroup({},
          ui.listRow({ icon: 'pen', tone: 'orange', title: 'Open the first sheet', subtitle: sheetLabel(g.sheets[0].planSet), onClick: act(() => nav('#/drawings/' + g.sheets[0].id)) }),
          ui.listRow({ icon: 'edit', tone: 'blue', title: 'Rename set', subtitle: 'Sheet names follow', onClick: act(() => renameSet(g)) })),
        ui.listGroup({ footer: 'Delete every sheet, or just one.' }, ui.listRow({ title: 'Delete…', danger: true, onClick: act(() => deleteSet(g)) }))),
    }));
  }

  async function renameSet(g) {
    const name = (await ui.promptDialog('Plan set name', { title: 'Rename plan set', value: g.name, okLabel: 'Rename' }))?.trim();
    if (!name || name === g.name) return;
    for (const d of g.sheets) {
      store.update('drawings', d.id, { name: renameSheet(d.name, g.name, name), planSet: { ...d.planSet, name } }, { summary: `Plan set renamed to ${name}`.slice(0, 80) });
    }
    ui.toast('Plan set renamed', 'success');
    reload(); draw();
  }

  async function deleteSet(g) {
    const pick = await chooseDialog(ui, {
      title: `Delete from ${g.name}`,
      message: `${g.name} has ${g.sheets.length} sheets. Delete every sheet, or pick one? This can't be undone.`,
      choices: [{ id: 'one', label: 'Pick one sheet' }, { id: 'all', label: `Delete all ${g.sheets.length} sheets`, variant: 'danger solid' }],
    });
    if (pick === 'all') {
      for (const d of g.sheets) store.remove('drawings', d.id);
      ui.toast(`Deleted ${g.sheets.length} sheets`);
    } else if (pick === 'one') {
      const sheetId = await new Promise((resolve) => {
        let chosen = null;
        const s = grouped(ui.openSheet({
          title: 'Delete which sheet?', subtitle: g.name,
          body: ui.listGroup({}, g.sheets.map((d) => ui.listRow({
            leading: h('span', { class: 'cv-sheet-thumb' }, d.thumb ? h('img', { src: d.thumb, alt: '', loading: 'lazy' }) : icon('image', 20)),
            title: sheetLabel(d.planSet), subtitle: d.name, chevron: false, onClick: () => { chosen = d.id; s.close(); },
          }))),
          onClose: () => resolve(chosen),
        }));
      });
      const d = sheetId && g.sheets.find((x) => x.id === sheetId);
      if (!d || !(await ui.confirmDialog(`Delete "${d.name}"? The other ${g.sheets.length - 1} sheets stay. This can't be undone.`, { okLabel: 'Delete sheet' }))) return;
      store.remove('drawings', d.id);
      ui.toast('Sheet deleted');
    } else return;
    reload(); draw();
  }

  /** Import a PDF as a plan set: one drawing per selected page, for the job picked here. */
  async function importPlanSet(given) {
    const file = given instanceof Blob ? given : await ui.pickFile('application/pdf,.pdf');
    if (!file) return;
    if (!isPdf(file)) { ui.toast('Pick a PDF of the plans', 'error'); return; }
    let doc = null;
    try {
      ui.toast('Reading PDF…', 'info', 1400);
      doc = await openPdf(file);
      const preset = newJob();
      const jobPick = h('select', { name: 'jobId', 'aria-label': 'Job for these sheets' },
        ui.recordOptions(jobs, (j) => `${j.number} · ${j.title}`, 'Not linked to a job').map((o) => h('option', { value: o.value, selected: o.value === preset }, o.label)));
      const pages = doc.numPages > 1
        ? await pickPages(ui, doc, { title: `Import plan set · ${doc.name}`, extra: h('label', { class: 'field pp-job' }, h('span', null, 'Job'), jobPick) })
        : [1];
      if (!pages?.length) return;
      const setId = uid();
      const base = { jobId: jobPick.value || null, paper: 'grid' };
      let firstId = null;
      const res = await importPages(ui, doc, pages, async (r) => {
        const ps = makePlanSet({ id: setId, name: doc.name, page: r.page, label: r.label, pageCount: doc.numPages, pxPerPt: r.pxPerPt });
        const rec = sheetRecord(base, ps, r);
        if (doc.numPages === 1) rec.name = doc.name;
        const added = store.add('drawings', rec);
        firstId ||= added.id;
      });
      if (!res.done.length) return;
      if (base.jobId && jobFilter !== base.jobId) { jobFilter = base.jobId; history.replaceState(null, '', '#/drawings?jobId=' + base.jobId); paintFilter(); }
      expanded.add(setId);
      reload(); draw();
      if (res.done.length === 1) { nav('#/drawings/' + firstId); return; }
      if (!res.failed.length && !res.cancelled) ui.toast(`Imported ${res.done.length} sheets from ${doc.name}`, 'success', 4000);
      grid.querySelector(`[data-set="${CSS.escape(setId)}"]`)?.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      ui.toast(err?.message || 'Could not import that PDF', 'error', 4000);
    } finally {
      doc?.close();
    }
  }

  const noteHost = h('div');
  const subtitle = h('span');
  function draw() {
    ui.clear(grid);
    ui.clear(noteHost).append(focusNote(ctx, jobFilter, () => setFilter('')) || '');
    const needle = q.trim().toLowerCase();
    let rows = all;
    if (clientFilter) {
      const clientJobs = new Set(jobs.filter((j) => j.clientId === clientFilter).map((j) => j.id));
      rows = rows.filter((d) => d.clientId === clientFilter || (d.jobId && clientJobs.has(d.jobId)));
    }
    if (jobFilter === '__none') rows = rows.filter((d) => !d.jobId);
    else if (jobFilter) rows = rows.filter((d) => d.jobId === jobFilter);
    const scoped = rows.length;
    if (needle) rows = rows.filter((d) => `${d.name} ${d.planSet?.name || ''} ${jobById.get(d.jobId)?.title || ''} ${jobById.get(d.jobId)?.number || ''}`.toLowerCase().includes(needle));
    rows = [...rows].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    subtitle.textContent = scoped ? plural(scoped, 'drawing') : 'Sketch a layout, or import the plans';

    // One set per customer: open it (or start it) from here when a job or customer is on screen.
    const forJob = jobFilter && jobFilter !== '__none' ? jobById.get(jobFilter) : null;
    const custClient = clientFilter ? store.get('clients', clientFilter) : forJob?.clientId ? store.get('clients', forJob.clientId) : null;
    if ((custClient || forJob) && !needle) {
      grid.append(ui.listGroup({ className: 'dw-customer' }, ui.listRow({
        icon: 'users', tone: 'blue', title: `${custClient?.name || forJob.title}'s drawings`, subtitle: 'One set per customer: open it, or start it',
        dataset: { dwCustomer: custClient?.id || forJob.id },
        onClick: () => { const to = openCustomerSet(store, { clientId: custClient?.id || null, jobId: forJob?.id || null }); if (to) nav('#/drawings/' + to); },
      })));
    }

    if (!rows.length && (needle || jobFilter)) {
      grid.append(ui.empty({ icon: 'search', title: 'No drawings match', text: needle ? 'Try a drawing name, plan set or job number.' : 'Nothing here yet. Start a drawing for it, or show every job.',
        action: !needle ? ui.button('Show all jobs', { onClick: () => setFilter('') }) : null }));
      return;
    }
    if (!rows.length) {
      grid.append(ui.empty({ icon: 'pen', title: 'No drawings yet', text: 'Sketch a layout, or import the plans (a PDF set becomes one drawing per sheet) and mark them up with receptacles, switches, lights and wiring.',
        action: ui.button('Import plan set (PDF)', { icon: 'upload', onClick: () => importPlanSet() }) }));
      return;
    }
    // group by job, like projects in a sketchbook gallery; within a job, a plan set is one card
    const groups = new Map();
    for (const d of rows) {
      const k = d.jobId && jobById.has(d.jobId) ? d.jobId : '';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(d);
    }
    for (const [k, list] of groups) {
      const job = jobById.get(k);
      const entries = groupDrawings(list);
      grid.append(h('section', { class: 'dw-group', 'aria-label': job ? jobText(job) : 'Not linked to a job' },
        h('div', { class: 'dw-group-head' },
          h('h2', null, job ? jobText(job) : 'Not linked to a job', h('span', { class: 'dw-group-count' }, ` ${list.length}`)),
          job ? h('a', { class: 'dw-group-link', href: '#/jobs/' + job.id, 'aria-label': `Open job ${job.number}` }, 'Job', icon('chevron-right', 16)) : null),
        h('div', { class: 'dw-grid' }, entries.map((e) => (e.kind === 'set' ? setCard(e) : card(e.drawing))))));
    }
  }

  root.append(ui.page({
    title: 'Plans & drawings', subtitle, className: 'dw-page',
    search: ui.searchField({ placeholder: 'Drawings, plan sets, jobs', label: 'Search drawings', onInput: (v) => { q = v; draw(); } }),
  },
  filterHost,
  noteHost,
  grid,
  ui.actionBar({ label: 'New drawing', icon: 'plus', onClick: newDrawing, dataset: { primary: 'new-drawing' } },
    { label: 'Import', icon: UPLOAD_SET_ICON, title: 'Import plan set (PDF)', onClick: () => importPlanSet(), dataset: { dwImport: '1' } })));
  reload();
  paintFilter();
  draw();
  // exposed for tests
  globalThis.kelbeDrawings = { importFile: (file) => importPlanSet(file) };
  // another device's sync can add or change sheets while the gallery is open
  const off = store.on('drawings', (e) => { if (e.remote) { reload(); draw(); } });
  const offFocus = onJobFocus((id) => setFilter(id));
  return () => { off(); offFocus(); if (globalThis.kelbeDrawings) delete globalThis.kelbeDrawings; };
}

export default {
  id: 'drawings',
  title: 'Plans & drawings',
  icon: 'pen',
  group: 'work',
  perm: 'drawings',
  render(root, ctx) {
    const [sub] = ctx.params;
    if (!sub) return gallery(root, ctx);
    if (sub === 'new') {
      // "+ Draw" with no job given files the new drawing under the focused job; ?jobId= (empty) means none.
      const jobId = 'jobId' in ctx.query ? ctx.query.jobId : jobFocus(ctx.store, ctx.auth);
      const d = createDrawing(ctx.store, jobId);
      location.replace('#/drawings/' + d.id);
      return;
    }
    if (sub === 'customer') {
      const to = openCustomerSet(ctx.store, { clientId: ctx.query.clientId || null, jobId: ctx.query.jobId || (ctx.query.clientId ? null : jobFocus(ctx.store, ctx.auth)) || null });
      location.replace(to ? '#/drawings/' + to : '#/drawings');
      return;
    }
    return openEditor(root, ctx, sub);
  },
};
