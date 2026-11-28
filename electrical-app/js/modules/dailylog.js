// Jobsite daily log / diary (#/dailylog): one entry per job per day — weather, the crew on site,
// visitors, deliveries, delays/issues and general notes, with photos. Print a daily report. Pure
// logic: js/lib/dailylog.js.
//   #/dailylog               the list (the job row on top picks the job)
//   #/dailylog?jobId=:id     the list for one job
// Flow (docs/ux/flow-guide.md): the job row, today's state as a status card, "Log today" in the
// action bar, the days grouped by month; a day opens in a sheet with the crew ticked from the clock.
import { newDailyLog, findForDay, filterLogs, sortLogs, summarize, crewCount, WEATHER } from '../lib/dailylog.js';
import { photoStrip } from '../lib/safety-capture.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, monthLabel, groupBy, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/dailylog.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/dailylog.css';
  document.head.append(link);
}

export default {
  id: 'dailylog',
  title: 'Daily log',
  icon: 'book',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const firstLine = (s) => String(s || '').trim().split('\n')[0];
const SEGMENTS = [{ id: 'all', label: 'All days' }, { id: 'delays', label: 'Delays' }, { id: 'photos', label: 'Photos' }];

function listView(root, ctx) {
  const { store, ui, query, auth } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js) unless a link names one; the job row changes it.
  let jobId = query.jobId || jobFocus(store, auth);
  let seg = 'all';
  let q = '';
  const newJobId = () => (jobId === '__none' ? null : jobId || jobFocus(store, auth) || null);
  const jobById = () => new Map(store.list('jobs').map((j) => [j.id, j]));
  const body = h('div', { class: 'dl-list' });
  const setJob = (id) => { jobId = id; history.replaceState(null, '', '#/dailylog' + (id ? '?jobId=' + id : '')); draw(); paintBar(); };

  /** Today's entry for the job the list shows (or the Working on job), if any. */
  const todays = () => { const j = newJobId(); return j ? findForDay(store.list('dailyLogs'), j, ui.today()) : null; };
  const logToday = () => { const t = todays(); openDay(ctx, t ? { id: t.id, onDraw: draw } : { jobId: newJobId(), onDraw: draw }); };

  function draw() {
    ui.clear(body);
    const jobs = jobById();
    const all = store.list('dailyLogs');
    const forJob = sortLogs(filterLogs(all, { jobId }));
    const needle = q.trim().toLowerCase();
    const rows = forJob.filter((l) => (seg === 'delays' ? (l.delays || '').trim() : seg === 'photos' ? (l.photos || []).length : true)
      && matches(needle, l.date, l.weather, l.temperature, l.visitors, l.deliveries, l.delays, l.notes, jobLabel(jobs.get(l.jobId))));
    const sum = summarize(forJob);
    const target = newJobId() ? jobs.get(newJobId()) : null;
    const t = todays();

    body.append(jobScope(ctx, { jobId, onPick: setJob }));
    body.append(ui.statusCard({
      tone: t ? 'success' : target ? 'accent' : 'neutral', icon: 'book', eyebrow: 'Today',
      title: t ? `Logged${crewCount(t) ? ` · ${crewCount(t)} on site` : ''}` : target ? 'Not logged yet' : 'One entry per job per day',
      meta: target ? [jobLabel(target), `${sum.total} ${sum.total === 1 ? 'day' : 'days'} logged`, sum.withDelays ? `${sum.withDelays} with delays` : null].filter(Boolean).join(' · ')
        : `${sum.total} ${sum.total === 1 ? 'entry' : 'entries'} · ${sum.withCrew} with crew · ${sum.withDelays} with delays`,
      dataset: { dlToday: t ? 'logged' : 'open' },
    }));
    const photoDays = forJob.filter((l) => (l.photos || []).length).length;
    body.append(ui.segmented(SEGMENTS.map((s) => ({ ...s, count: s.id === 'all' ? sum.total : s.id === 'delays' ? sum.withDelays : photoDays })), seg,
      (id) => { seg = id; draw(); }, { label: 'Which days', className: 'fd-seg' }));

    if (!rows.length) {
      body.append(ui.empty({
        icon: 'book',
        title: needle ? 'No days match' : all.length ? 'No entries here' : 'No daily logs yet',
        text: needle ? 'Try a word from the notes, the weather or a job number.' : all.length ? 'Start a day entry for this job.' : 'Keep a site diary: one entry per job per day with weather, crew on site, deliveries and any delays. It is the record you reach for in a dispute.',
        action: needle || ctx.readOnly ? null : ui.button('New entry', { variant: 'primary', icon: 'plus', onClick: () => openDay(ctx, { jobId: newJobId(), onDraw: draw }) }),
      }));
      return;
    }
    const showJob = !jobId || jobId === '__none';
    for (const [month, list] of groupBy(rows, (l) => monthLabel(l.date))) {
      body.append(ui.listGroup({ header: `${month} · ${list.length}`, className: 'fd-list' }, list.map((l) => {
        const crew = crewCount(l);
        const delay = (l.delays || '').trim();
        return ui.listRow({
          icon: delay ? 'alert' : 'book', tone: delay ? 'orange' : 'blue',
          title: showJob && l.jobId ? `${dayLabel(ui, l.date)} · ${jobs.get(l.jobId)?.number || ''}` : dayLabel(ui, l.date),
          subtitle: [[l.weather, l.temperature].filter(Boolean).join(' '), crew ? `${crew} on site` : null, firstLine(l.delays) || firstLine(l.notes)].filter(Boolean).join(' · ') || 'Nothing written yet',
          value: (l.photos || []).length ? `${l.photos.length} photo${l.photos.length === 1 ? '' : 's'}` : null,
          badge: delay ? ui.badge('delay', 'warning') : null,
          onClick: () => openDay(ctx, { id: l.id, onDraw: draw }), dataset: { log: l.id },
        });
      })));
    }
  }

  const barHost = h('div', { class: 'dl-bar' });
  const paintBar = () => {
    ui.clear(barHost);
    if (ctx.readOnly) return;
    const t = todays();
    barHost.append(ui.actionBar({ label: t ? 'Open today’s log' : 'Log today', icon: t ? 'book' : 'plus', onClick: logToday, dataset: { primary: 'log-today' } }));
  };
  root.append(ui.page({
    title: 'Daily log',
    className: 'is-reading dl-page',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print report', onClick: () => printReport(ctx, { jobId, jobById: jobById() }) })],
    search: ui.searchField({ placeholder: 'Notes, weather, delays', label: 'Search daily logs', onInput: (v) => { q = v; draw(); } }),
  }, body, barHost));
  draw();
  paintBar();
  const offStore = store.on('dailyLogs', () => { if (!document.querySelector('.sheet, .dialog')) { draw(); paintBar(); } });
  const offFocus = onJobFocus((id) => setJob(id));
  return () => { offStore(); offFocus(); };
}

function openDay(ctx, { id = null, jobId = null, onDraw } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  let log = id ? store.get('dailyLogs', id) : null;
  if (id && !log) { ui.toast('That entry is gone.', 'error'); return; }
  // Today's entry for this job already exists: open it rather than start a clashing one.
  if (!log && jobId) { const ex = findForDay(store.list('dailyLogs'), jobId, ui.today()); if (ex) { log = ex; id = ex.id; } }
  const isNew = !log;
  if (!log) {
    log = newDailyLog({ job: jobId ? store.get('jobs', jobId) : null, date: ui.today(), by: store.actorId });
    // Smart default: the people on today's time clock for this job are on site.
    if (jobId) log.crewIds = [...new Set(store.list('timeEntries', (e) => e.jobId === jobId && e.employeeId && e.clockIn && ui.localDay(e.clockIn) === ui.today()).map((e) => e.employeeId))];
  }
  log.photos = log.photos || [];
  log.crewIds = log.crewIds || [];
  const jobs = rankJobs(store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || '')), { focus: jobFocus(store, auth) });
  const employees = store.list('employees').filter((e) => e.active !== false || log.crewIds.includes(e.id)).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const weatherList = h('datalist', { id: 'dl-weather' }, WEATHER.map((w) => h('option', { value: w })));

  const head = ui.formGrid([
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: log.jobId || '', options: [{ value: '', label: '— none —' }, ...jobs.map((j) => ({ value: j.id, label: jobLabel(j) }))] },
    { label: 'Date', name: 'date', type: 'date', value: log.date, required: true },
  ]);
  const weatherGrid = ui.formGrid([
    { label: 'Conditions', name: 'weather', value: log.weather, placeholder: 'Clear' },
    { label: 'Temperature', name: 'temperature', value: log.temperature, placeholder: 'e.g. -5 °C' },
  ]);
  const weatherInput = weatherGrid.querySelector('[name="weather"]');
  weatherInput?.setAttribute('list', 'dl-weather');
  // Weather in one tap: the common presets fill the field (anything else can still be typed).
  const quickWeather = choice(ui, WEATHER.slice(0, 4).map((w) => [w, w, 'accent']), WEATHER.includes(log.weather) ? log.weather : '',
    (v) => { weatherInput.value = v; }, { label: 'Weather', clearable: true, className: 'dl-weather' });
  weatherInput?.addEventListener('input', () => quickWeather.set(weatherInput.value));

  // Crew on site: one 44pt toggle row per person, kept on log.crewIds.
  const crewSet = new Set(log.crewIds);
  const crewCountEl = h('span', { class: 'dl-crew-count' });
  const paintCount = () => { crewCountEl.textContent = `${crewSet.size} on site`; };
  paintCount();
  const crewBox = h('div', { class: 'dl-crew', role: 'group', 'aria-label': 'Crew on site' }, employees.length
    ? employees.map((e) => {
      const cb = h('input', { type: 'checkbox', checked: crewSet.has(e.id), onChange: () => { if (cb.checked) crewSet.add(e.id); else crewSet.delete(e.id); paintCount(); } });
      return h('label', { class: 'dl-crew-item' }, cb, h('span', null, e.name || 'Employee'));
    })
    : h('p', { class: 'fd-hint' }, 'No employees yet. Add them in Employees.'));

  const filledExtras = Boolean((log.visitors || '').trim() || (log.deliveries || '').trim());
  const extrasBox = more(ui, 'Visitors and deliveries', ui.formGrid([
    { label: 'Visitors', name: 'visitors', type: 'textarea', rows: 2, value: log.visitors, span: true, placeholder: 'Inspector, GC, owner…' },
    { label: 'Deliveries', name: 'deliveries', type: 'textarea', rows: 2, value: log.deliveries, span: true, placeholder: 'Material and equipment that arrived' },
  ]));
  if (filledExtras) extrasBox.open = true;

  const remove = async () => {
    if (!(await ui.confirmDialog('Delete this daily log entry?', { okLabel: 'Delete' }))) return;
    store.remove('dailyLogs', id); ui.toast('Entry deleted'); sheet.close(); onDraw?.();
  };

  const body = h('form', { class: 'stack fd-sheet', onSubmit: (e) => e.preventDefault() },
    group(ui, {}, head),
    group(ui, { header: 'Weather' }, quickWeather, weatherGrid, weatherList),
    group(ui, { header: h('span', null, 'Crew on site · ', crewCountEl), footer: isNew && crewSet.size ? 'Ticked from today’s time clock.' : null }, crewBox),
    group(ui, { header: 'The day' }, ui.formGrid([
      { label: 'Delays / issues', name: 'delays', type: 'textarea', rows: 3, value: log.delays, span: true, placeholder: 'Weather, access, missing material, RFIs…' },
      { label: 'General notes', name: 'notes', type: 'textarea', rows: 3, value: log.notes, span: true, placeholder: 'Work done, where the crew got to' },
    ])),
    extrasBox,
    group(ui, { header: 'Photos' }, photoStrip({ photos: log.photos, max: 12, label: 'Add photo', toast: ui.toast })),
    id && !ctx.readOnly ? dangerRow(ui, 'Delete entry', remove) : null);

  const collect = () => {
    const v = ui.readForm(body);
    return {
      jobId: v.jobId || null,
      clientId: (v.jobId && store.get('jobs', v.jobId)?.clientId) || log.clientId || null,
      date: v.date || null, weather: v.weather || '', temperature: v.temperature || '',
      crewIds: [...crewSet], visitors: v.visitors || '', deliveries: v.deliveries || '',
      delays: v.delays || '', notes: v.notes || '', photos: log.photos,
    };
  };

  const save = () => {
    if (!body.reportValidity()) return;
    const patch = collect();
    if (!patch.date) { ui.toast('Pick a date', 'error'); return; }
    // One entry per job per day: if a different entry already exists for this job+date, warn.
    const clash = findForDay(store.list('dailyLogs'), patch.jobId, patch.date);
    if (clash && clash.id !== id) { ui.toast('A log for this job and date already exists.', 'error', 4000); return; }
    if (id) store.update('dailyLogs', id, patch);
    else { const rec = store.add('dailyLogs', { ...log, ...patch }); id = rec.id; }
    ui.toast(`Daily log saved: ${dayLabel(ui, patch.date)}`, 'success');
    sheet.close();
    onDraw?.();
  };
  const sheet = ui.openSheet({
    title: id ? `Daily log · ${dayLabel(ui, log.date)}` : 'New daily log',
    subtitle: log.jobId ? jobLabel(store.get('jobs', log.jobId)) : null,
    detent: 'large',
    body,
    actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button('Save', { variant: 'primary', icon: 'check', onClick: save })).filter(Boolean),
  });
}

// ---------- print ----------
function printReport(ctx, { jobId, jobById }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const rows = sortLogs(filterLogs(store.list('dailyLogs'), { jobId }));
  const job = jobId && jobId !== '__none' ? jobById.get(jobId) : null;
  const client = job?.clientId ? store.get('clients', job.clientId) : null;
  const empName = (eid) => (eid ? store.get('employees', eid)?.name || '' : '');
  const crewLine = (l) => (l.crewIds || []).map(empName).filter(Boolean).join(', ');

  const node = h('div', { class: 'dl-print' }, h('article', { class: 'dl-doc' },
    h('header', { class: 'dl-doc-top' },
      h('div', null, h('div', { class: 'dl-doc-brand' }, co.name || 'Company'), h('div', { class: 'dl-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'dl-doc-right' }, h('div', { class: 'dl-doc-kind' }, 'Daily log'), h('div', null, ui.fmtDate(new Date())))),
    h('h1', null, 'Jobsite daily report'),
    h('p', { class: 'dl-doc-small' }, [job ? jobLabel(job) : 'All jobs', client?.name, job?.address, `${rows.length} ${rows.length === 1 ? 'day' : 'days'}`].filter(Boolean).join(' · ')),
    rows.length ? rows.map((l) => h('section', { class: 'dl-doc-day' },
      h('h2', null, ui.fmtDate(l.date), h('span', { class: 'dl-doc-weather' }, [l.weather, l.temperature].filter(Boolean).join(', '))),
      !job ? h('p', { class: 'dl-doc-small' }, jobLabel(jobById.get(l.jobId))) : null,
      h('table', null, h('tbody', null,
        crewLine(l) ? h('tr', null, h('th', null, 'Crew'), h('td', null, crewLine(l))) : null,
        (l.visitors || '').trim() ? h('tr', null, h('th', null, 'Visitors'), h('td', null, l.visitors)) : null,
        (l.deliveries || '').trim() ? h('tr', null, h('th', null, 'Deliveries'), h('td', null, l.deliveries)) : null,
        (l.delays || '').trim() ? h('tr', null, h('th', null, 'Delays / issues'), h('td', null, l.delays)) : null,
        (l.notes || '').trim() ? h('tr', null, h('th', null, 'Notes'), h('td', null, l.notes)) : null)),
      (l.photos || []).length ? h('div', { class: 'dl-doc-photos' }, l.photos.map((p) => h('figure', null, h('img', { src: p.dataUrl, alt: '' }), p.caption ? h('figcaption', null, p.caption) : null))) : null))
      : h('p', null, 'No daily log entries yet.')));

  document.body.append(node);
  document.body.classList.add('dl-printing');
  const done = () => { node.remove(); document.body.classList.remove('dl-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
