// Test & commissioning (#/testing): the readings that prove an install — megger, bonding, GFCI
// trip, torque — with pass/fail against a limit and the instrument used.
//   #/testing          the list
//   #/testing/:id       one report (readings as rows, each opens in a sheet)
// Pure logic: js/lib/testing.js.
// Flow (docs/ux/flow-guide.md): list with the job row and search; a report is a pushed screen with the
// result as a status card, the test type and date first, the instrument behind a disclosure, readings
// as rows and "Add reading" in the action bar. A reading sheet shows pass/fail live and can save and
// start the next one.
import { newTestReport, newReading, readingPasses, resultFrom, calibrationStale, TEST_TYPES, typeOf, MAX_READINGS } from '../lib/testing.js';
import { jobFocus, onJobFocus, focusFilter } from '../lib/job-focus.js';
import { jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, monthLabel, groupBy, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/testing.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/testing.css';
  document.head.append(link);
}

export default {
  id: 'testing',
  title: 'Testing',
  icon: 'activity',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    const [sub] = ctx.params;
    if (sub === 'new') {
      // A new report starts on the job in the link, else the "Working on" job, with me as the technician
      // and the instrument from my last report.
      const job = ctx.store.get('jobs', ctx.query.jobId || jobFocus(ctx.store, ctx.auth)) || null;
      const last = ctx.store.list('commissioningTests', (t) => t.createdBy === ctx.store.actorId && t.instrument).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
      const r = ctx.store.add('commissioningTests', { ...newTestReport({ job, by: ctx.store.actorId, date: ctx.ui.today() }), technician: ctx.auth.who?.().name || '',
        ...(last ? { instrument: last.instrument, instrumentCalDate: last.instrumentCalDate || null } : {}) });
      ctx.nav(`#/testing/${r.id}`); return;
    }
    if (sub) return detail(root, ctx, sub);
    return listView(root, ctx);
  },
};

const resultTone = { pass: 'success', fail: 'danger', conditional: 'warning' };
const resultTile = { pass: 'green', fail: 'red', conditional: 'orange' };
const RESULT_LABEL = { pass: 'Pass', fail: 'Fail', conditional: 'Conditional' };
const DIR_LABEL = { min: '≥', max: '≤' };
const jobLabel = (j) => (j ? `${j.number || ''}${j.number ? ' · ' : ''}${j.title || 'Job'}`.trim() : '—');
const readingLine = (rd) => [rd.value != null && rd.value !== '' ? `${rd.value}${rd.unit ? ` ${rd.unit}` : ''}` : null, rd.limit != null && rd.limit !== '' && rd.direction ? `limit ${DIR_LABEL[rd.direction]} ${rd.limit}${rd.unit ? ` ${rd.unit}` : ''}` : null].filter(Boolean).join(' · ');

function listView(root, ctx) {
  const { store, ui, auth, query } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js); the job row changes it until the focus changes.
  let jobId = query.jobId || jobFocus(store, auth);
  let q = '';
  const body = h('div', { class: 'tc-list' });
  const newHref = () => `#/testing/new${jobId ? `?jobId=${jobId}` : ''}`;
  const draw = () => {
    ui.clear(body);
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const needle = q.trim().toLowerCase();
    const all = store.list('commissioningTests');
    const rows = all.filter(focusFilter(jobId)).filter((r) => matches(needle, typeOf(r.type).label, r.title, r.technician, r.instrument, r.notes, jobLabel(jobs.get(r.jobId))))
      .sort((a, b) => String(b.date || b.createdAt).localeCompare(String(a.date || a.createdAt)));
    body.append(jobScope(ctx, { jobId, allowNone: false, onPick: (id) => { jobId = id; draw(); } }));
    if (!rows.length) {
      body.append(ui.empty({ icon: 'activity', title: needle ? 'No reports match' : all.length ? 'None for this job' : 'No test reports yet',
        text: needle ? 'Try a test type, the technician or a job number.' : 'Record insulation resistance, bonding, GFCI trip times and torque with pass/fail against the limit: a commissioning record for inspectors and clients.',
        action: needle || ctx.readOnly ? null : ui.button('New report', { variant: 'primary', icon: 'plus', href: newHref() }) }));
      return;
    }
    for (const [month, list] of groupBy(rows, (r) => monthLabel(r.date || r.createdAt))) {
      body.append(ui.listGroup({ header: `${month} · ${list.length}`, className: 'fd-list' }, list.map((r) => {
        const res = r.result || 'pass';
        const n = (r.readings || []).length;
        return ui.listRow({
          icon: 'activity', tone: resultTile[res] || 'gray',
          title: typeOf(r.type).label,
          subtitle: [dayLabel(ui, r.date || r.createdAt), jobs.get(r.jobId)?.number, `${n} reading${n === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
          badge: ui.badge(RESULT_LABEL[res] || res, resultTone[res] || 'neutral'),
          href: `#/testing/${r.id}`, dataset: { report: r.id },
        });
      })));
    }
  };
  root.append(ui.page({
    title: 'Test & commissioning', subtitle: 'Readings that prove the install is safe and works', className: 'is-reading tc-page',
    search: ui.searchField({ placeholder: 'Test, technician, job', label: 'Search test reports', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'New report', icon: 'plus', onClick: () => ctx.nav(newHref()), dataset: { primary: 'new-report' } })));
  draw();
  const offStore = store.on('commissioningTests', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => { jobId = id; draw(); });
  return () => { offStore(); offFocus(); };
}

function detail(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const r = store.get('commissioningTests', id);
  if (!r) { ui.toast('That report is gone.', 'error'); nav('#/testing'); return; }
  r.readings = r.readings || [];
  const jobs = store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || ''));
  const save = (patch) => store.update('commissioningTests', id, patch);
  const collect = () => ({ jobId: r.jobId, clientId: r.clientId, assetId: r.assetId, title: r.title, type: r.type, date: r.date, technician: r.technician, instrument: r.instrument, instrumentCalDate: r.instrumentCalDate, result: r.result, notes: r.notes });
  const assetsFor = () => store.list('assets', (x) => !r.clientId || x.clientId === r.clientId);

  // Every field saves as you type (a short debounce), as before.
  const fieldEl = (f, onVal, delay = 400) => {
    const el = ui.field(f);
    const c = el.querySelector('[name]');
    c.addEventListener(c.tagName === 'SELECT' ? 'change' : 'input', () => { onVal(ui.readForm(el)[f.name]); clearTimeout(el._t); el._t = setTimeout(() => save(collect()), delay); });
    return el;
  };

  const cardHost = h('div');
  const drawCard = () => {
    const sug = resultFrom(r);
    const res = r.result || sug;
    const judged = r.readings.map(readingPasses);
    const pass = judged.filter((x) => x === true).length, fail = judged.filter((x) => x === false).length;
    const stale = calibrationStale(r, ui.today());
    ui.clear(cardHost).append(ui.statusCard({
      tone: res === 'pass' ? 'success' : res === 'fail' ? 'danger' : 'warning', icon: 'activity', eyebrow: 'Result',
      title: RESULT_LABEL[res] || res,
      meta: [`${r.readings.length} reading${r.readings.length === 1 ? '' : 's'} · ${pass} pass · ${fail} fail`, r.result && r.result !== sug ? `the readings suggest ${(RESULT_LABEL[sug] || sug).toLowerCase()}` : null, stale ? 'instrument looks overdue for calibration' : null].filter(Boolean).join(' · '),
      dataset: { tcResult: res },
    }));
  };

  const head = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Test type', name: 'type', type: 'select', value: r.type, options: TEST_TYPES.map((t) => ({ value: t.id, label: t.label })) }, (v) => { r.type = v; r.title = typeOf(v).label; drawCard(); }, 0),
    fieldEl({ label: 'Date', name: 'date', type: 'date', value: r.date }, (v) => { r.date = v; }, 0),
    fieldEl({ label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: r.jobId || '', options: [{ value: '', label: '—' }, ...ui.recordOptions(jobs, (j) => `${j.number} - ${j.title}`)], span: true }, (v) => { r.jobId = v || null; const j = v && store.get('jobs', v); if (j) r.clientId = j.clientId || r.clientId; }, 0));
  const calWarn = h('p', { class: 'tc-warn', hidden: !calibrationStale(r, ui.today()) }, ui.icon('alert', 16), ' The test instrument looks overdue for calibration. Check its certificate.');
  const kit = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Technician', name: 'technician', value: r.technician, placeholder: 'Who tested' }, (v) => { r.technician = v; }),
    fieldEl({ label: 'Asset (optional)', name: 'assetId', type: 'select', value: r.assetId || '', options: [{ value: '', label: '—' }, ...assetsFor().map((x) => ({ value: x.id, label: x.name || x.model || 'Asset' }))] }, (v) => { r.assetId = v || null; }, 0),
    fieldEl({ label: 'Test instrument', name: 'instrument', value: r.instrument, placeholder: 'e.g. Fluke 1587' }, (v) => { r.instrument = v; }),
    fieldEl({ label: 'Instrument calibrated', name: 'instrumentCalDate', type: 'date', value: r.instrumentCalDate, hint: 'Calibration date on the certificate' }, (v) => { r.instrumentCalDate = v || null; calWarn.hidden = !calibrationStale(r, ui.today()); drawCard(); }, 0));
  const kitBox = more(ui, r.instrument ? `Technician and instrument · ${r.instrument}` : 'Technician and instrument', kit, calWarn);
  if (!r.instrument || calibrationStale(r, ui.today())) kitBox.open = true;

  const resultPick = choice(ui, [['pass', 'Pass', 'success'], ['fail', 'Fail', 'danger'], ['conditional', 'Conditional', 'accent']], r.result || 'pass',
    (v) => { r.result = v || 'pass'; save(collect()); drawCard(); }, { label: 'Result' });
  const notes = fieldEl({ label: 'Notes', name: 'notes', type: 'textarea', value: r.notes, span: true }, (v) => { r.notes = v; }, 600);

  // ---- readings: one row each; a reading opens in a sheet ----
  const rowsHost = h('div');
  function drawRows() {
    ui.clear(rowsHost).append(ui.listGroup({ header: `Readings · ${r.readings.length}`, className: 'fd-list tc-readings',
      footer: 'Pass/fail is worked out from the limit and direction: ≥ for insulation resistance, ≤ for continuity and trip time.' },
    r.readings.map((rd, i) => {
      const p = readingPasses(rd);
      return ui.listRow({
        icon: p === false ? 'x' : p === true ? 'check' : 'activity', tone: p === false ? 'red' : p === true ? 'green' : 'gray',
        title: (rd.point || '').trim() || `Reading ${i + 1}`,
        subtitle: readingLine(rd) || 'No value yet',
        badge: p === true ? ui.badge('pass', 'success') : p === false ? ui.badge('fail', 'danger') : null,
        onClick: () => editReading(i), dataset: { reading: String(i) },
      });
    }),
    !ctx.readOnly && r.readings.length < MAX_READINGS ? ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add reading', onClick: () => editReading(null), chevron: false, dataset: { tcAdd: '1' } }) : null));
  }

  function editReading(index) {
    const isNew = index == null;
    // A new reading copies the unit, limit and direction of the last one (the same test, the next circuit).
    const last = r.readings.at(-1);
    const rd = structuredClone(isNew ? { ...newReading(r.type), ...(last ? { unit: last.unit, limit: last.limit, direction: last.direction } : {}) } : r.readings[index]);
    const passOut = h('span', { class: 'tc-pass' });
    const drawPass = () => { const p = readingPasses(rd); ui.clear(passOut).append(p === true ? ui.badge('pass', 'success') : p === false ? ui.badge('fail', 'danger') : ui.badge('not judged', 'neutral')); };
    const input = (name, label, value, { num = false, placeholder = '', max = 200 } = {}) => {
      const el = h('input', { class: ['input', num ? 'num' : null], name, type: num ? 'number' : 'text', inputmode: num ? 'decimal' : null, step: num ? 'any' : null, value: value ?? '', placeholder, 'aria-label': label });
      el.addEventListener('input', () => { rd[name] = num ? (el.value === '' ? null : Number(el.value)) : el.value.slice(0, max); drawPass(); });
      return h('label', { class: 'field' }, h('span', null, label), el);
    };
    const dir = choice(ui, [['', 'None', 'neutral'], ['min', '≥ at least', 'accent'], ['max', '≤ at most', 'accent']], rd.direction || '', (v) => { rd.direction = v || null; drawPass(); }, { label: 'Limit direction' });
    drawPass();
    const commit = () => {
      if (isNew) r.readings.push(rd); else r.readings[index] = rd;
      save({ readings: r.readings }); drawRows(); drawCard();
    };
    const remove = async () => {
      if (!(await ui.confirmDialog('Remove this reading?', { okLabel: 'Remove' }))) return;
      r.readings.splice(index, 1); save({ readings: r.readings }); drawRows(); drawCard(); sheet.close();
    };
    const body = h('div', { class: 'stack fd-sheet' },
      group(ui, {}, input('point', 'Point / circuit', rd.point, { placeholder: 'e.g. Ckt 3 L-G' }),
        h('div', { class: 'form-grid tc-value' }, input('value', 'Reading', rd.value, { num: true }), input('unit', 'Unit', rd.unit, { max: 20 })),
        h('div', { class: 'tc-result' }, passOut)),
      group(ui, { header: 'Limit' }, dir, input('limit', 'Limit', rd.limit, { num: true })),
      !isNew && !ctx.readOnly ? dangerRow(ui, 'Remove reading', remove) : null,
      isNew && !ctx.readOnly && r.readings.length + 1 < MAX_READINGS ? ui.listGroup({}, ui.listRow({ icon: 'plus', tone: 'blue', title: 'Save and add the next reading', chevron: false, onClick: () => { commit(); sheet.close(); editReading(null); } })) : null);
    const sheet = ui.openSheet({
      title: isNew ? `Reading ${r.readings.length + 1}` : (rd.point || `Reading ${index + 1}`), subtitle: typeOf(r.type).label, body,
      initialFocus: isNew ? 'input[name=point]' : null,
      actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(isNew ? 'Add reading' : 'Save', { variant: 'primary', icon: 'check', onClick: () => { commit(); sheet.close(); ui.toast(isNew ? 'Reading added' : 'Reading saved', 'success'); } })).filter(Boolean),
    });
  }

  const remove = async () => { if (!(await ui.confirmDialog('Delete this test report?', { okLabel: 'Delete' }))) return; store.remove('commissioningTests', id); ui.toast('Report deleted'); nav('#/testing'); };

  root.append(ui.page({
    title: typeOf(r.type).label,
    subtitle: [r.date ? ui.fmtDate(r.date) : null, r.jobId ? store.get('jobs', r.jobId)?.number : null, r.technician].filter(Boolean).join(' · ') || null,
    back: { href: '#/testing', label: 'Testing' },
    className: 'is-reading tc-detail fd-pushed',
  },
  cardHost,
  group(ui, { header: 'Report' }, head),
  rowsHost,
  group(ui, { header: 'Result', footer: 'The status card shows what the readings suggest.' }, resultPick, notes),
  kitBox,
  ctx.readOnly ? null : dangerRow(ui, 'Delete report', remove),
  ctx.readOnly ? null : ui.actionBar({ label: 'Add reading', icon: 'plus', onClick: () => editReading(null), dataset: { primary: 'add-reading' } })));
  drawCard();
  drawRows();
}
