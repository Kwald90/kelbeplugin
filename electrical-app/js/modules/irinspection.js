// Thermal / IR inspection report (#/irinspection): a thermographic survey of electrical gear, good
// for service-agreement PM. Header (target, job/asset, date, camera, emissivity), a list of findings
// (location, measured/reference °C, ΔT, a severity band, a recommended action, a thermal + a visible
// photo), an overall summary and a printable report.
//   #/irinspection          the list
//   #/irinspection/:id       one report (findings as rows, each opens in a sheet)
// Pure logic: js/lib/irinspection.js.
// Flow (docs/ux/flow-guide.md): list with the job row and search; the survey is a pushed screen with
// the worst finding as a status card, the target first, camera details behind a disclosure, findings
// as rows and "Add finding" in the action bar. ΔT and the suggested severity update as you type.
import {
  newInspection, newFinding, computeDelta, findingSeverity, summarize, sortFindings, severityLabel,
  SEVERITY_BANDS, severityOf, MAX_FINDINGS,
} from '../lib/irinspection.js';
import { photoStrip } from '../lib/safety-capture.js';
import { jobFocus, onJobFocus, focusFilter } from '../lib/job-focus.js';
import { jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, monthLabel, groupBy, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/irinspection.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/irinspection.css';
  document.head.append(link);
}

export default {
  id: 'irinspection',
  title: 'Thermal / IR inspection',
  icon: 'activity',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    const [sub] = ctx.params;
    if (sub === 'new') {
      // A new survey starts on the job in the link, else the "Working on" job, with me as the inspector.
      const job = ctx.store.get('jobs', ctx.query.jobId || jobFocus(ctx.store, ctx.auth)) || null;
      const r = ctx.store.add('irInspections', { ...newInspection({ job, by: ctx.store.actorId, date: ctx.ui.today() }), target: job?.title || '', inspector: ctx.auth.who?.().name || '' });
      ctx.nav(`#/irinspection/${r.id}`); return;
    }
    if (sub) return detail(root, ctx, sub);
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const sevTone = { none: 'success', investigate: 'info', 'repair-scheduled': 'warning', 'repair-immediate': 'danger' };
const sevTile = { none: 'green', investigate: 'blue', 'repair-scheduled': 'orange', 'repair-immediate': 'red' };
const sevCard = { none: 'success', investigate: 'info', 'repair-scheduled': 'warning', 'repair-immediate': 'danger' };
const fmtDelta = (d) => (d == null ? 'ΔT —' : `ΔT ${d > 0 ? '+' : ''}${d} °C`);

function listView(root, ctx) {
  const { store, ui, auth, query } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js); the job row changes it until the focus changes.
  let jobId = query.jobId || jobFocus(store, auth);
  let q = '';
  const body = h('div', { class: 'ir-list' });
  const newHref = () => `#/irinspection/new${jobId ? `?jobId=${jobId}` : ''}`;
  const draw = () => {
    ui.clear(body);
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const needle = q.trim().toLowerCase();
    const all = store.list('irInspections');
    const rows = all.filter(focusFilter(jobId)).filter((r) => matches(needle, r.target, r.inspector, r.instrument, r.summary, jobLabel(jobs.get(r.jobId))))
      .sort((a, b) => String(b.date || b.createdAt).localeCompare(String(a.date || a.createdAt)));
    body.append(jobScope(ctx, { jobId, allowNone: false, onPick: (id) => { jobId = id; draw(); } }));
    if (!rows.length) {
      body.append(ui.empty({ icon: 'activity', title: needle ? 'No surveys match' : all.length ? 'None for this job' : 'No IR inspections yet',
        text: needle ? 'Try the equipment, the inspector or a job number.' : 'Record a thermographic survey of panels and gear: each hot spot with its temperature, ΔT, severity and a thermal and visible photo. A report for the client and the service file.',
        action: needle || ctx.readOnly ? null : ui.button('New inspection', { variant: 'primary', icon: 'plus', href: newHref() }) }));
      return;
    }
    for (const [month, list] of groupBy(rows, (r) => monthLabel(r.date || r.createdAt))) {
      body.append(ui.listGroup({ header: `${month} · ${list.length}`, className: 'fd-list' }, list.map((r) => {
        const s = summarize(r.findings);
        return ui.listRow({
          icon: 'activity', tone: s.total ? sevTile[s.worst] || 'gray' : 'gray',
          title: (r.target || '').trim() || 'IR inspection',
          subtitle: [dayLabel(ui, r.date || r.createdAt), jobs.get(r.jobId)?.number, `${s.total} finding${s.total === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
          badge: s.total ? ui.badge(severityLabel(s.worst), sevTone[s.worst] || 'neutral') : null,
          href: `#/irinspection/${r.id}`, dataset: { inspection: r.id },
        });
      })));
    }
  };
  root.append(ui.page({
    title: 'Thermal / IR inspection', subtitle: 'Infrared surveys of electrical equipment', className: 'is-reading ir-page',
    search: ui.searchField({ placeholder: 'Equipment, inspector, job', label: 'Search IR inspections', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'New inspection', icon: 'plus', onClick: () => ctx.nav(newHref()), dataset: { primary: 'new-ir' } })));
  draw();
  const offStore = store.on('irInspections', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => { jobId = id; draw(); });
  return () => { offStore(); offFocus(); };
}

function detail(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const r = store.get('irInspections', id);
  if (!r) { ui.toast('That inspection is gone.', 'error'); nav('#/irinspection'); return; }
  r.findings = r.findings || [];
  const jobs = store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || ''));
  const save = (patch) => store.update('irInspections', id, patch);
  const assetsFor = () => store.list('assets', (x) => !r.clientId || x.clientId === r.clientId);
  const collect = () => ({
    jobId: r.jobId, clientId: r.clientId, assetId: r.assetId, target: r.target, date: r.date,
    inspector: r.inspector, instrument: r.instrument, emissivity: r.emissivity, ambientC: r.ambientC,
    summary: r.summary, notes: r.notes,
  });

  // Every field saves as you type (a short debounce), as before.
  const fieldEl = (f, onVal, delay = 400) => {
    const el = ui.field(f);
    const c = el.querySelector('[name]');
    c.addEventListener(c.tagName === 'SELECT' ? 'change' : 'input', () => { onVal(ui.readForm(el)[f.name]); clearTimeout(el._t); el._t = setTimeout(() => save(collect()), delay); });
    return el;
  };

  const cardHost = h('div');
  const drawCard = () => {
    const s = summarize(r.findings);
    ui.clear(cardHost).append(ui.statusCard({
      tone: s.total ? sevCard[s.worst] || 'neutral' : 'neutral', icon: 'activity', eyebrow: 'Worst finding',
      title: s.total ? severityLabel(s.worst) : 'No findings yet',
      meta: s.total ? `${s.total} finding${s.total === 1 ? '' : 's'} · ${s['repair-immediate']} immediate · ${s['repair-scheduled']} scheduled · ${s.investigate} investigate` : 'Add each hot spot with its temperatures. ΔT and the severity are worked out for you.',
      dataset: { irWorst: s.worst },
    }));
  };

  const survey = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Target', name: 'target', value: r.target, placeholder: 'Panel / equipment surveyed', span: true }, (v) => { r.target = v; }),
    fieldEl({ label: 'Survey date', name: 'date', type: 'date', value: r.date }, (v) => { r.date = v; }, 0),
    fieldEl({ label: 'Ambient (°C)', name: 'ambientC', type: 'number', value: r.ambientC ?? '' }, (v) => { r.ambientC = v === '' || v == null ? null : Number(v); }));
  const setup = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Job (optional)', name: 'jobId', type: 'select', rank: 'jobs', value: r.jobId || '', options: [{ value: '', label: '—' }, ...ui.recordOptions(jobs, (j) => `${j.number} - ${j.title}`)] }, (v) => { r.jobId = v || null; const j = v && store.get('jobs', v); if (j) { r.clientId = j.clientId || r.clientId; if (!r.target) r.target = j.title || ''; } }, 0),
    fieldEl({ label: 'Asset (optional)', name: 'assetId', type: 'select', value: r.assetId || '', options: [{ value: '', label: '—' }, ...assetsFor().map((x) => ({ value: x.id, label: x.name || x.model || 'Asset' }))] }, (v) => { r.assetId = v || null; const a = v && store.get('assets', v); if (a && !r.target) r.target = a.name || ''; }, 0),
    fieldEl({ label: 'Inspector', name: 'inspector', value: r.inspector, placeholder: 'Who surveyed' }, (v) => { r.inspector = v; }),
    fieldEl({ label: 'Camera / instrument', name: 'instrument', value: r.instrument, placeholder: 'e.g. FLIR E8' }, (v) => { r.instrument = v; }),
    fieldEl({ label: 'Emissivity', name: 'emissivity', type: 'number', value: r.emissivity ?? '', placeholder: 'e.g. 0.95' }, (v) => { r.emissivity = v === '' || v == null ? null : Number(v); }));
  const setupBox = more(ui, r.instrument ? `Job, asset, inspector, camera · ${r.instrument}` : 'Job, asset, inspector and camera', setup);
  if (!r.instrument) setupBox.open = true;
  const wrapUp = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Overall summary', name: 'summary', type: 'textarea', value: r.summary, span: true, placeholder: 'Condition of the equipment surveyed' }, (v) => { r.summary = v; }, 600),
    fieldEl({ label: 'Notes', name: 'notes', type: 'textarea', value: r.notes, span: true }, (v) => { r.notes = v; }, 600));

  // ---- findings: one row each, worst first in the report; a finding opens in a sheet ----
  const findHost = h('div');
  function drawFindings() {
    const s = summarize(r.findings);
    ui.clear(findHost).append(ui.listGroup({ header: `Findings · ${s.total}`, className: 'fd-list ir-findings',
      footer: 'Severity is suggested from ΔT using common NETA thermographic bands; the governing standard and the AHJ decide the real thresholds, so override any finding as needed.' },
    r.findings.map((f, i) => {
      const sv = findingSeverity(f);
      const d = computeDelta(f);
      return ui.listRow({
        icon: 'activity', tone: sevTile[sv] || 'gray',
        title: `#${i + 1} ${(f.location || '').trim() || 'Finding'}`,
        subtitle: [f.component, f.measuredC != null ? `${f.measuredC} °C` : null, d != null ? fmtDelta(d) : null, f.loadAmps != null ? `${f.loadAmps} A` : null].filter(Boolean).join(' · ') || 'No readings yet',
        badge: ui.badge(severityLabel(sv), sevTone[sv] || 'neutral'),
        onClick: () => editFinding(i), dataset: { finding: String(i) },
      });
    }),
    !ctx.readOnly && r.findings.length < MAX_FINDINGS ? ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add finding', onClick: () => editFinding(null), chevron: false, dataset: { irAdd: '1' } }) : null));
  }

  function editFinding(index) {
    const isNew = index == null;
    const f = structuredClone(isNew ? { ...newFinding(), referenceC: r.ambientC ?? null } : r.findings[index]);
    f.thermalPhotos = f.thermalPhotos || [];
    f.visiblePhotos = f.visiblePhotos || [];
    const num = (name, label, value, placeholder) => {
      const el = h('input', { class: 'input num', name, type: 'number', inputmode: 'decimal', step: 'any', value: value ?? '', placeholder, 'aria-label': label });
      return [el, h('label', { class: 'field' }, h('span', null, label), el)];
    };
    const txt = (name, label, value, placeholder, max) => {
      const el = h('input', { class: 'input', name, value: value || '', placeholder, 'aria-label': label });
      el.addEventListener('input', () => { f[name] = el.value.slice(0, max); });
      return h('label', { class: 'field' }, h('span', null, label), el);
    };
    const [meas, measF] = num('measuredC', 'Measured °C', f.measuredC, '°C');
    const [ref, refF] = num('referenceC', 'Reference °C', f.referenceC, '°C');
    const [load, loadF] = num('loadAmps', 'Load (A)', f.loadAmps, 'A');
    const deltaOut = h('strong', { class: 'ir-delta' });
    const sevOut = h('span');
    const actionInput = h('input', { class: 'input', name: 'action', value: f.action || '', placeholder: 'Recommended action', 'aria-label': 'Recommended action' });
    actionInput.addEventListener('input', () => { f.action = actionInput.value.slice(0, 500); });
    const refresh = () => {
      const d = computeDelta(f);
      f.deltaC = d;
      deltaOut.textContent = fmtDelta(d);
      const sv = findingSeverity(f);
      ui.clear(sevOut).append(ui.badge(severityLabel(sv), sevTone[sv] || 'neutral'));
      actionInput.placeholder = f.action ? 'Recommended action' : severityOf(sv).action;
    };
    meas.addEventListener('input', () => { f.measuredC = meas.value === '' ? null : Number(meas.value); refresh(); });
    ref.addEventListener('input', () => { f.referenceC = ref.value === '' ? null : Number(ref.value); refresh(); });
    load.addEventListener('input', () => { f.loadAmps = load.value === '' ? null : Number(load.value); });
    const sevPick = choice(ui, [['', 'Auto', 'accent'], ...SEVERITY_BANDS.map((b) => [b.id, b.id === 'repair-immediate' ? 'Now' : b.id === 'repair-scheduled' ? 'Repair' : b.label, b.id === 'repair-immediate' ? 'danger' : b.id === 'none' ? 'success' : 'accent'])],
      f.severity || '', (v) => { f.severity = v; refresh(); }, { label: 'Severity', className: 'ir-sev' });
    const notesEl = h('input', { class: 'input', name: 'findingNotes', value: f.notes || '', placeholder: 'Notes', 'aria-label': 'Finding notes' });
    notesEl.addEventListener('input', () => { f.notes = notesEl.value.slice(0, 1000); });
    refresh();
    const commit = () => {
      if (isNew) r.findings.push(f); else r.findings[index] = f;
      save({ findings: r.findings }); drawFindings(); drawCard();
    };
    const remove = async () => {
      if (!(await ui.confirmDialog(`Remove finding #${index + 1}?`, { okLabel: 'Remove' }))) return;
      r.findings.splice(index, 1); save({ findings: r.findings }); drawFindings(); drawCard(); sheet.close();
    };
    const body = h('div', { class: 'stack fd-sheet' },
      group(ui, {}, txt('location', 'Location', f.location, 'e.g. Panel A, breaker 12', 200), txt('component', 'Component', f.component, 'Lug, breaker, bus…', 200)),
      group(ui, { header: 'Temperatures' }, h('div', { class: 'form-grid ir-temps' }, measF, refF, loadF),
        h('div', { class: 'ir-result' }, deltaOut, sevOut)),
      group(ui, { header: 'Severity', footer: 'Auto follows ΔT. Pick a band to override it.' }, sevPick, h('label', { class: 'field' }, h('span', null, 'Recommended action'), actionInput)),
      group(ui, { header: 'Photos' }, h('div', { class: 'ir-photos' },
        h('div', { class: 'ir-photoblock' }, h('span', { class: 'ir-photolbl' }, 'Thermal'), photoStrip({ photos: f.thermalPhotos, max: 1, label: 'Thermal', toast: ui.toast })),
        h('div', { class: 'ir-photoblock' }, h('span', { class: 'ir-photolbl' }, 'Visible'), photoStrip({ photos: f.visiblePhotos, max: 1, label: 'Visible', toast: ui.toast })))),
      group(ui, {}, h('label', { class: 'field' }, h('span', null, 'Notes'), notesEl)),
      !isNew && !ctx.readOnly ? dangerRow(ui, 'Remove finding', remove) : null,
      isNew && !ctx.readOnly && r.findings.length + 1 < MAX_FINDINGS ? ui.listGroup({}, ui.listRow({ icon: 'plus', tone: 'blue', title: 'Save and add the next finding', chevron: false, onClick: () => { commit(); sheet.close(); editFinding(null); } })) : null);
    const sheet = ui.openSheet({
      title: isNew ? `Finding #${r.findings.length + 1}` : `Finding #${index + 1}`, detent: 'large', body,
      initialFocus: isNew ? 'input[name=location]' : null,
      actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(isNew ? 'Add finding' : 'Save', { variant: 'primary', icon: 'check', onClick: () => { commit(); sheet.close(); ui.toast(isNew ? 'Finding added' : 'Finding saved', 'success'); } })).filter(Boolean),
    });
  }

  const remove = async () => { if (!(await ui.confirmDialog('Delete this IR inspection?', { okLabel: 'Delete' }))) return; store.remove('irInspections', id); ui.toast('Inspection deleted'); nav('#/irinspection'); };

  root.append(ui.page({
    title: (r.target || '').trim() || 'IR inspection',
    subtitle: [r.date ? ui.fmtDate(r.date) : null, r.jobId ? store.get('jobs', r.jobId)?.number : null, r.instrument].filter(Boolean).join(' · ') || null,
    back: { href: '#/irinspection', label: 'Surveys' },
    className: 'is-reading ir-detail fd-pushed',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print report', onClick: () => printReport(ctx, r) })],
  },
  cardHost,
  group(ui, { header: 'Survey' }, survey),
  findHost,
  group(ui, { header: 'Wrap-up' }, wrapUp),
  setupBox,
  ui.listGroup({}, ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print report', subtitle: 'Worst findings first, with the photos', onClick: () => printReport(ctx, r) })),
  ctx.readOnly ? null : dangerRow(ui, 'Delete inspection', remove),
  ctx.readOnly ? null : ui.actionBar({ label: 'Add finding', icon: 'plus', onClick: () => editFinding(null), dataset: { primary: 'add-finding' } })));
  drawCard();
  drawFindings();
}

// ---------- print: IR inspection report ----------
function printReport(ctx, r) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const job = r.jobId ? store.get('jobs', r.jobId) : null;
  const client = r.clientId ? store.get('clients', r.clientId) : null;
  const asset = r.assetId ? store.get('assets', r.assetId) : null;
  const sum = summarize(r.findings || []);
  const findings = sortFindings(r.findings || []);

  const node = h('div', { class: 'ir-print' }, h('article', { class: 'ir-doc' },
    h('header', { class: 'ir-doc-top' },
      h('div', null, h('div', { class: 'ir-doc-brand' }, co.name || 'Company'), h('div', { class: 'ir-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'ir-doc-right' }, h('div', { class: 'ir-doc-kind' }, 'Thermographic inspection'), h('div', null, ui.fmtDate(r.date || new Date())))),
    h('h1', null, 'Infrared (IR) inspection report'),
    h('p', { class: 'ir-doc-small' }, [r.target || 'Equipment', asset?.name, client?.name, job ? jobLabel(job) : null].filter(Boolean).join(' · ')),
    h('table', { class: 'ir-kv' }, h('tbody', null,
      h('tr', null, h('th', null, 'Inspector'), h('td', null, r.inspector || '—'), h('th', null, 'Camera'), h('td', null, r.instrument || '—')),
      h('tr', null, h('th', null, 'Emissivity'), h('td', null, r.emissivity ?? '—'), h('th', null, 'Ambient'), h('td', null, r.ambientC != null ? `${r.ambientC} °C` : '—')),
      h('tr', null, h('th', null, 'Findings'), h('td', null, String(sum.total)), h('th', null, 'Immediate / scheduled'), h('td', null, `${sum['repair-immediate']} / ${sum['repair-scheduled']}`)))),
    r.summary ? [h('h2', null, 'Summary'), h('p', null, r.summary)] : null,
    h('h2', null, `Findings (${sum.total})`),
    findings.length ? findings.map((f, i) => {
      const sv = findingSeverity(f);
      const d = computeDelta(f);
      const thermal = (f.thermalPhotos || [])[0];
      const visible = (f.visiblePhotos || [])[0];
      return h('div', { class: 'ir-doc-finding' },
        h('div', { class: 'ir-doc-fhead' }, h('strong', null, `${i + 1}. ${f.location || 'Finding'}`), h('span', { class: `ir-doc-sev ir-sev-${sv}` }, severityLabel(sv))),
        h('p', { class: 'ir-doc-small' }, [
          f.component ? `Component: ${f.component}` : null,
          f.loadAmps != null ? `Load: ${f.loadAmps} A` : null,
          f.measuredC != null ? `Measured: ${f.measuredC} °C` : null,
          f.referenceC != null ? `Reference: ${f.referenceC} °C` : null,
          d != null ? `ΔT: ${d > 0 ? '+' : ''}${d} °C` : null,
        ].filter(Boolean).join(' · ') || '—'),
        f.action ? h('p', null, h('strong', null, 'Action: '), f.action) : (sv !== 'none' ? h('p', null, h('strong', null, 'Action: '), severityOf(sv).action) : null),
        f.notes ? h('p', { class: 'ir-doc-small' }, f.notes) : null,
        (thermal || visible) ? h('div', { class: 'ir-doc-imgs' },
          thermal ? h('figure', null, h('img', { src: thermal.dataUrl, alt: 'Thermal' }), h('figcaption', null, 'Thermal')) : null,
          visible ? h('figure', null, h('img', { src: visible.dataUrl, alt: 'Visible' }), h('figcaption', null, 'Visible')) : null) : null);
    }) : h('p', null, 'No findings recorded.'),
    r.notes ? [h('h2', null, 'Notes'), h('p', null, r.notes)] : null,
    h('p', { class: 'ir-doc-foot' }, 'Severity bands are NETA-style ΔT guidance; the governing standard and the authority having jurisdiction determine the required action.')));

  document.body.append(node);
  document.body.classList.add('ir-printing');
  const done = () => { node.remove(); document.body.classList.remove('ir-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
