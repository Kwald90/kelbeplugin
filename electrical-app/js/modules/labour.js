// Labour levels & apprentice hours (#/labour). Crew levels each carry a cost rate, a charge rate
// and a PRODUCTIVITY factor, so the same work takes a 1st-year apprentice longer than a journeyman
// and costs a different amount. Three tabs:
//   Levels      — edit the rate/productivity table and pick the baseline (what assembly hours mean)
//   Assembly    — see any assembly's time, cost, charge and margin for every level
//   Apprentices — give each person a level, then roll real timesheet hours up by level + the ratio
// Pure logic: js/lib/labour-levels.js. Office-only (perm 'employees'): it shows pay rates.
// Apple-style (docs/ux/flow-guide.md): segments for the three views, inset grouped rows, edits in sheets.
import {
  levelsOf, activeLevels, normalizeLevels, newLevel, baselineLevel, LEVEL_KINDS,
  labourByLevel, apprenticeHours, levelById,
} from '../lib/labour-levels.js';
import { labourUnitHours } from '../lib/assemblies.js';
import { moneyFormatter } from '../lib/money.js';
import { entryMinutes, localDay, addDays } from '../lib/timesheet.js';
import { certifiedRows, certifiedCsv } from '../lib/certified-payroll.js';
import { loadCss as loadSheet, pickerSheet } from '../lib/planning-ui.js';

const KIND_LABEL = { apprentice: 'Apprentice', journeyman: 'Journeyman', foreman: 'Foreman', other: 'Other' };
const dollars = (cents) => (Math.round(cents || 0) / 100).toFixed(2);
const toCents = (v) => Math.round((Number(v) || 0) * 100);

function loadCss() {
  loadSheet('css/labour.css');
  loadSheet('css/planning.css');
}

export default {
  id: 'labour',
  title: 'Labour & rates',
  icon: 'users',
  group: 'people',
  perm: 'employees',
  render(root, ctx) {
    loadCss();
    const { store, ui } = ctx;
    const { h } = ui;
    const tabs = [
      { id: 'levels', label: 'Levels' },
      { id: 'assembly', label: 'Assemblies' },
      { id: 'apprentices', label: 'Apprentices' },
    ];
    let tab = (ctx.query.tab && tabs.some((t) => t.id === ctx.query.tab)) ? ctx.query.tab : 'levels';
    const body = h('div', { class: 'lv-body' });

    const draw = () => {
      ui.clear(body);
      if (tab === 'levels') drawLevels(body, ctx);
      else if (tab === 'assembly') drawAssembly(body, ctx);
      else drawApprentices(body, ctx);
    };

    root.append(ui.page(
      { title: 'Labour & rates', subtitle: 'Crew levels, rates, productivity and apprentice hours', className: 'is-reading lv-page' },
      ui.segmented(tabs, tab, (id) => { tab = id; history.replaceState(null, '', `#/labour?tab=${id}`); draw(); }, { label: 'Labour view', className: 'pl-seg' }),
      body,
    ));
    draw();
    return store.on('settings', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  },
};

// ---------- levels ----------
function drawLevels(host, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const levels = levelsOf(store.settings());
  const base = baselineLevel(store.settings());

  const saveLevels = (list, extra = {}) => store.saveSettings({ labourLevels: normalizeLevels(list), ...extra });

  const editLevel = (lvl) => {
    const isNew = !lvl;
    const l = lvl || newLevel();
    ui.formSheet({
      title: isNew ? 'Add a level' : 'Edit level',
      fields: [
        { label: 'Name', name: 'name', value: l.name, required: true, span: true },
        { label: 'Kind', name: 'kind', type: 'select', value: l.kind, options: LEVEL_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })) },
        { label: 'Apprentice year', name: 'year', type: 'select', value: l.year == null ? '' : String(l.year), options: [{ value: '', label: '—' }, ...[1, 2, 3, 4].map((y) => ({ value: String(y), label: `${y}` }))], hint: 'For apprentices only.' },
        { label: 'Productivity %', name: 'productivityPct', type: 'number', value: l.productivityPct, required: true, hint: 'Journeyman = 100. Lower = slower, so it takes more hours.' },
        { label: 'Cost $/hr', name: 'cost', type: 'number', value: dollars(l.costCents), hint: 'What this level costs you.' },
        { label: 'Charge $/hr', name: 'charge', type: 'number', value: dollars(l.chargeCents), hint: 'What you bill for this level.' },
      ],
      submitLabel: isNew ? 'Add' : 'Save',
      onSubmit: (v) => {
        if (!String(v.name || '').trim()) { ui.toast('Name the level', 'error'); return false; }
        const rec = { ...l, name: v.name.trim(), kind: v.kind, year: v.year ? Number(v.year) : null, productivityPct: Number(v.productivityPct) || 100, costCents: toCents(v.cost), chargeCents: toCents(v.charge) };
        const list = isNew ? [...levels, rec] : levels.map((x) => (x.id === l.id ? rec : x));
        saveLevels(list);
        ui.toast(isNew ? 'Level added' : 'Saved', 'success', 1200);
        drawLevels(host, ctx);
      },
    });
  };

  const archiveLevel = async (l) => {
    if (!(await ui.confirmDialog(`${l.archived ? 'Restore' : 'Archive'} "${l.name}"?`, { okLabel: l.archived ? 'Restore' : 'Archive' }))) return;
    saveLevels(levels.map((x) => (x.id === l.id ? { ...x, archived: !x.archived } : x)));
    drawLevels(host, ctx);
  };

  const pickBaseline = async () => {
    const v = await pickerSheet(ctx.ui, { title: 'Assembly hours are quoted at', current: base?.id || '',
      items: activeLevels(store.settings()).map((l) => ({ id: l.id, title: l.name, subtitle: `${KIND_LABEL[l.kind] || l.kind} · ${l.productivityPct}% productivity`, icon: 'users', tone: 'blue' })) });
    if (!v) return;
    saveLevels(levels, { baselineLevelId: v });
    ui.toast('Baseline set', 'success', 1000);
    drawLevels(host, ctx);
  };
  const levelRow = (l) => ui.listRow({
    icon: 'users', tone: l.archived ? 'gray' : l.kind === 'apprentice' ? 'orange' : l.kind === 'foreman' ? 'purple' : 'blue',
    title: l.name, dataset: { level: l.id }, multiline: true,
    subtitle: `${l.productivityPct}% productivity · cost ${money(l.costCents)} · charge ${money(l.chargeCents)}`,
    badge: l.archived ? ui.badge('archived', 'neutral') : base && l.id === base.id ? ui.badge('baseline', 'info') : null,
    onClick: () => levelSheet(l),
    swipe: [{ label: l.archived ? 'Restore' : 'Archive', icon: l.archived ? 'undo' : 'trash', tone: l.archived ? 'success' : 'danger', onClick: () => archiveLevel(l) }],
  });
  const levelSheet = (l) => {
    const sh = ui.openSheet({ title: l.name, subtitle: `${KIND_LABEL[l.kind] || l.kind} · ${l.productivityPct}% productivity`, body: ui.listGroup({},
      ui.listRow({ title: 'Cost per hour', value: money(l.costCents) }),
      ui.listRow({ title: 'Charge per hour', value: money(l.chargeCents) }),
      ui.listRow({ icon: 'edit', tone: 'blue', title: 'Edit level', onClick: () => { sh.close(); editLevel(l); } }),
      ui.listRow({ title: l.archived ? 'Restore level' : 'Archive level', danger: !l.archived, chevron: false, onClick: () => { sh.close(); archiveLevel(l); } })) });
  };
  const active = levels.filter((l) => !l.archived);
  const archived = levels.filter((l) => l.archived);

  ui.clear(host);
  h(host, null,
    ui.listGroup({ header: 'Levels', footer: 'Cost and charge are per hour. Productivity is against a journeyman at 100%: a slower level takes more hours on the same work. Swipe to archive.' },
      active.length ? active.map(levelRow) : ui.listRow({ title: 'No levels yet', subtitle: 'Add one below' }),
      ui.listRow({ icon: 'plus', tone: 'green', title: 'Add level', chevron: false, onClick: () => editLevel(null) })),
    ui.listGroup({ header: 'Assemblies', footer: 'Assembly labour hours are quoted at the baseline level.' },
      ui.listRow({ icon: 'clock', tone: 'amber', title: 'Baseline', value: base ? base.name : 'Not set', onClick: pickBaseline })),
    archived.length ? ui.listGroup({ header: 'Archived' }, archived.map(levelRow)) : null,
  );
}

// ---------- assembly times by level ----------
function drawAssembly(host, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const assemblies = store.list('assemblies').filter((a) => !a.archived);
  let baseHours = assemblies[0] ? labourUnitHours(assemblies[0]) : 1;
  let picked = assemblies[0]?.id || '';

  const out = h('div');
  const render = () => {
    ui.clear(out);
    const rows = labourByLevel(baseHours, store.settings());
    out.append(ui.listGroup({ header: `At ${baseHours || 0} journeyman hour${baseHours === 1 ? '' : 's'}`, footer: 'Lower levels take more hours (productivity), so the labour cost and the margin shift with who you put on the work.' },
      rows.length ? rows.map((r) => ui.listRow({
        icon: 'users', tone: r.level.kind === 'apprentice' ? 'orange' : 'blue', title: r.level.name, multiline: true,
        subtitle: `Cost ${money(r.costCents)} · charge ${money(r.chargeCents)} · margin ${money(r.marginCents)}`,
        value: `${r.hours.toFixed(2)} h`,
      })) : ui.listRow({ title: 'Add levels on the Levels tab first' })));
  };

  ui.clear(host);
  const hoursInput = h('input', { class: 'pl-inline-input lv-hours-input', type: 'number', min: '0', step: '0.25', inputmode: 'decimal', value: String(baseHours), 'aria-label': 'Journeyman hours' });
  hoursInput.addEventListener('input', () => { baseHours = Math.max(0, Number(hoursInput.value) || 0); render(); });
  const pickedLabel = () => { const a = assemblies.find((x) => x.id === picked); return a ? a.name : 'Type hours'; };
  const asmRow = ui.listRow({ icon: 'box', tone: 'purple', title: 'Assembly', value: pickedLabel(), onClick: async () => {
    const v = await pickerSheet(ui, { title: 'Pick an assembly', current: picked, allLabel: 'Type hours instead', placeholder: 'Find an assembly',
      items: assemblies.map((a) => ({ id: a.id, title: a.name, subtitle: `${labourUnitHours(a)} h`, icon: 'box', tone: 'purple' })) });
    if (v == null) return;
    picked = v;
    const a = assemblies.find((x) => x.id === picked);
    if (a) { baseHours = labourUnitHours(a); hoursInput.value = String(baseHours); }
    asmRow.querySelector('.ios-row-value').textContent = pickedLabel();
    render();
  } });

  host.append(
    ui.listGroup({ header: 'Work', footer: assemblies.length ? 'Pick an assembly, or type a number of journeyman hours.' : 'No assemblies yet: type a number of journeyman hours to see how it splits by level.' },
      assemblies.length ? asmRow : null,
      ui.listRow({ icon: 'clock', tone: 'amber', title: 'Journeyman hours', accessory: hoursInput })),
    out,
  );
  render();
}

// ---------- apprentice hours ----------
/**
 * One row per PERSON. A shop often has more than one employee record for the same human — the
 * account makes an auto employee (owner/admin) when a timecard is set up, and the field crew get
 * added by hand too — so records that share a name (case-insensitive) are folded into one person.
 * Every underlying id is kept, so the level is set on all of them and hours logged under any of them
 * roll up together.
 */
export function peopleFromEmployees(employees) {
  const groups = new Map();
  for (const e of employees) {
    const key = (e.name || '').trim().toLowerCase() || `id:${e.id}`;
    let g = groups.get(key);
    if (!g) { g = { ids: [], name: e.name || 'Crew', roles: [], levelId: null }; groups.set(key, g); }
    g.ids.push(e.id);
    if (e.role && !g.roles.includes(e.role)) g.roles.push(e.role);
    if (e.labourLevelId && !g.levelId) g.levelId = e.labourLevelId; // first set level wins
    if ((e.name || '').length > g.name.length) g.name = e.name; // prefer the fuller name
  }
  return [...groups.values()].map((g) => ({ ...g, role: g.roles.join(' · ') }));
}

function drawApprentices(host, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const levels = activeLevels(store.settings());
  const people = peopleFromEmployees(store.list('employees').filter((e) => e.active !== false));
  // employee id -> the person's level, rebuilt from the people whenever a level changes
  const employeeLevel = {};
  const mapLevels = () => { for (const k of Object.keys(employeeLevel)) delete employeeLevel[k]; for (const p of people) if (p.levelId) for (const id of p.ids) employeeLevel[id] = p.levelId; };
  mapLevels();

  // default range: the last 14 days
  let to = ctx.ui.today();
  let from = addDays(to, -13);

  // Persist on all of the person's records, then refresh ONLY the summary — never rebuild the
  // table, so the native <select> the user just tapped keeps its value (iOS commits it cleanly).
  const setLevel = (person, levelId) => {
    const v = levelId || null;
    for (const id of person.ids) store.update('employees', id, { labourLevelId: v });
    person.levelId = v;
    mapLevels();
    render();
  };

  // Certified / prevailing-wage CSV: hours by project x worker x classification for the range.
  const exportCertified = () => {
    const empById = new Map(store.list('employees').map((e) => [e.id, e]));
    const jobsMap = new Map(store.list('jobs').map((j) => [j.id, j]));
    const levelOf = (empId) => levelById(store.settings(), employeeLevel[empId]);
    const rateFor = (empId, level) => Number(empById.get(empId)?.rateCents) || (level?.costCents || 0);
    const entries = store.list('timeEntries')
      .filter((e) => e.kind !== 'correction' && e.employeeId)
      .map((e) => ({ employeeId: e.employeeId, jobId: e.jobId || null, minutes: entryMinutes(e), day: e.clockIn ? localDay(e.clockIn) : null }))
      .filter((e) => e.minutes > 0 && e.day && e.day >= from && e.day <= to);
    const rows = certifiedRows(entries, { people: empById, jobs: jobsMap, levelOf, rateFor });
    if (!rows.length) { ui.toast('No hours in this range to export', 'info'); return; }
    ui.download(`certified-payroll-${from}-to-${to}.csv`, certifiedCsv(rows, { from, to }), 'text/csv');
    ui.toast('Certified payroll exported', 'success', 1500);
  };

  const out = h('div');
  const render = () => {
    ui.clear(out);
    const entries = store.list('timeEntries')
      .filter((e) => e.kind !== 'correction' && e.employeeId)
      .map((e) => ({ employeeId: e.employeeId, minutes: entryMinutes(e), day: e.clockIn ? localDay(e.clockIn) : null }))
      .filter((e) => e.minutes > 0 && e.day && e.day >= from && e.day <= to);
    const roll = apprenticeHours(entries, { employeeLevel, settings: store.settings() });
    out.append(
      h('div', { class: 'pl-tiles lv-stats' },
        h('div', { class: 'pl-tile lv-stat' }, h('b', null, roll.totalHours.toFixed(1)), h('span', null, 'total hours')),
        h('div', { class: 'pl-tile lv-stat' }, h('b', null, roll.apprenticeHours.toFixed(1)), h('span', null, 'apprentice hours')),
        h('div', { class: 'pl-tile lv-stat' }, h('b', null, roll.journeymanHours.toFixed(1)), h('span', null, 'journeyman + foreman')),
        h('div', { class: 'pl-tile lv-stat' }, h('b', null, roll.ratio == null ? '—' : `${roll.ratio.toFixed(2)}:1`), h('span', null, 'apprentice : journeyman'))),
      roll.rows.length ? ui.listGroup({ header: 'Hours by level' }, roll.rows.map((r) => ui.listRow({
        icon: 'users', tone: r.level ? 'blue' : 'gray', title: r.level ? r.level.name : 'Unassigned',
        subtitle: r.level ? `Labour cost ${money(r.costCents)}` : 'Give these people a level above', value: `${r.hours.toFixed(1)} h`,
      }))) : ui.empty({ compact: true, icon: 'clock', title: 'No hours in this range', text: 'Pick a wider range, or clock some time against jobs.' }),
    );
  };

  ui.clear(host);
  const fromI = h('input', { class: 'pl-inline-input', type: 'date', value: from, 'aria-label': 'From' });
  const toI = h('input', { class: 'pl-inline-input', type: 'date', value: to, 'aria-label': 'To' });
  fromI.addEventListener('change', () => { from = fromI.value; render(); });
  toI.addEventListener('change', () => { to = toI.value; render(); });

  host.append(
    ui.listGroup({ header: 'Range' },
      ui.listRow({ icon: 'calendar', tone: 'red', title: 'From', accessory: fromI }),
      ui.listRow({ icon: 'calendar', tone: 'red', title: 'To', accessory: toI })),
    out,
    ui.listGroup({ header: 'Each person\'s level', footer: levels.length ? 'Hours roll up by level. The ratio is apprentice hours per journeyman hour.' : 'Add some levels on the Levels tab first.' },
      people.map((p) => {
        const sel = h('select', { class: 'pl-inline-select lv-level-select', 'aria-label': `Level for ${p.name || 'crew'}` },
          h('option', { value: '', selected: !p.levelId }, 'No level'),
          levels.map((l) => h('option', { value: l.id, selected: p.levelId === l.id }, l.name)));
        // Defer so iOS WKWebView fully commits the native picker before any DOM work runs.
        sel.addEventListener('change', (ev) => { const v = ev.target.value; setTimeout(() => setLevel(p, v), 0); });
        return ui.listRow({ icon: 'user', tone: 'gray', title: p.name || 'Crew', subtitle: p.role || null, accessory: sel });
      })),
    ui.listGroup({ footer: 'Hours by project, worker and classification for the range, for prevailing-wage reports.' },
      ui.listRow({ icon: 'download', tone: 'gray', title: 'Certified payroll CSV', chevron: false, onClick: exportCertified })),
  );
  render();
}
