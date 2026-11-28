// Punch list / deficiencies (#/punchlist): the end-of-job snag list. Deficiencies on a job with an
// area, description, trade, severity and open/closed status, assigned to an employee, due by a date,
// with before/after photos. Mark an item resolved (with an optional photo) and print a punch report
// grouped by area. Pure logic: js/lib/punchlist.js.
//   #/punchlist              the list (the job row on top picks the job)
//   #/punchlist?jobId=:id    the list for one job
// Flow (docs/ux/flow-guide.md): the job row, a status card with what is left, Open / Closed / All,
// the items grouped by area as rows (swipe to resolve), "Add item" in the action bar, edits in a sheet.
import { newPunchItem, resolvePatch, reopenPatch, isOpen, isOverdue, filterItems, sortItems, groupByArea, summarize, severityLabel, punchLabel, SEVERITIES, TRADES } from '../lib/punchlist.js';
import { photoStrip } from '../lib/safety-capture.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/punchlist.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/punchlist.css';
  document.head.append(link);
}

export default {
  id: 'punchlist',
  title: 'Punch list',
  icon: 'list',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const severityTone = { high: 'danger', medium: 'warning', low: 'neutral' };
const severityTile = { high: 'red', medium: 'orange', low: 'gray' };

function listView(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one; the job row changes it.
  let jobId = query.jobId || jobFocus(store, auth);
  const newJobId = () => (jobId === '__none' ? null : jobId || jobFocus(store, auth) || null);
  let status = 'open';
  let q = '';
  const empName = (id) => (id ? store.get('employees', id)?.name || '' : '');
  const body = h('div', { class: 'pl-list' });
  const setJob = (id) => { jobId = id; history.replaceState(null, '', '#/punchlist' + (id ? '?jobId=' + id : '')); draw(); };
  const add = () => editItem(ctx, null, { jobId: newJobId(), onDraw: draw });
  const toggle = (it) => {
    const extra = isOpen(it) ? resolvePatch(it, { by: store.actorId }) : reopenPatch();
    store.update('punchItems', it.id, extra);
    ui.toast(isOpen(it) ? `Resolved: ${punchLabel(it)}` : `Reopened: ${punchLabel(it)}`, 'success');
    draw();
  };

  function draw() {
    ui.clear(body);
    const today = ui.today();
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const all = store.list('punchItems');
    const forJob = filterItems(all, { jobId });
    const needle = q.trim().toLowerCase();
    const shown = sortItems(filterItems(forJob, { status: status === 'all' ? '' : status }))
      .filter((it) => matches(needle, it.description, it.area, it.trade, it.notes, empName(it.assigneeId), jobLabel(jobs.get(it.jobId))));
    const sum = summarize(forJob, today);

    body.append(jobScope(ctx, { jobId, onPick: setJob }));
    body.append(ui.statusCard({
      tone: !sum.total ? 'neutral' : !sum.open ? 'success' : sum.high || sum.overdue ? 'warning' : 'info', icon: 'list',
      eyebrow: 'Punch list',
      title: !sum.total ? 'Nothing logged yet' : sum.open ? `${sum.open} open item${sum.open === 1 ? '' : 's'}` : 'The list is clear',
      meta: sum.total ? [`${sum.high} high severity`, `${sum.overdue} overdue`, `${sum.closed} resolved`].join(' · ') : 'Walk the job and add each deficiency with its area and a photo.',
      dataset: { plOpen: String(sum.open) },
    }));
    body.append(ui.segmented([{ id: 'open', label: 'Open', count: sum.open }, { id: 'closed', label: 'Closed', count: sum.closed }, { id: 'all', label: 'All', count: sum.total }],
      status, (v) => { status = v; draw(); }, { label: 'Which items', className: 'fd-seg' }));

    if (!shown.length) {
      body.append(ui.empty({
        icon: 'list',
        title: needle ? 'No items match' : all.length ? (status === 'open' ? 'Nothing open' : 'Nothing here') : 'No punch items yet',
        text: needle ? 'Try an area, a trade or a word from the description.' : all.length ? 'No deficiencies match this job and status.' : 'Log the snags and deficiencies to fix before handover: area, trade, severity and a photo. Then work the list down and print it for the client.',
        action: needle || ctx.readOnly ? null : ui.button('Add item', { variant: 'primary', icon: 'plus', onClick: add }),
      }));
      return;
    }
    const showJob = !jobId || jobId === '__none';
    for (const g of groupByArea(shown)) {
      body.append(ui.listGroup({ header: `${g.area} · ${g.items.length}`, className: 'fd-list' }, g.items.map((it) => {
        const open = isOpen(it);
        const late = open && isOverdue(it, today);
        return ui.listRow({
          icon: open ? 'alert' : 'check', tone: open ? severityTile[it.severity] || 'gray' : 'green',
          title: punchLabel(it),
          subtitle: [showJob ? jobs.get(it.jobId)?.number : null, it.trade, empName(it.assigneeId), it.dueDate ? `${late ? 'overdue · ' : 'due '}${dayLabel(ui, it.dueDate)}` : null, !open ? 'resolved' : null].filter(Boolean).join(' · ') || 'No details yet',
          badge: open && it.severity !== 'low' ? ui.badge(severityLabel(it.severity), severityTone[it.severity] || 'neutral') : null,
          onClick: () => editItem(ctx, it.id, { onDraw: draw }), dataset: { punch: it.id, status: open ? 'open' : 'closed' },
          swipe: ctx.readOnly ? [] : [open ? { label: 'Resolve', icon: 'check', tone: 'success', onClick: () => toggle(it) } : { label: 'Reopen', icon: 'undo', tone: 'neutral', onClick: () => toggle(it) }],
        });
      })));
    }
    if (!ctx.readOnly) body.append(h('p', { class: 'ios-group-footer fd-hint-row' }, 'Tip: swipe an item left to resolve it.'));
  }

  root.append(ui.page({
    title: 'Punch list',
    className: 'is-reading pl-page',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print punch report', onClick: () => printReport(ctx, { jobId, jobById: new Map(store.list('jobs').map((j) => [j.id, j])) }) })],
    search: ui.searchField({ placeholder: 'Area, deficiency, trade', label: 'Search punch items', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'Add item', icon: 'plus', onClick: add, dataset: { primary: 'add-punch' } })));
  draw();
  const offStore = store.on('punchItems', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { offStore(); offFocus(); };
}

function editItem(ctx, id, { jobId = null, onDraw } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const it = id ? store.get('punchItems', id) : newPunchItem({ job: jobId ? store.get('jobs', jobId) : null, by: store.actorId, date: ui.today() });
  if (!it) { ui.toast('That item is gone.', 'error'); return; }
  it.photos = it.photos || [];
  // A new item keeps the last area and trade typed on this device: walking a floor, they repeat.
  if (!id) { try { it.area = it.area || localStorage.getItem('ft.punch.area') || ''; it.trade = it.trade || localStorage.getItem('ft.punch.trade') || 'Electrical'; } catch { it.trade = it.trade || 'Electrical'; } }
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')), { focus: jobFocus(store, auth) });
  const employees = store.list('employees').filter((e) => e.active !== false || e.id === it.assigneeId).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const tradeList = h('datalist', { id: 'pl-trades' }, TRADES.map((t) => h('option', { value: t })));
  let severity = it.severity || 'medium';

  const main = ui.formGrid([
    { label: 'What is wrong', name: 'description', type: 'textarea', rows: 3, value: it.description, span: true, placeholder: 'What is wrong and what fixing it needs' },
    { label: 'Area / location', name: 'area', value: it.area, placeholder: 'e.g. Level 2, Room 214' },
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: it.jobId || '', options: [{ value: '', label: '— none —' }, ...jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))] },
  ]);
  const sevPick = choice(ui, SEVERITIES.slice().reverse().map((s) => [s.id, s.label, s.id === 'high' ? 'danger' : s.id === 'medium' ? 'accent' : 'neutral']), severity, (v) => { severity = v; }, { label: 'Severity', className: 'pl-sev' });
  const details = ui.formGrid([
    { label: 'Trade', name: 'trade', value: it.trade, placeholder: 'Electrical' },
    { label: 'Assigned to', name: 'assigneeId', type: 'select', rank: 'employees', value: it.assigneeId || '', options: [{ value: '', label: '— nobody —' }, ...employees.map((e) => ({ value: e.id, label: e.name || 'Employee' }))] },
    { label: 'Due date', name: 'dueDate', type: 'date', value: it.dueDate },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 2, value: it.notes, span: true },
  ]);
  details.querySelector('[name="trade"]')?.setAttribute('list', 'pl-trades');
  const detailsBox = more(ui, 'Trade, assignee, due date, notes', details, tradeList);
  if (it.assigneeId || it.dueDate || (it.notes || '').trim()) detailsBox.open = true;

  const collect = () => {
    const v = ui.readForm(body);
    return {
      jobId: v.jobId || null,
      clientId: (v.jobId && store.get('jobs', v.jobId)?.clientId) || it.clientId || null,
      area: v.area || '', trade: v.trade || '', severity: severity || 'medium',
      assigneeId: v.assigneeId || null, dueDate: v.dueDate || null,
      description: v.description || '', notes: v.notes || '', photos: it.photos,
    };
  };
  const persist = (extra = {}) => {
    const patch = { ...collect(), ...extra };
    try { if (patch.area) localStorage.setItem('ft.punch.area', patch.area); if (patch.trade) localStorage.setItem('ft.punch.trade', patch.trade); } catch { /* storage blocked */ }
    if (id) return store.update('punchItems', id, patch);
    const rec = store.add('punchItems', { ...it, ...patch });
    id = rec.id;
    return rec;
  };

  // Resolve or reopen: a row at the top of the sheet, not a second primary in the footer.
  const resolvedBy = it.resolvedBy ? store.get('employees', it.resolvedBy)?.name : null;
  const statusGroup = id && !ctx.readOnly ? ui.listGroup({ className: 'pl-status', header: isOpen(it) ? 'Open' : `Resolved${it.resolvedAt ? ` ${ui.fmtDate(it.resolvedAt)}` : ''}${resolvedBy ? ` · ${resolvedBy}` : ''}` },
    ui.listRow(isOpen(it)
      ? { icon: 'check', tone: 'green', title: 'Mark resolved', subtitle: 'Add an after photo below first if you have one', dataset: { plResolve: '1' }, onClick: () => { if (!body.reportValidity()) return; const p = resolvePatch(it, { by: store.actorId }); Object.assign(it, p); persist(p); ui.toast('Marked resolved', 'success'); sheet.close(); onDraw?.(); } }
      : { icon: 'undo', tone: 'gray', title: 'Reopen', dataset: { plResolve: '0' }, onClick: () => { const p = reopenPatch(); Object.assign(it, p); persist(p); ui.toast('Reopened', 'success'); sheet.close(); onDraw?.(); } })) : null;

  const remove = async () => {
    if (!(await ui.confirmDialog('Delete this punch item?', { okLabel: 'Delete' }))) return;
    store.remove('punchItems', id); ui.toast('Item deleted'); sheet.close(); onDraw?.();
  };

  const body = h('form', { class: 'stack fd-sheet', onSubmit: (e) => e.preventDefault() },
    statusGroup,
    group(ui, {}, main),
    group(ui, { header: 'Severity' }, sevPick),
    detailsBox,
    group(ui, { header: 'Photos', footer: 'Before and after.' }, photoStrip({ photos: it.photos, max: 8, label: 'Add photo', toast: ui.toast })),
    id && !ctx.readOnly ? dangerRow(ui, 'Delete item', remove) : null);

  const sheet = ui.openSheet({
    title: id ? 'Punch item' : 'New punch item',
    subtitle: it.jobId ? jobLabel(store.get('jobs', it.jobId)) : null,
    detent: 'large',
    body,
    actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(id ? 'Save' : 'Add item', { variant: 'primary', icon: 'check', onClick: () => {
      if (!body.reportValidity()) return;
      const wasNew = !id;
      persist();
      ui.toast(wasNew ? 'Item added' : 'Saved', 'success');
      sheet.close();
      onDraw?.();
    } })).filter(Boolean),
  });
}

// ---------- print ----------
function printReport(ctx, { jobId, jobById }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const all = filterItems(store.list('punchItems'), { jobId });
  const open = all.filter(isOpen);
  const job = jobId && jobId !== '__none' ? jobById.get(jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const empName = (eid) => (eid ? store.get('employees', eid)?.name || '' : '');
  const groups = groupByArea(open);
  const sum = summarize(all);

  const node = h('div', { class: 'pl-print' }, h('article', { class: 'pl-doc' },
    h('header', { class: 'pl-doc-top' },
      h('div', null, h('div', { class: 'pl-doc-brand' }, co.name || 'Company'), h('div', { class: 'pl-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'pl-doc-right' }, h('div', { class: 'pl-doc-kind' }, 'Punch list'), h('div', null, ui.fmtDate(new Date())))),
    h('h1', null, 'Deficiency / punch report'),
    h('p', { class: 'pl-doc-small' }, [job ? jobLabel(job) : 'All jobs', client?.name, job?.address, `${open.length} open of ${sum.total}`].filter(Boolean).join(' · ')),
    groups.length ? groups.map((g) => [
      h('h2', null, g.area),
      h('table', null,
        h('thead', null, h('tr', null, ['#', 'Deficiency', 'Trade', 'Severity', 'Assigned', 'Due', 'Done'].map((x) => h('th', null, x)))),
        h('tbody', null, g.items.map((it, i) => h('tr', null,
          h('td', null, i + 1),
          h('td', null, it.description || '—'),
          h('td', null, it.trade || '—'),
          h('td', null, severityLabel(it.severity)),
          h('td', null, empName(it.assigneeId) || '—'),
          h('td', null, it.dueDate ? ui.fmtDate(it.dueDate) : '—'),
          h('td', { class: 'pl-check' }, '☐')))))]) : h('p', null, 'No open deficiencies. The list is clear.')));

  document.body.append(node);
  document.body.classList.add('pl-printing');
  const done = () => { node.remove(); document.body.classList.remove('pl-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
