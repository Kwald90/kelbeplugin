// Calculators (S25): voltage drop, wire size, conduit fill, box fill, service
// load, motors, Ohm's law and three-phase. They follow the company's code book:
// CEC 2024 (CSA C22.1:24) by default, NEC 2023 when chosen in Settings. Results
// cite rule and table numbers. Lengths and areas show in the user's units;
// everything is computed in SI.
import * as NEC from '../lib/nec.js';
import * as CEC from '../lib/cec/index.js';
import { getUnits, parseLength, fmtLength, M_PER_FT } from '../lib/units.js';
import { recommendBreakerKa, KA_OPTIONS, KA_REFERENCE } from '../lib/breaker-ka.js';
import { BURIAL_METHODS, BURIAL_LOCATIONS, BURIAL_SOURCE, minimumCover } from '../lib/burial.js';
import { CONDUIT_MATERIALS, FITTING_THRESHOLD_MM, FITTING_TRAVEL_MM, MM_PER_IN as EXP_MM_PER_IN, expansionMm, needsExpansionFitting, fittingsNeeded, deltaFtoC } from '../lib/conduit-expansion.js';
import { FIXTURES, DEFAULT_LUMENS, TARGET_FC, DEFAULT_TARGET_FC, solveLayout } from '../lib/lighting.js';
import { arcFlash, EQUIPMENT as AF_EQUIPMENT, CONFIGS as AF_CONFIGS, GROUNDING as AF_GROUNDING } from '../lib/arc-flash.js';
import { quickCheck as sccrCheck, selectivityNote, DEVICE_KINDS as SCCR_DEVICES } from '../lib/sccr.js';
import { sizeTransformer, PHASES as XF_PHASES } from '../lib/transformer.js';
import { pull as cablePull, N_PER_LBF } from '../lib/cable-pull.js';
import { ductBankAmpacity, MATERIALS as DB_MATERIALS } from '../lib/ductbank.js';
import { evaluateTest as groundTest, potentialProbeDistance, TARGETS as GND_TARGETS } from '../lib/grounding-test.js';
import { solarPv, CONNECTION as PV_CONNECTION } from '../lib/solar-pv.js';
import { sizeEss, CHEMISTRIES as ESS_CHEMISTRIES } from '../lib/ess.js';
import { sizeGenerator, PHASES as GEN_PHASES } from '../lib/generator.js';
import { art } from '../lib/calc-art.js';
import { noteUse, rankByUse, topUsed } from '../lib/usage-rank.js';
import { resultPeek } from '../lib/result-peek.js';

const FT2 = M_PER_FT * M_PER_FT; // m² per ft²
const ML_PER_IN3 = 16.387064;
const MM2_PER_IN2 = 645.16;

const TABS = [
  { id: 'vd', label: 'Voltage drop' },
  { id: 'wire', label: 'Wire size' },
  { id: 'conduit', label: 'Conduit fill' },
  { id: 'box', label: 'Box fill' },
  { id: 'load', label: 'Service load' },
  { id: 'motor', label: 'Motors' },
  { id: 'ohms', label: "Ohm's law" },
  { id: '3ph', label: '3-phase' },
  { id: 'ka', label: 'Breaker kA' },
  { id: 'potlight', label: 'Pot lights' },
  { id: 'burial', label: 'Burial depth' },
  { id: 'expansion', label: 'Conduit expansion' },
  { id: 'arcflash', label: 'Arc flash' },
  { id: 'sccr', label: 'SCCR check' },
  { id: 'transformer', label: 'Transformer' },
  { id: 'cablepull', label: 'Cable pull' },
  { id: 'ductbank', label: 'Duct bank' },
  { id: 'ground', label: 'Ground test' },
  { id: 'solarpv', label: 'Solar PV' },
  { id: 'ess', label: 'Battery (ESS)' },
  { id: 'generator', label: 'Generator / ATS' },
];

// The 21 calculators are too many for one scrolling tab strip, so the page is a grouped index
// (hub) and each calculator opens on its own with a back link + a "Jump to" picker. Groups cover
// every TAB id exactly once; labels come from TABS so they stay in one place.
const TAB_LABEL = Object.fromEntries(TABS.map((t) => [t.id, t.label]));
const CALC_GROUPS = [
  { title: 'Conductors & circuits', items: [
    ['vd', 'Drop % over a run and the smallest conductor that passes'],
    ['wire', 'Conductor and bond size for a load'],
    ['ohms', 'Solve voltage, current, resistance and power'],
    ['3ph', 'Three-phase power, current and power factor'],
  ] },
  { title: 'Raceway & cable', items: [
    ['conduit', 'Trade size for your conductor fill'],
    ['box', 'Box size for the devices and conductors'],
    ['expansion', 'Expansion fitting for a temperature swing'],
    ['cablepull', 'Pulling tension and sidewall pressure'],
    ['ductbank', 'Derated ampacity in a duct bank'],
    ['burial', 'Minimum cover by wiring method'],
  ] },
  { title: 'Loads & motors', items: [
    ['load', 'Dwelling or feeder service load'],
    ['motor', 'FLC, overloads, feeder and breaker'],
    ['transformer', 'Primary and secondary FLA and protection'],
    ['potlight', 'Count, spacing and circuit load'],
  ] },
  { title: 'Protection & testing', items: [
    ['ka', 'Available fault current vs breaker rating'],
    ['arcflash', 'Incident energy and PPE category'],
    ['sccr', 'Assembly short-circuit current rating'],
    ['ground', 'Electrode resistance pass or fail'],
  ] },
  { title: 'Solar, storage & backup', items: [
    ['solarpv', 'String sizing and conductor ampacity'],
    ['ess', 'Battery bank and inverter sizing'],
    ['generator', 'Genset and transfer switch sizing'],
  ] },
];

export { TABS as CALC_TABS, CALC_GROUPS };
const CALC_IDS = CALC_GROUPS.flatMap((g) => g.items.map(([id]) => id));
const CALC_DESC = Object.fromEntries(CALC_GROUPS.flatMap((g) => g.items));
const USAGE_LIST = 'calcs';
const RECENT_MAX = 4;
const userId = (ctx) => ctx?.auth?.current?.()?.id;

/**
 * The hub's sections, most-used first. `ranked` is every calculator id in usage order (rankByUse:
 * used ones by score, then the rest in their designed order). Each section sorts its cards by that
 * order and the sections sort by their best card, so with no usage the hub is exactly CALC_GROUPS.
 */
export function orderGroups(groups, ranked) {
  const pos = new Map(ranked.map((id, i) => [id, i]));
  const at = (id) => pos.get(id) ?? Infinity;
  return groups
    .map((g, i) => {
      const items = [...g.items].sort((a, b) => at(a[0]) - at(b[0]));
      return { ...g, items, best: items.length ? at(items[0][0]) : Infinity, i };
    })
    .sort((a, b) => a.best - b.best || a.i - b.i)
    .map(({ best, i, ...g }) => g);
}

/** One calculator's card: the picture is the button, the short name sits under it. */
function calcCard(id) {
  return h('a', { class: 'calc-card', href: '#/calcs/' + id, title: CALC_DESC[id], 'aria-label': `${TAB_LABEL[id]}: ${CALC_DESC[id]}`, dataset: { calc: id } },
    art(id, { size: 64 }),
    h('span', { class: 'calc-card-title' }, TAB_LABEL[id]));
}

/** A calculator as a list row (search results, the switcher sheet): its picture, name and what it does. */
function calcRow(id, { current, onPick } = {}) {
  return ui.listRow({
    leading: h('span', { class: 'calc-row-art', 'aria-hidden': 'true' }, art(id, { size: 30 })),
    title: TAB_LABEL[id], subtitle: CALC_DESC[id],
    href: onPick ? null : '#/calcs/' + id, onClick: onPick ? () => onPick(id) : null,
    accessory: current ? h('span', { class: 'calc-row-check' }, ui.icon('check', 20)) : null,
    chevron: !current, dataset: { calc: id },
  });
}

/** Calculators whose name or description has every word of the search. */
function matchCalcs(q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return CALC_IDS.filter((id) => { const t = `${TAB_LABEL[id]} ${CALC_DESC[id]}`.toLowerCase(); return words.every((w) => t.includes(w)); });
}

/**
 * The hub: a "Most used" strip, then the calculators grouped into sections of picture cards. A search
 * (the page's search field) swaps the sections for matching rows.
 */
function calcIndex(ctx) {
  const uid = userId(ctx);
  const ranked = rankByUse(USAGE_LIST, CALC_IDS, (id) => id, { uid });
  const recent = topUsed(USAGE_LIST, RECENT_MAX + 4, { uid }).filter((id) => TAB_LABEL[id]).slice(0, RECENT_MAX);
  const cards = h('div', { class: 'calc-index' });
  // Two or more: with one, it is already the first card of the first section.
  if (recent.length >= 2) {
    cards.append(h('section', { class: 'calc-recent', 'aria-labelledby': 'calc-recent-h' },
      h('h2', { class: 'calc-cat', id: 'calc-recent-h' }, 'Most used'),
      h('div', { class: 'calc-recent-row', dataset: { hscroll: '1' } }, recent.map((id) =>
        h('a', { class: 'calc-chip', href: '#/calcs/' + id, title: CALC_DESC[id] },
          art(id, { size: 36 }),
          h('span', null, TAB_LABEL[id]))))));
  }
  for (const g of orderGroups(CALC_GROUPS, ranked)) {
    cards.append(h('section', { class: 'calc-group' },
      h('h2', { class: 'calc-cat' }, g.title),
      h('div', { class: 'calc-cards' }, g.items.map(([id]) => calcCard(id)))));
  }
  const results = h('div', { class: 'calc-results', hidden: true });
  const wrap = h('div', { class: 'calc-hub' }, results, cards);
  wrap.search = (q) => {
    const has = String(q || '').trim();
    cards.hidden = !!has;
    results.hidden = !has;
    ui.clear(results);
    if (!has) return;
    const ids = matchCalcs(q);
    results.append(ids.length
      ? ui.listGroup({ header: `${ids.length} calculator${ids.length === 1 ? '' : 's'}` }, ids.map((id) => calcRow(id)))
      : ui.empty({ icon: 'calculator', compact: true, title: 'No calculator matches', text: 'Try a word like drop, fill, motor, fault or solar.' }));
  };
  return wrap;
}

/** Jump straight to another calculator: a sheet with a search field and every calculator by section. */
function calcPicker(ctx, tab) {
  const list = h('div', { class: 'calc-pick-list' });
  const pick = (id) => { s.close(); if (id !== tab) ctx.nav('#/calcs/' + id); };
  const draw = (q) => {
    ui.clear(list);
    if (String(q || '').trim()) {
      const ids = matchCalcs(q);
      list.append(ids.length ? ui.listGroup({}, ids.map((id) => calcRow(id, { current: id === tab, onPick: pick })))
        : ui.empty({ icon: 'calculator', compact: true, title: 'No calculator matches' }));
      return;
    }
    for (const g of CALC_GROUPS) list.append(ui.listGroup({ header: g.title }, g.items.map(([id]) => calcRow(id, { current: id === tab, onPick: pick }))));
  };
  const search = ui.searchField({ placeholder: 'Search calculators', label: 'Search calculators', onInput: draw });
  draw('');
  const s = ui.openSheet({ title: 'Calculators', body: h('div', { class: 'calc-pick' }, search, list), detent: 'large' });
  return s;
}

/** Code book, units and the "estimating aid" note: a row to change them and the note as its footer. */
function codeFooter(cec, amend) {
  return ui.listGroup({
    className: 'calc-code',
    footer: cec
      ? `Estimating aid citing CEC 2024 rules and tables${province ? ` for ${province}${amend.length ? `, with ${amend.length} provincial amendment${amend.length > 1 ? 's' : ''} noted` : ''}` : ''}. Values marked for checking are listed in the docs. Confirm with the inspection authority before you install.`
      : 'Estimating aid based on NEC 2023. Check local amendments and confirm with the AHJ before you install.',
  }, ui.listRow({ icon: 'book', tone: 'gray', title: 'Code book and units', subtitle: `${cec ? 'CEC 2024' : 'NEC 2023'} · ${imperial() ? 'feet and inches' : 'metres'}`, href: '#/settings' }));
}

const MATERIALS = [{ value: 'cu', label: 'Copper' }, { value: 'al', label: 'Aluminum' }];
const PHASES = [{ value: '1', label: 'Single phase' }, { value: '3', label: 'Three phase' }];

let ui, h, units, book, province;
let opened = { tab: null, hash: '' }; // the calculator last counted as opened (see render)

// ---------------------------------------------------------------------------
// Inputs with units. Fields declared with `qty: 'length' | 'area'` are shown in
// the user's units and read back in metres / m²; saved values are always SI.
// ---------------------------------------------------------------------------

const imperial = () => units === 'imperial';
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const QTY = {
  length: {
    suffix: () => (imperial() ? 'ft-in' : 'm'),
    toInput: (m) => (m == null || !Number.isFinite(Number(m)) ? '' : imperial() ? fmtLength(Number(m), { units, denom: 8 }) : String(round(Number(m), 2))),
    parse: (s) => (s == null || String(s).trim() === '' ? null : parseLength(s, { units, bare: imperial() ? 'ft' : 'm' })),
  },
  area: {
    suffix: () => (imperial() ? 'ft²' : 'm²'),
    toInput: (m2) => (m2 == null || m2 === '' ? '' : String(imperial() ? round(m2 / FT2, 0) : round(m2, 1))),
    parse: (s) => (s == null || String(s).trim() === '' ? null : Number(s) * (imperial() ? FT2 : 1)),
  },
};

function saved(tab, defaults) {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(`kc.calc.${book}.${tab}`) || '{}') }; } catch { return { ...defaults }; }
}
function remember(tab, values) {
  try { localStorage.setItem(`kc.calc.${book}.${tab}`, JSON.stringify(values)); } catch { /* storage blocked */ }
}

const num = (n, d = 2) => (Number.isFinite(n) ? ui.fmtNum(n, d) : '—');
const n = (x) => (x == null || x === '' ? 0 : Number(x));
const len = (m) => fmtLength(m, { units, denom: 8 });
const areaTxt = (mm2) => (imperial() ? `${num(mm2 / MM2_PER_IN2, 3)} in² (${num(mm2, 0)} mm²)` : `${num(mm2, 0)} mm²`);
const volTxt = (ml) => (imperial() ? `${num(ml, 1)} mL (${num(ml / ML_PER_IN3, 2)} in³)` : `${num(ml, 1)} mL`);

/**
 * Result card: a big number, an optional pass/fail badge, and the reasons. The working ("lines") folds
 * away under "How it's worked out" when there is a number to show (open on a fail or a warning, so a caution
 * is never hidden); an input problem shows its lines.
 */
function result({ label, value, unit, tone, badge, sub, lines = [], children }) {
  const why = lines.filter(Boolean);
  const whyList = why.length ? h('ul', { class: 'calc-why' }, why.map((l) => h('li', null, l))) : null;
  return h('div', { class: ['card', 'calc-result', tone] },
    h('div', { class: 'calc-result-head' }, h('span', { class: 'calc-label' }, label), badge ? ui.badge(badge, tone === 'fail' ? 'danger' : tone === 'warn' ? 'warning' : 'success') : null),
    value != null ? h('div', { class: 'calc-value num' }, value, unit ? h('span', { class: 'calc-unit' }, ' ' + unit) : null) : null,
    sub ? h('div', { class: 'calc-sub' }, sub) : null,
    whyList && value != null ? h('details', { class: 'calc-how', open: tone === 'fail' || tone === 'warn' }, h('summary', null, 'How it’s worked out'), whyList) : whyList,
    children || null);
}

function mini(label, value) {
  return h('div', { class: 'calc-mini' }, h('span', null, label), h('strong', { class: 'num' }, value));
}

/** Rule/table references under a result. */
function refs(...items) {
  return h('p', { class: 'calc-refs muted' }, ui.icon('book', 14), ' ', items.filter(Boolean).join(' · '));
}

/** Copy the first result card's number into the pinned peek. */
function peekFrom(peek, out) {
  const r = out.querySelector('.calc-result');
  const v = r?.querySelector('.calc-value');
  peek.set(v ? {
    label: r.querySelector('.calc-label')?.textContent || '', value: v.textContent.trim(),
    note: r.querySelector('.calc-result-head .badge')?.textContent || '', tone: ['pass', 'fail', 'warn'].find((t) => r.classList.contains(t)) || '',
  } : null);
}

/**
 * A live calculator: the answer on top (beside the inputs on wide screens), then the fields. `compute(values)`
 * returns result nodes. Inputs are remembered per tab and code book on this device.
 */
function liveCalc(tab, defaults, fieldsFor, compute, { onChange } = {}) {
  const v = saved(tab, defaults);
  const fields = fieldsFor(v).filter(Boolean);
  const qtyFields = fields.filter((f) => f.qty);
  const shown = fields.map((f) => (f.qty ? {
    ...f, type: f.qty === 'length' ? 'text' : 'number', step: 'any', label: `${f.label} (${QTY[f.qty].suffix()})`,
    value: QTY[f.qty].toInput(f.value), placeholder: f.qty === 'length' ? (imperial() ? `e.g. 98' 6"` : 'e.g. 30') : null,
  } : f));
  const out = h('div', { class: 'calc-out', 'aria-live': 'polite' });
  const peek = resultPeek(ui, out);
  const form = h('form', { class: 'card calc-form', onSubmit: (e) => e.preventDefault() }, ui.formGrid(shown));
  const read = () => {
    const x = ui.readForm(form);
    for (const f of qtyFields) x[f.name] = QTY[f.qty].parse(form.querySelector(`[name="${f.name}"]`).value);
    return x;
  };
  const update = (e) => {
    const x = read();
    remember(tab, Object.fromEntries(Object.entries(x).filter(([k, val]) => !(qtyFields.some((f) => f.name === k) && val == null))));
    if (onChange && e && onChange(x, e) === 'rerender') return;
    ui.clear(out);
    const bad = qtyFields.filter((f) => x[f.name] == null && form.querySelector(`[name="${f.name}"]`).value.trim() !== '');
    if (bad.length) { out.append(result({ label: 'Check the inputs', tone: 'warn', lines: bad.map((f) => `Can't read the ${f.label.toLowerCase()}. Try ${imperial() ? `98' 6" or 98.5` : '30 or 30 m'}.`) })); peekFrom(peek, out); return; }
    try {
      const r = compute(x);
      out.append(...[r].flat().filter(Boolean));
    } catch (err) {
      out.append(result({ label: 'Check the inputs', tone: 'warn', lines: [err.message] }));
    }
    peekFrom(peek, out);
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();
  // The answer first (phones: on top of the inputs; wide: beside them), then the inputs.
  return h('div', { class: 'calc-layout' }, out, h('div', { class: 'calc-inputs' }, h('h2', { class: 'calc-cat' }, 'Inputs'), form), peek.el);
}

// ===========================================================================
// CEC 2024
// ===========================================================================

const C = {
  sizeOpts: (material = 'cu') => CEC.SIZES.filter((s) => material !== 'al' || s !== '14').map((s) => ({ value: s, label: `${CEC.sizeLabel(s)} (${CEC.AREA_MM2[s]} mm²)` })),
  mat: (m) => (m === 'al' ? 'Al' : 'Cu'),
};

function cecVoltageDrop() {
  const D = { volts: 240, phase: '1', amps: 20, ocpd: 20, length: 30, size: '12', material: 'cu', maxPct: 3 };
  return liveCalc('vd', D, (v) => [
    { label: 'System voltage', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 1, hint: '120, 208, 240, 347 or 600 V' },
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'Load (A)', name: 'amps', type: 'number', value: v.amps, step: 'any', min: 0, hint: '0 if unknown: uses 80% of the breaker' },
    { label: 'Breaker (A)', name: 'ocpd', type: 'number', value: v.ocpd, step: 1, min: 0 },
    { label: 'One-way length', name: 'length', qty: 'length', value: v.length },
    { label: 'Conductor', name: 'size', type: 'select', value: v.size, options: C.sizeOpts(v.material) },
    { label: 'Material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
    { label: 'Max drop (%)', name: 'maxPct', type: 'number', value: v.maxPct, step: 'any', min: 0, hint: CEC.ruleParams('8-102', province).feeder == null ? `Rule 8-102 as amended in ${province}: 3%, branch circuits only` : 'Rule 8-102: 3% feeder or branch, 5% total' },
  ], (x) => {
    if (x.material === 'al' && x.size === '14') throw new Error('14 AWG aluminum is not in Table 4. Pick 12 AWG or larger.');
    if (!(n(x.volts) > 0)) throw new Error('Enter a system voltage.');
    const I = CEC.designCurrent({ loadAmps: x.amps, ocpdAmps: x.ocpd });
    if (!(I.amps > 0)) throw new Error('Enter the load, or the breaker size if the load is not known (Rule 8-102).');
    const L = x.length ?? 0;
    const args = { volts: n(x.volts), phase: Number(x.phase), amps: I.amps, material: x.material };
    const r = CEC.voltageDrop({ ...args, lengthM: L, size: x.size });
    const max = n(x.maxPct) || 3;
    const ok = r.percent <= max + 1e-9;
    const minSize = CEC.minSizeForVoltageDrop({ ...args, lengthM: L, maxPct: max });
    const maxLen = CEC.maxLengthForVoltageDrop({ ...args, size: x.size, maxPct: max });
    const k = Number(x.phase) === 3 ? '√3' : '2';
    return [
      result({
        label: 'Voltage drop', value: num(r.percent, 2), unit: '%', tone: ok ? 'pass' : 'fail', badge: ok ? `Within ${max}%` : `Over ${max}%`,
        sub: `${num(r.volts, 2)} V drop · ${num(r.endVolts, 1)} V at the load`,
        lines: [
          `Current ${num(I.amps, 1)} A: ${I.basis} (Rule 8-102).`,
          `VD = ${k} × I × R × L = ${k} × ${num(I.amps, 1)} A × ${r.ohmsPerKm} Ω/km × ${num(L / 1000, 4)} km = ${num(r.volts, 2)} V.`,
          `R: DC resistance at 75 °C, ${x.material === 'cu' ? 'copper' : 'aluminum'} ${CEC.sizeLabel(x.size)}.`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini(`Smallest within ${max}%`, minSize ? `${CEC.sizeLabel(minSize)} ${C.mat(x.material)}` : 'over 500 kcmil'),
        mini(`Longest run, ${CEC.sizeLabel(x.size)}`, maxLen != null ? len(maxLen) : '—')),
      refs('Rule 8-102: 5% from the service to the point of use, 3% in any feeder or branch circuit', 'checks the conductor only, not other causes of drop'),
    ];
  });
}

function cecWire() {
  const D = { amps: 40, continuous: true, rated100: false, material: 'cu', termination: 'auto', insulation: '90', ambientC: 30, ccc: 3, freeAir: false, volts: 240, phase: '1', length: 0, maxVdPct: 3 };
  return liveCalc('wire', D, (v) => [
    { label: 'Load (A)', name: 'amps', type: 'number', value: v.amps, step: 'any', min: 0 },
    { label: 'Continuous load', name: 'continuous', type: 'checkbox', value: v.continuous },
    { label: 'Breaker rated 100% continuous', name: 'rated100', type: 'checkbox', value: v.rated100 },
    { label: 'Material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
    { label: 'Insulation rating', name: 'insulation', type: 'select', value: v.insulation, options: [{ value: '90', label: '90 °C (RW90, T90, NMD90, Teck90)' }, { value: '75', label: '75 °C (TWN75, RW75)' }, { value: '60', label: '60 °C (TW)' }] },
    { label: 'Terminations', name: 'termination', type: 'select', value: v.termination, options: [{ value: 'auto', label: 'Unmarked (Rule 4-006)' }, { value: '60', label: '60 °C' }, { value: '75', label: '75 °C' }, { value: '90', label: '90 °C' }], hint: 'Unmarked: 60 °C up to 100 A, 75 °C above' },
    { label: 'Ambient (°C)', name: 'ambientC', type: 'number', value: v.ambientC, step: 'any' },
    { label: 'Current-carrying conductors', name: 'ccc', type: 'number', value: v.ccc, min: 1, step: 1 },
    { label: 'Single conductors in free air', name: 'freeAir', type: 'checkbox', value: v.freeAir },
    { label: 'Voltage (for drop)', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 0 },
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'One-way length (0 = skip)', name: 'length', qty: 'length', value: v.length },
    { label: 'Max drop (%)', name: 'maxVdPct', type: 'number', value: v.maxVdPct, step: 'any', min: 0 },
  ], (x) => {
    const L = x.length || 0;
    const vd = n(x.volts) > 0 && L > 0
      ? (size) => (CEC.R_OHM_PER_KM[x.material]?.[size] == null ? null : CEC.voltageDrop({ volts: n(x.volts), phase: Number(x.phase), amps: n(x.amps), lengthM: L, size, material: x.material }))
      : null;
    const r = CEC.sizeConductor({
      amps: n(x.amps), continuous: x.continuous, rated100: x.rated100, material: x.material,
      terminationC: x.termination === 'auto' ? null : Number(x.termination), insulationC: Number(x.insulation),
      ambientC: x.ambientC == null ? 30 : n(x.ambientC), ccc: n(x.ccc) || 3, freeAir: x.freeAir, maxVdPct: n(x.maxVdPct) || 3, vd,
    });
    if (!r.size) return result({ label: 'No single conductor works', tone: 'fail', badge: 'Check', lines: [r.error] });
    const bond = CEC.bondingConductor(r.ocpd);
    return [
      result({
        label: 'Conductor', value: r.label, unit: C.mat(x.material), tone: 'pass', badge: `Breaker ${r.ocpd} A`,
        sub: `${CEC.AREA_MM2[r.size]} mm² · governed by ${r.governedBy}${r.vd ? ` · drop ${num(r.vd.percent, 2)}%` : ''}`,
        lines: r.reasons,
      }),
      h('div', { class: 'calc-minis' },
        mini(`Usable ampacity (${r.table})`, `${num(r.usableAmpacity, 1)} A`),
        bond ? mini('Bonding conductor (Table 16)', `${CEC.sizeLabel(bond.cu)} Cu / ${CEC.sizeLabel(bond.al)} Al`) : null),
      r.rejected?.length ? h('div', { class: 'card flat calc-rejected' },
        h('div', { class: 'calc-label' }, 'Why not smaller'),
        h('ul', { class: 'calc-why' }, r.rejected.slice(-3).map((t) => h('li', null, h('strong', null, CEC.sizeLabel(t.size) + ': '), t.why.join('; '))))) : null,
      refs(`${r.table}`, 'Tables 5A, 5C', 'Rules 4-004, 4-006, 8-104, 14-104', vd ? 'Rule 8-102' : null),
    ];
  });
}

function cecConduit() {
  const types = Object.keys(CEC.CONDUCTOR_TYPES);
  const D = { conduitType: 'EMT', tradeSize: '21', s1: '12', i1: types[0], c1: 4, s2: '12', i2: types[0], c2: 1, s3: '10', i3: types[0], c3: 0 };
  return liveCalc('conduit', D, (v) => {
    const row = (k) => [
      { label: `Group ${k}: size`, name: 's' + k, type: 'select', value: v['s' + k], options: CEC.SIZES.map((s) => ({ value: s, label: CEC.sizeLabel(s) })) },
      { label: 'Type', name: 'i' + k, type: 'select', value: v['i' + k], options: types.map((t) => ({ value: t, label: CEC.CONDUCTOR_TYPES[t].label })) },
      { label: 'Count', name: 'c' + k, type: 'number', value: v['c' + k], min: 0, step: 1 },
    ];
    return [
      { label: 'Conduit', name: 'conduitType', type: 'select', value: v.conduitType, options: Object.entries(CEC.CONDUIT_TYPES).map(([k, c]) => ({ value: k, label: c.label })) },
      { label: 'Trade size', name: 'tradeSize', type: 'select', value: v.tradeSize, options: CEC.TRADE_SIZES.map((t) => ({ value: t, label: `${t} (${CEC.TRADE_SIZE_IN[t]}")` })) },
      ...row(1), ...row(2), ...row(3),
    ];
  }, (x) => {
    const wires = [1, 2, 3].map((k) => ({ size: x['s' + k], insulation: x['i' + k], count: n(x['c' + k]) })).filter((w) => w.count > 0);
    const r = CEC.conduitFill({ conduitType: x.conduitType, tradeSize: x.tradeSize, wires });
    const min = wires.length ? CEC.minConduit({ conduitType: x.conduitType, wires }) : null;
    const first = wires[0];
    const pct = Math.min(100, (r.fillPct / r.allowedPct) * 100);
    const ct = CEC.CONDUIT_TYPES[x.conduitType];
    return [
      result({
        label: `Fill, ${x.tradeSize} ${ct.label}`, value: num(r.fillPct, 1), unit: '%', tone: r.pass ? 'pass' : 'fail', badge: r.pass ? `≤ ${r.allowedPct}% allowed` : `Over ${r.allowedPct}%`,
        sub: `${areaTxt(r.wireArea)} of ${areaTxt(r.allowedArea)} allowed (${areaTxt(r.conduitArea)} inside)`,
        lines: [
          `${r.count} conductor${r.count === 1 ? '' : 's'}: ${r.allowedPct}% limit (Table 8, Rule 12-910).`,
          r.missing.length ? `No area data for ${r.missing.join(', ')}: left out.` : null,
        ],
        children: h('div', { class: 'progress calc-bar', role: 'img', 'aria-label': `${num(r.fillPct, 1)}% of ${r.allowedPct}%` }, h('i', { style: { width: pct + '%', background: r.pass ? '' : 'var(--danger)' } })),
      }),
      h('div', { class: 'calc-minis' },
        mini(`Smallest ${ct.label}`, min ? `${min.tradeSize} (${CEC.TRADE_SIZE_IN[min.tradeSize]}") · ${num(min.fillPct, 1)}%` : wires.length ? 'over 103' : '—'),
        first ? mini(`Max ${CEC.sizeLabel(first.size)} ${CEC.CONDUCTOR_TYPES[first.insulation].label} in ${x.tradeSize}`, String(CEC.maxConductors({ conduitType: x.conduitType, tradeSize: x.tradeSize, size: first.size, insulation: first.insulation }))) : null),
      refs('Rule 12-910', 'Table 8 (fill %)', `${ct.table} (conduit area)`, `${CEC.CONDUCTOR_TYPES[first?.insulation || types[0]].table} (conductor area)`),
    ];
  });
}

function cecBox() {
  const boxes = CEC.BOXES;
  const D = { box: 'dev-2.5', custom: 0, extra: 0, s1: '14', c1: 4, s2: '12', c2: 0, devices: 1, connectors: 2, studs: 0 };
  return liveCalc('box', D, (v) => [
    { label: 'Box (Table 23)', name: 'box', type: 'select', value: v.box, options: [...boxes.map((b) => ({ value: b.id, label: `${b.name} (${num(b.volumeML, 0)} mL)` })), { value: 'custom', label: 'Other: enter volume' }], span: true },
    { label: 'Box volume if other (mL)', name: 'custom', type: 'number', value: v.custom, step: 'any', min: 0 },
    { label: 'Extension ring / raised cover (mL)', name: 'extra', type: 'number', value: v.extra, step: 'any', min: 0, hint: 'Marked volume adds to the box' },
    { label: 'Conductors, size', name: 's1', type: 'select', value: v.s1, options: Object.keys(CEC.TABLE_22).map((s) => ({ value: s, label: `${s} AWG` })) },
    { label: 'Count', name: 'c1', type: 'number', value: v.c1, min: 0, step: 1, hint: CEC.BOX_RULES.countHint },
    { label: 'More conductors, size', name: 's2', type: 'select', value: v.s2, options: Object.keys(CEC.TABLE_22).map((s) => ({ value: s, label: `${s} AWG` })) },
    { label: 'Count', name: 'c2', type: 'number', value: v.c2, min: 0, step: 1 },
    { label: 'Wiring devices (straps)', name: 'devices', type: 'number', value: v.devices, min: 0, step: 1 },
    { label: 'Wire connectors (marrettes)', name: 'connectors', type: 'number', value: v.connectors, min: 0, step: 1, hint: 'Each pair counts as 1 conductor' },
    { label: 'Fixture studs / hickeys', name: 'studs', type: 'number', value: v.studs, min: 0, step: 1 },
  ], (x) => {
    const b = boxes.find((y) => y.id === x.box);
    const boxML = x.box === 'custom' ? n(x.custom) : b?.volumeML || 0;
    const r = CEC.boxFill({
      conductors: [{ size: x.s1, count: n(x.c1) }, { size: x.s2, count: n(x.c2) }],
      devices: n(x.devices), connectors: n(x.connectors), studs: n(x.studs), boxML, extraML: n(x.extra),
    });
    return [
      result({
        label: 'Box fill', value: num(r.requiredML, 1), unit: `of ${num(r.availableML, 1)} mL`,
        tone: r.pass == null ? 'warn' : r.pass ? 'pass' : 'fail', badge: r.pass == null ? 'Enter a box volume' : r.pass ? 'Fits' : 'Too full',
        sub: r.pass === false ? `Needs ${volTxt(r.requiredML - r.availableML)} more: a deeper box or an extension ring.` : imperial() ? `${num(r.requiredML / ML_PER_IN3, 2)} of ${num(r.availableML / ML_PER_IN3, 2)} in³` : null,
        lines: [...CEC.BOX_RULES.summary, r.largest && r.availableML > 0 ? `This box holds up to ${r.maxConductors} × ${r.largest} AWG (Table 23 method).` : null],
      }),
      ui.table({
        columns: [
          { key: 'label', label: 'Item' },
          { key: 'count', label: 'Counts as', align: 'right', render: (i) => num(i.count, 0) },
          { key: 'each', label: 'mL each', align: 'right', render: (i) => num(i.each, 1) },
          { key: 'volume', label: 'mL', align: 'right', render: (i) => num(i.volume, 1) },
        ],
        rows: r.items,
      }),
      refs('Rule 12-3034', 'Table 22 (space per conductor)', 'Table 23 (box volumes)'),
    ];
  });
}

function cecLoad(rerender) {
  const D = { mode: 'single', ground: 120, above: 0, basement: 100, basementTall: true, heatW: 0, centralHeat: false, acW: 3500, interlocked: false, rangeW: 12000, tanklessW: 0, evseW: 0, evems: false, evemsW: 0,
    dryerW: 5000, whW: 3000, dwW: 0, other1: 0, other2: 0, units: 12, unitArea: 70, unitHeatW: 5000, unitAcW: 0, unitRangeW: 12000, unitOtherW: 0, unitEvW: 0, commonW: 20000, aptVolts: 208, aptPhase: '3' };
  const v0 = saved('load', D);
  if (v0.mode === 'apartment') return cecApartment(rerender, D);
  return liveCalc('load', D, (v) => [
    { label: 'Building', name: 'mode', type: 'select', value: v.mode, options: [{ value: 'single', label: 'Single dwelling (Rule 8-200)' }, { value: 'apartment', label: 'Apartment building (Rule 8-202)' }], span: true },
    { label: 'Ground floor area', name: 'ground', qty: 'area', value: v.ground },
    { label: 'Floors above, living area', name: 'above', qty: 'area', value: v.above },
    { label: 'Basement area', name: 'basement', qty: 'area', value: v.basement },
    { label: 'Basement headroom 1.8 m or more', name: 'basementTall', type: 'checkbox', value: v.basementTall },
    { label: 'Electric space heating (W)', name: 'heatW', type: 'number', value: v.heatW, min: 0, step: 'any' },
    { label: 'Central heat (furnace, duct heater): 100%', name: 'centralHeat', type: 'checkbox', value: v.centralHeat },
    { label: 'Air conditioning / heat pump (W)', name: 'acW', type: 'number', value: v.acW, min: 0, step: 'any' },
    { label: 'Heat and A/C never run together', name: 'interlocked', type: 'checkbox', value: v.interlocked },
    { label: 'Range (W, 0 = none)', name: 'rangeW', type: 'number', value: v.rangeW, min: 0, step: 'any' },
    { label: 'Tankless water heater, hot tub, pool heater (W)', name: 'tanklessW', type: 'number', value: v.tanklessW, min: 0, step: 'any' },
    { label: 'EV charger (W)', name: 'evseW', type: 'number', value: v.evseW, min: 0, step: 'any', hint: '48 A × 240 V = 11,520 W' },
    { label: 'EV energy management (EVEMS)', name: 'evems', type: 'checkbox', value: v.evems },
    { label: 'EVEMS limit (W)', name: 'evemsW', type: 'number', value: v.evemsW, min: 0, step: 'any' },
    { label: 'Dryer (W)', name: 'dryerW', type: 'number', value: v.dryerW, min: 0, step: 'any' },
    { label: 'Water heater, tank (W)', name: 'whW', type: 'number', value: v.whW, min: 0, step: 'any' },
    { label: 'Dishwasher (W)', name: 'dwW', type: 'number', value: v.dwW, min: 0, step: 'any' },
    { label: 'Other load (W)', name: 'other1', type: 'number', value: v.other1, min: 0, step: 'any' },
    { label: 'Other load (W)', name: 'other2', type: 'number', value: v.other2, min: 0, step: 'any' },
  ], (x) => {
    const areaM2 = CEC.livingArea({ groundM2: x.ground, aboveM2: x.above, basementM2: x.basementTall ? x.basement : 0 }, { province });
    const r = CEC.singleDwelling({
      areaM2, areaNoBasementM2: (x.ground || 0) + (x.above || 0), heatW: n(x.heatW), centralHeat: x.centralHeat, acW: n(x.acW), interlocked: x.interlocked,
      rangeW: n(x.rangeW), tanklessW: [n(x.tanklessW)], evseW: [n(x.evseW)], evems: x.evems, evemsW: n(x.evemsW),
      otherW: [n(x.dryerW), n(x.whW), n(x.dwW), n(x.other1), n(x.other2)], volts: 240,
    }, { province });
    const cu = CEC.minConductorForAmps(r.service, 'cu', 75), al = CEC.minConductorForAmps(r.service, 'al', 75);
    const t39 = CEC.table39(r.service, { province });
    return [
      result({
        label: 'Single dwelling, Rule 8-200', value: ui.fmtNum(Math.ceil(r.amps)), unit: 'A @ 240 V', tone: 'pass', badge: `${r.service} A service`,
        sub: `${ui.fmtNum(Math.round(r.totalW))} W calculated · living area ${imperial() ? `${ui.fmtNum(areaM2 / FT2)} ft²` : `${ui.fmtNum(areaM2, 1)} m²`} (Rule 8-110)`,
        children: h('table', { class: 'calc-lines' }, h('tbody', null, r.lines.map((l) => h('tr', { class: 'demand' },
          h('td', null, l.label, h('span', { class: 'muted' }, ` · ${l.rule}`)), h('td', { class: 'right num' }, ui.fmtNum(Math.round(l.w))))))),
      }),
      h('div', { class: 'calc-minis' },
        mini('Minimum, Rule 8-200(1)(b)', `${Math.round(r.minimumAmps)} A (${ui.fmtNum(r.minimumW)} W)`),
        mini(`Conductors for ${r.service} A at 75 °C (Tables 2, 4)`, `${cu ? CEC.sizeLabel(cu) + ' Cu' : '—'} / ${al ? CEC.sizeLabel(al) + ' Al' : '—'}`),
        t39 ? mini(`${province} Table 39, 90 °C conductors`, `${CEC.sizeLabel(t39.cu)} Cu (to ${t39.maxCu} A) / ${CEC.sizeLabel(t39.al)} Al (to ${t39.maxAl} A)`) : null),
      refs('Rules 8-200, 8-110, 8-106', 'Rule 62-118 for heating', t39 ? 'Ontario Rule 4-004(26) and Table 39' : 'Conductors from Tables 2 and 4 (Table 39 was deleted in 2021 outside Ontario)', 'not a continuous load (8-200(3))'),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'mode') { rerender(); return 'rerender'; } } });
}

function cecApartment(rerender, D) {
  return liveCalc('load', D, (v) => [
    { label: 'Building', name: 'mode', type: 'select', value: v.mode, options: [{ value: 'single', label: 'Single dwelling (Rule 8-200)' }, { value: 'apartment', label: 'Apartment building (Rule 8-202)' }], span: true },
    { label: 'Dwelling units', name: 'units', type: 'number', value: v.units, min: 1, step: 1 },
    { label: 'Living area per unit', name: 'unitArea', qty: 'area', value: v.unitArea },
    { label: 'Space heating per unit (W)', name: 'unitHeatW', type: 'number', value: v.unitHeatW, min: 0, step: 'any' },
    { label: 'A/C per unit (W)', name: 'unitAcW', type: 'number', value: v.unitAcW, min: 0, step: 'any' },
    { label: 'Range per unit (W)', name: 'unitRangeW', type: 'number', value: v.unitRangeW, min: 0, step: 'any' },
    { label: 'Other load over 1500 W per unit (W)', name: 'unitOtherW', type: 'number', value: v.unitOtherW, min: 0, step: 'any' },
    { label: 'EV charger per unit (W)', name: 'unitEvW', type: 'number', value: v.unitEvW, min: 0, step: 'any' },
    { label: 'Common-area loads (W)', name: 'commonW', type: 'number', value: v.commonW, min: 0, step: 'any', hint: 'Corridors, laundry, parkade, pumps' },
    { label: 'Service voltage', name: 'aptVolts', type: 'number', value: v.aptVolts, min: 1, step: 'any' },
    { label: 'Phase', name: 'aptPhase', type: 'select', value: v.aptPhase, options: PHASES },
  ], (x) => {
    const unit = { areaM2: x.unitArea || 0, heatW: n(x.unitHeatW), acW: n(x.unitAcW), rangeW: n(x.unitRangeW), otherW: [n(x.unitOtherW)], evseW: [n(x.unitEvW)] };
    const r = CEC.apartmentService({ units: Array.from({ length: Math.max(1, n(x.units)) }, () => unit), commonW: n(x.commonW), volts: n(x.aptVolts) || 208, phase: Number(x.aptPhase) }, { province });
    return [
      result({
        label: 'Apartment service, Rule 8-202', value: ui.fmtNum(Math.ceil(r.amps)), unit: `A @ ${n(x.aptVolts) || 208} V ${Number(x.aptPhase) === 3 ? '3φ' : '1φ'}`, tone: 'warn', badge: r.service ? `${r.service} A service` : 'Over 800 A',
        sub: `${ui.fmtNum(Math.round(r.totalW))} W calculated`,
        children: h('table', { class: 'calc-lines' }, h('tbody', null, r.lines.map((l) => h('tr', { class: 'demand' },
          h('td', null, l.label, h('span', { class: 'muted' }, ` · ${l.rule}`)), h('td', { class: 'right num' }, ui.fmtNum(Math.round(l.w))))))),
      }),
      h('p', { class: 'calc-note muted' }, 'Being checked against the 2024 code: the 25% band for the next 15 units, 10% for the rest, how Section 62 applies across units, and the 2024 EV demand factors for multi-unit buildings (docs/code/verify.md). Use for estimating only.'),
      refs('Rule 8-202', 'Section 62 for heating'),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'mode') { rerender(); return 'rerender'; } } });
}

function cecMotor(rerender) {
  const D = { phase: '3', hp: '10', volts: '575', nameplate: 0, sf: true };
  const v0 = saved('motor', D);
  const t = v0.phase === '1' ? CEC.TABLE_45 : CEC.TABLE_44;
  const hp = t.hp[v0.hp] ? v0.hp : Object.keys(t.hp)[0];
  const volts = t.volts.includes(Number(v0.volts)) ? v0.volts : String(t.volts[t.volts.length - 1]);
  return liveCalc('motor', { ...D, hp, volts }, (v) => [
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'Horsepower', name: 'hp', type: 'select', value: hp, options: Object.keys(t.hp).map((k) => ({ value: k, label: k + ' hp' })) },
    { label: 'Voltage', name: 'volts', type: 'select', value: volts, options: t.volts.map((y) => ({ value: String(y), label: y + ' V' })) },
    { label: 'Nameplate current (A, optional)', name: 'nameplate', type: 'number', value: v.nameplate, min: 0, step: 'any', hint: 'For the overload setting' },
    { label: 'Service factor 1.15+ or rise ≤ 40 °C', name: 'sf', type: 'checkbox', value: v.sf },
  ], (x) => {
    const r = CEC.motor({ hp: x.hp, volts: Number(x.volts), phase: Number(x.phase), nameplateA: n(x.nameplate), serviceFactor115: x.sf });
    if (!r) throw new Error('Pick a horsepower and voltage from the table.');
    return [
      result({ label: `Full-load current, ${r.table}`, value: num(r.flc, 1), unit: 'A', tone: 'pass', badge: `${x.hp} hp · ${x.volts} V`,
        sub: 'Size conductors and branch protection from the table current, not the nameplate.' }),
      h('div', { class: 'calc-minis' },
        mini('Conductors 125% FLC (Rule 28-106)', `${num(r.conductorAmps, 1)} A → ${r.conductor ? CEC.sizeLabel(r.conductor) + ' Cu' : '—'}`),
        mini(`Inverse-time breaker, max ${CEC.TABLE_29.inverseTimeBreaker}%`, `${num(r.breakerMax, 1)} A → ${r.breaker} A`),
        mini(`Time-delay fuse, max ${CEC.TABLE_29.timeDelayFuse}%`, `${num(r.tdFuseMax, 1)} A → ${r.tdFuse} A`),
        mini(`Non-time-delay fuse, max ${CEC.TABLE_29.nonTimeDelayFuse}%`, `${num(r.ntdFuseMax, 1)} A → ${r.ntdFuse} A`),
        mini(`Overload ${r.overloadPct}% (Rule 28-306)`, `${num(r.overloadMax, 1)} A max${n(x.nameplate) ? '' : ' (table FLC; enter the nameplate)'}`)),
      h('p', { class: 'calc-note muted' }, `Protection is the largest standard rating not above the Table 29 value (no next size up in Rule 28-200), 15 A minimum. If the motor won't start: breaker up to ${num(r.wontStart.inverseTimeBreaker, 1)} A, time-delay fuse up to ${num(r.wontStart.timeDelayFuse, 1)} A.`),
      refs(r.table, 'Rule 28-106', 'Table 29, Rule 28-200', 'Rule 28-306', 'conductors at 75 °C, Table 2'),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'phase') { rerender(); return 'rerender'; } } });
}

// ===========================================================================
// NEC 2023 (kept for companies that choose it). Lengths and areas still follow
// the user's units and are converted to feet for the NEC functions.
// ===========================================================================

const SIZE_OPTS = NEC.SIZES.map((s) => ({ value: s, label: NEC.sizeLabel(s) }));
const SMALL_SIZES = ['14', '12', '10', '8', '6'];
const toFt = (m) => (m || 0) / M_PER_FT;

function necVoltageDrop() {
  const D = { volts: 240, phase: '1', amps: 20, length: 30.48, size: '12', material: 'cu', maxPct: 3 };
  return liveCalc('vd', D, (v) => [
    { label: 'System voltage', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 1 },
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'Load (A)', name: 'amps', type: 'number', value: v.amps, step: 'any', min: 0 },
    { label: 'One-way length', name: 'length', qty: 'length', value: v.length },
    { label: 'Conductor', name: 'size', type: 'select', value: v.size, options: SIZE_OPTS },
    { label: 'Material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
    { label: 'Max drop (%)', name: 'maxPct', type: 'number', value: v.maxPct, step: 'any', min: 0, hint: '3% branch, 5% feeder + branch (210.19 IN No. 2)' },
  ], (x) => {
    if (x.material === 'al' && x.size === '14') throw new Error('14 AWG aluminum is not listed in Table 310.16. Pick 12 AWG or larger.');
    if (!(n(x.volts) > 0)) throw new Error('Enter a system voltage.');
    const lengthFt = toFt(x.length);
    const r = NEC.voltageDrop({ volts: n(x.volts), phase: Number(x.phase), amps: n(x.amps), lengthFt, size: x.size, material: x.material });
    const max = n(x.maxPct) || 3;
    const ok = r.percent <= max;
    const minSize = NEC.minSizeForVoltageDrop({ volts: n(x.volts), phase: Number(x.phase), amps: n(x.amps), lengthFt, material: x.material, maxPct: max });
    const maxLen = n(x.amps) > 0 ? NEC.maxLengthForVoltageDrop({ volts: n(x.volts), phase: Number(x.phase), amps: n(x.amps), size: x.size, material: x.material, maxPct: max }) : null;
    const formula = Number(x.phase) === 3 ? '1.732 × K × I × L ÷ CM' : '2 × K × I × L ÷ CM';
    return [
      result({
        label: 'Voltage drop', value: num(r.percent, 2), unit: '%', tone: ok ? 'pass' : 'fail', badge: ok ? `Within ${max}%` : `Over ${max}%`,
        sub: `${num(r.volts, 2)} V drop · ${num(r.endVolts, 1)} V at the load`,
        lines: [
          `${formula} = ${Number(x.phase) === 3 ? '1.732' : '2'} × ${NEC.K[x.material]} × ${n(x.amps)} × ${num(lengthFt, 1)} ft ÷ ${ui.fmtNum(r.cm)} = ${num(r.volts, 2)} V`,
          `K = ${NEC.K[x.material]} Ω·cmil/ft (${x.material === 'cu' ? 'copper' : 'aluminum'}); CM from Chapter 9 Table 8.`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Table 8 method', `${num(r.tableVolts, 2)} V · ${num(r.tablePercent, 2)}%`),
        mini(`Smallest within ${max}%`, minSize ? NEC.sizeLabel(minSize) : 'over 500 kcmil'),
        mini(`Max length, ${NEC.sizeLabel(x.size)}`, maxLen != null ? len(maxLen * M_PER_FT) : '—')),
    ];
  });
}

function necWire() {
  const D = { amps: 40, continuous: true, material: 'cu', tempRating: '75', insulationRating: '90', ambientC: 30, ccc: 3, volts: 240, phase: '1', length: 0, maxVdPct: 3 };
  return liveCalc('wire', D, (v) => [
    { label: 'Load (A)', name: 'amps', type: 'number', value: v.amps, step: 'any', min: 0 },
    { label: 'Continuous load (3 h+)', name: 'continuous', type: 'checkbox', value: v.continuous },
    { label: 'Material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
    { label: 'Termination rating', name: 'tempRating', type: 'select', value: v.tempRating, options: [{ value: '60', label: '60 °C (≤100 A, unmarked)' }, { value: '75', label: '75 °C' }], hint: '110.14(C)' },
    { label: 'Insulation rating', name: 'insulationRating', type: 'select', value: v.insulationRating, options: [{ value: '60', label: '60 °C (NM-B uses 60 °C ampacity)' }, { value: '75', label: '75 °C (THW, XHHW)' }, { value: '90', label: '90 °C (THHN/THWN-2)' }] },
    { label: 'Ambient (°C)', name: 'ambientC', type: 'number', value: v.ambientC, step: 'any' },
    { label: 'Current-carrying conductors', name: 'ccc', type: 'number', value: v.ccc, min: 1, step: 1 },
    { label: 'Voltage (for drop)', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 0 },
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'One-way length (0 = skip)', name: 'length', qty: 'length', value: v.length },
    { label: 'Max drop (%)', name: 'maxVdPct', type: 'number', value: v.maxVdPct, step: 'any', min: 0 },
  ], (x) => {
    const term = Number(x.tempRating), ins = Math.max(Number(x.insulationRating), 0);
    const r = NEC.sizeConductor({
      amps: n(x.amps), continuous: x.continuous, material: x.material, tempRating: Math.min(term, ins), insulationRating: ins,
      ambientC: x.ambientC == null ? 30 : n(x.ambientC), ccc: n(x.ccc) || 3, volts: n(x.volts), phase: Number(x.phase), lengthFt: Math.round(toFt(x.length) * 10) / 10, maxVdPct: n(x.maxVdPct) || 3,
    });
    if (!r.size) return result({ label: 'No single conductor works', tone: 'fail', badge: 'Check', lines: [r.error] });
    return [
      result({
        label: 'Conductor', value: r.label, unit: x.material === 'cu' ? 'Cu' : 'Al', tone: 'pass', badge: `Breaker ${r.ocpd} A`,
        sub: `Governed by ${r.governedBy}${r.vd ? ` · drop ${num(r.vd.percent, 2)}%` : ''}`,
        lines: r.reasons,
      }),
      r.rejected?.length ? h('div', { class: 'card flat calc-rejected' },
        h('div', { class: 'calc-label' }, 'Why not smaller'),
        h('ul', { class: 'calc-why' }, r.rejected.slice(-3).map((t) => h('li', null, h('strong', null, NEC.sizeLabel(t.size) + ': '), t.why.join('; '))))) : null,
    ];
  });
}

function necConduit() {
  const D = { conduitType: 'EMT', tradeSize: '3/4', s1: '12', i1: 'THHN', c1: 4, s2: '12', i2: 'THHN', c2: 1, s3: '10', i3: 'THHN', c3: 0 };
  const ins = Object.keys(NEC.TABLE_5).map((k) => ({ value: k, label: k }));
  return liveCalc('conduit', D, (v) => {
    const row = (k) => [
      { label: `Group ${k}: size`, name: 's' + k, type: 'select', value: v['s' + k], options: SIZE_OPTS },
      { label: 'Insulation', name: 'i' + k, type: 'select', value: v['i' + k], options: ins },
      { label: 'Count', name: 'c' + k, type: 'number', value: v['c' + k], min: 0, step: 1 },
    ];
    return [
      { label: 'Conduit', name: 'conduitType', type: 'select', value: v.conduitType, options: Object.keys(NEC.TABLE_4) },
      { label: 'Trade size', name: 'tradeSize', type: 'select', value: v.tradeSize, options: NEC.TRADE_SIZES.map((t) => ({ value: t, label: t + '"' })) },
      ...row(1), ...row(2), ...row(3),
    ];
  }, (x) => {
    const wires = [1, 2, 3].map((k) => ({ size: x['s' + k], insulation: x['i' + k], count: n(x['c' + k]) })).filter((w) => w.count > 0);
    const r = NEC.conduitFill({ conduitType: x.conduitType, tradeSize: x.tradeSize, wires });
    const min = wires.length ? NEC.minConduit({ conduitType: x.conduitType, wires }) : null;
    const first = wires[0];
    const pct = Math.min(100, (r.fillPct / r.allowedPct) * 100);
    return [
      result({
        label: `Fill, ${x.tradeSize}" ${x.conduitType}`, value: num(r.fillPct, 1), unit: '%', tone: r.pass ? 'pass' : 'fail', badge: r.pass ? `≤ ${r.allowedPct}% allowed` : `Over ${r.allowedPct}%`,
        sub: `${num(r.wireArea, 4)} in² of ${num(r.allowedArea, 4)} in² allowed (${num(r.conduitArea, 3)} in² total)`,
        lines: [
          `${r.count} conductor${r.count === 1 ? '' : 's'}: ${r.count <= 1 ? '53%' : r.count === 2 ? '31%' : '40%'} limit (Chapter 9, Table 1).`,
          'Areas from Chapter 9 Table 4 (conduit) and Table 5 (conductors).',
        ],
        children: h('div', { class: 'progress calc-bar', role: 'img', 'aria-label': `${num(r.fillPct, 1)}% of ${r.allowedPct}%` }, h('i', { style: { width: pct + '%', background: r.pass ? '' : 'var(--danger)' } })),
      }),
      h('div', { class: 'calc-minis' },
        mini(`Smallest ${x.conduitType}`, min ? `${min.tradeSize}" (${num(min.fillPct, 1)}%)` : wires.length ? 'over 4"' : '—'),
        first ? mini(`Max ${NEC.sizeLabel(first.size)} ${first.insulation} in ${x.tradeSize}"`, String(NEC.maxConductors({ conduitType: x.conduitType, tradeSize: x.tradeSize, size: first.size, insulation: first.insulation }))) : null),
    ];
  });
}

function necBox() {
  const D = { box: '5', custom: 0, extra: 0, s1: '12', c1: 4, s2: '14', c2: 0, devices: 1, deviceSize: '12', clamps: true, fittings: 0, egc: 2, egcSize: '12' };
  const boxes = [...NEC.STANDARD_BOXES.map((b, i) => ({ value: String(i), label: `${b.name} (${b.volume} in³)` })), { value: 'custom', label: 'Other (enter volume)' }];
  const ss = SMALL_SIZES.map((s) => ({ value: s, label: `${s} AWG` }));
  return liveCalc('box', D, (v) => [
    { label: 'Box', name: 'box', type: 'select', value: v.box, options: boxes, span: true },
    { label: 'Box volume if other (in³)', name: 'custom', type: 'number', value: v.custom, step: 'any', min: 0 },
    { label: 'Plaster ring / extension (in³)', name: 'extra', type: 'number', value: v.extra, step: 'any', min: 0 },
    { label: 'Conductors, size', name: 's1', type: 'select', value: v.s1, options: ss },
    { label: 'Count', name: 'c1', type: 'number', value: v.c1, min: 0, step: 1, hint: 'Each in and out; unbroken loop ≥12" counts 2' },
    { label: 'More conductors, size', name: 's2', type: 'select', value: v.s2, options: ss },
    { label: 'Count', name: 'c2', type: 'number', value: v.c2, min: 0, step: 1 },
    { label: 'Devices (yokes)', name: 'devices', type: 'number', value: v.devices, min: 0, step: 1 },
    { label: 'Largest conductor on device', name: 'deviceSize', type: 'select', value: v.deviceSize, options: ss },
    { label: 'Internal cable clamps', name: 'clamps', type: 'checkbox', value: v.clamps },
    { label: 'Support fittings (studs, hickeys)', name: 'fittings', type: 'number', value: v.fittings, min: 0, step: 1 },
    { label: 'Grounding conductors', name: 'egc', type: 'number', value: v.egc, min: 0, step: 1 },
    { label: 'Largest ground', name: 'egcSize', type: 'select', value: v.egcSize, options: ss },
  ], (x) => {
    const boxVolume = x.box === 'custom' ? n(x.custom) : NEC.STANDARD_BOXES[Number(x.box)]?.volume || 0;
    const r = NEC.boxFill({
      conductors: [{ size: x.s1, count: n(x.c1) }, { size: x.s2, count: n(x.c2) }],
      clamps: x.clamps, supportFittings: n(x.fittings),
      devices: Array.from({ length: n(x.devices) }, () => ({ size: x.deviceSize })),
      grounds: [{ size: x.egcSize, count: n(x.egc) }], boxVolume, extraVolume: n(x.extra),
    });
    return [
      result({
        label: 'Box fill', value: num(r.required, 2), unit: `of ${num(r.available, 2)} in³`,
        tone: r.pass == null ? 'warn' : r.pass ? 'pass' : 'fail', badge: r.pass == null ? 'Enter a box volume' : r.pass ? 'Fits' : 'Too full',
        sub: r.pass === false ? `Needs ${num(r.required - r.available, 2)} in³ more: a deeper box or an extension ring.` : null,
        lines: ['NEC 314.16(B): volumes per Table 314.16(B)(1); yokes count 2; clamps 1; up to 4 grounds count 1, each extra ¼.'],
      }),
      ui.table({
        columns: [
          { key: 'label', label: 'Item' },
          { key: 'count', label: 'Allowances', align: 'right', render: (i) => num(i.count, 2) },
          { key: 'each', label: 'in³ each', align: 'right', render: (i) => num(i.each, 2) },
          { key: 'volume', label: 'in³', align: 'right', render: (i) => num(i.volume, 2) },
        ],
        rows: r.items,
      }),
    ];
  });
}

function necLoad() {
  const D = { area: 2000 * FT2, sa: 2, laundry: 1, rangeKW: 12, dryerVA: 5000, wh: 4500, dw: 1200, disp: 900, micro: 0, other1: 0, other2: 0, heatVA: 0, acVA: 5000, ev1: 0, ev2: 0, motorVA: 0 };
  return liveCalc('load', D, (v) => [
    { label: 'Living area', name: 'area', qty: 'area', value: v.area },
    { label: 'Small appliance circuits', name: 'sa', type: 'number', value: v.sa, min: 2, step: 1 },
    { label: 'Laundry circuits', name: 'laundry', type: 'number', value: v.laundry, min: 1, step: 1 },
    { label: 'Range (kW nameplate)', name: 'rangeKW', type: 'number', value: v.rangeKW, min: 0, step: 'any' },
    { label: 'Dryer (VA, 0 = gas)', name: 'dryerVA', type: 'number', value: v.dryerVA, min: 0, step: 'any' },
    { label: 'Water heater (VA)', name: 'wh', type: 'number', value: v.wh, min: 0, step: 'any' },
    { label: 'Dishwasher (VA)', name: 'dw', type: 'number', value: v.dw, min: 0, step: 'any' },
    { label: 'Disposal (VA)', name: 'disp', type: 'number', value: v.disp, min: 0, step: 'any' },
    { label: 'Microwave / hood (VA)', name: 'micro', type: 'number', value: v.micro, min: 0, step: 'any' },
    { label: 'Other fixed appliance (VA)', name: 'other1', type: 'number', value: v.other1, min: 0, step: 'any' },
    { label: 'Other fixed appliance (VA)', name: 'other2', type: 'number', value: v.other2, min: 0, step: 'any' },
    { label: 'Electric heat (VA)', name: 'heatVA', type: 'number', value: v.heatVA, min: 0, step: 'any' },
    { label: 'Air conditioning (VA)', name: 'acVA', type: 'number', value: v.acVA, min: 0, step: 'any' },
    { label: 'EV charger 1 (VA)', name: 'ev1', type: 'number', value: v.ev1, min: 0, step: 'any', hint: '48 A charger = 11,520 VA' },
    { label: 'EV charger 2 (VA)', name: 'ev2', type: 'number', value: v.ev2, min: 0, step: 'any' },
    { label: 'Largest motor (VA, optional)', name: 'motorVA', type: 'number', value: v.motorVA, min: 0, step: 'any', hint: 'Adds 25% (220.50)' },
  ], (x) => {
    const appliances = [['Water heater', x.wh], ['Dishwasher', x.dw], ['Disposal', x.disp], ['Microwave/hood', x.micro], ['Other', x.other1], ['Other', x.other2]]
      .map(([name, va]) => ({ name, va: n(va) }));
    const input = {
      sqft: Math.round((x.area || 0) / FT2), smallApplianceCircuits: n(x.sa) || 2, laundryCircuits: n(x.laundry) || 1, appliances,
      dryerVA: n(x.dryerVA), rangeKW: n(x.rangeKW), heatVA: n(x.heatVA), acVA: n(x.acVA), evVA: [n(x.ev1), n(x.ev2)], largestMotorVA: n(x.motorVA),
    };
    const std = NEC.dwellingLoadCalc(input);
    const opt = NEC.dwellingLoadOptional(input);
    const card = (r, title) => result({
      label: title, value: ui.fmtNum(Math.ceil(r.amps)), unit: 'A @ 240 V', tone: 'pass', badge: `${r.service} A service`,
      sub: `${ui.fmtNum(Math.round(r.totalVA))} VA calculated load`,
      children: h('table', { class: 'calc-lines' }, h('tbody', null, r.lines.map((l) => h('tr', { class: l.demand ? 'demand' : null },
        h('td', null, l.label, h('span', { class: 'muted' }, ` · ${l.rule}`)), h('td', { class: 'right num' }, ui.fmtNum(Math.round(l.va))))))),
    });
    return [
      card(std, 'Standard method (Art. 220 Part III)'),
      card(opt, 'Optional method (220.82)'),
      h('p', { class: 'calc-note muted' }, 'NEC works in square feet: the area is converted. Service size is the next standard rating at or above the calculated load, 100 A minimum (230.79(C)).'),
    ];
  });
}

function necMotor(rerender) {
  const D = { phase: '3', hp: '10', volts: '460' };
  const v0 = saved('motor', D);
  const t = v0.phase === '1' ? NEC.TABLE_430_248 : NEC.TABLE_430_250;
  const hp = t.hp[v0.hp] ? v0.hp : Object.keys(t.hp)[0];
  const volts = t.volts.includes(Number(v0.volts)) ? v0.volts : String(t.volts[t.volts.length - 1]);
  return liveCalc('motor', { ...D, hp, volts }, (v) => [
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: PHASES },
    { label: 'Horsepower', name: 'hp', type: 'select', value: hp, options: Object.keys(t.hp).map((k) => ({ value: k, label: k + ' hp' })) },
    { label: 'Voltage', name: 'volts', type: 'select', value: volts, options: t.volts.map((y) => ({ value: String(y), label: y + ' V' })) },
  ], (x) => {
    const r = NEC.motorFLC({ hp: x.hp, volts: Number(x.volts), phase: Number(x.phase) });
    if (!r) throw new Error('Pick a horsepower and voltage from the table.');
    return [
      result({
        label: `Full-load current, Table ${r.table}`, value: num(r.flc, 1), unit: 'A', tone: 'pass', badge: `${x.hp} hp · ${x.volts} V`,
        sub: 'Use the table FLC, not the nameplate, to size conductors and short-circuit protection (430.6(A)(1)).',
      }),
      h('div', { class: 'calc-minis' },
        mini('Conductor 125% FLC (430.22)', `${num(r.conductorAmps, 1)} A → ${r.conductor ? NEC.sizeLabel(r.conductor) + ' Cu' : '—'}`),
        mini('Inverse-time breaker, max 250%', `${num(r.breakerMax, 1)} A → ${r.breaker} A`),
        mini('Dual-element fuse, max 175%', `${num(r.fuseMax, 1)} A → ${r.fuse} A`)),
      h('p', { class: 'calc-note muted' }, 'Breaker and fuse are Table 430.52 maximums with the next standard size up (430.52(C)(1) Ex. 1). Overload protection is sized from the nameplate (430.32).'),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'phase') { rerender(); return 'rerender'; } } });
}

// ===========================================================================
// Code-neutral
// ===========================================================================

function ohmsTab() {
  // Use whichever two values were typed most recently.
  let order = ['v', 'i'];
  const tracker = (vals, e) => {
    const name = e?.target?.name;
    if (name && ['v', 'i', 'r', 'p'].includes(name)) {
      order = order.filter((k) => k !== name);
      if (vals[name] != null) order.push(name);
    }
  };
  return liveCalc('ohms', { v: 120, i: 10, r: '', p: '' }, (v) => [
    { label: 'Voltage V (volts)', name: 'v', type: 'number', value: v.v, step: 'any' },
    { label: 'Current I (amps)', name: 'i', type: 'number', value: v.i, step: 'any' },
    { label: 'Resistance R (ohms)', name: 'r', type: 'number', value: v.r, step: 'any' },
    { label: 'Power P (watts)', name: 'p', type: 'number', value: v.p, step: 'any' },
  ], (x) => {
    const filled = ['v', 'i', 'r', 'p'].filter((k) => x[k] != null);
    const use = [...order.filter((k) => x[k] != null), ...filled].filter((k, i, a) => a.indexOf(k) === i).slice(-2);
    if (use.length < 2) return result({ label: 'Enter any two values', tone: 'warn', lines: ['Fill in two of V, I, R or P. The newest two you typed are used.'] });
    const r = NEC.ohmsLaw(Object.fromEntries(use.map((k) => [k, x[k]])));
    return [
      result({ label: `From ${use.map((k) => k.toUpperCase()).join(' and ')}`, tone: 'pass', lines: ['V = I × R · P = V × I = I² × R = V² ÷ R (DC or resistive AC loads).'] }),
      h('div', { class: 'calc-minis four' },
        mini('Voltage', `${num(r.v, 3)} V`), mini('Current', `${num(r.i, 3)} A`),
        mini('Resistance', `${num(r.r, 3)} Ω`), mini('Power', `${num(r.p, 1)} W`)),
    ];
  }, { onChange: tracker });
}

function threePhaseTab() {
  const cec = book === 'CEC-2024';
  const D = { mode: 'kva', volts: cec ? 600 : 208, kva: 30, kw: 0, pf: 0.9, amps: 0, continuous: true };
  return liveCalc('3ph', D, (v) => [
    { label: 'Line-to-line voltage', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 1, hint: cec ? '208 or 600 V (CSA C235)' : '208 or 480 V' },
    { label: 'Calculate from', name: 'mode', type: 'select', value: v.mode, options: [{ value: 'kva', label: 'kVA' }, { value: 'kw', label: 'kW and power factor' }, { value: 'amps', label: 'Amps' }] },
    { label: 'kVA', name: 'kva', type: 'number', value: v.kva, step: 'any', min: 0 },
    { label: 'kW', name: 'kw', type: 'number', value: v.kw, step: 'any', min: 0 },
    { label: 'Power factor', name: 'pf', type: 'number', value: v.pf, step: 'any', min: 0.1, max: 1 },
    { label: 'Amps', name: 'amps', type: 'number', value: v.amps, step: 'any', min: 0 },
    { label: 'Continuous load', name: 'continuous', type: 'checkbox', value: v.continuous },
  ], (x) => {
    if (!(n(x.volts) > 0)) throw new Error('Enter a voltage.');
    const r = x.mode === 'amps' ? NEC.threePhase({ volts: n(x.volts), amps: n(x.amps), pf: n(x.pf) || 1 })
      : x.mode === 'kw' ? NEC.threePhase({ volts: n(x.volts), kw: n(x.kw), pf: n(x.pf) || 1 })
        : NEC.threePhase({ volts: n(x.volts), kva: n(x.kva), pf: n(x.pf) || 1 });
    const breaker = cec ? CEC.nextStandardRating(r.amps / (x.continuous ? 0.8 : 1)) : NEC.suggestBreaker(r.amps, x.continuous);
    return [
      result({
        label: x.mode === 'amps' ? 'Apparent power' : 'Line current', value: x.mode === 'amps' ? num(r.kva, 2) : num(r.amps, 1), unit: x.mode === 'amps' ? 'kVA' : 'A',
        tone: 'pass', badge: breaker ? `Breaker ${breaker} A` : null,
        lines: ['I = VA ÷ (√3 × V). kVA = kW ÷ PF.', cec
          ? (x.continuous ? 'Continuous load at 80% of the breaker (Rule 8-104(6)), next standard rating.' : 'Breaker at the next standard rating (Rule 14-104, Table 13).')
          : (x.continuous ? 'Breaker at 125% for a continuous load, next standard size (240.6(A)).' : 'Breaker at the next standard size (240.6(A)).')],
      }),
      h('div', { class: 'calc-minis' }, mini('Amps', `${num(r.amps, 2)} A`), mini('kVA', num(r.kva, 2)), mini('kW', num(r.kw, 2)),
        mini('Same load single phase', `${num((r.kva * 1000) / n(x.volts), 1)} A @ ${n(x.volts)} V`)),
    ];
  });
}

// Breaker / panelboard interrupting-rating (kAIC) selector — code-book-neutral. Logic in lib/breaker-ka.js
// (a faithful port of the field tool). Defaults match the tool's opening state.
const KA_TONE = { g: 'pass', y: 'warn', r: 'fail' };
function breakerKaTab() {
  return liveCalc('ka', { building: 'res', location: 'branch_far', xfmr: 'small', distance: 'close', conductor: 'small', source: 'weak', motor: 'no' }, (v) => [
    { label: 'Building / installation type', name: 'building', type: 'select', value: v.building, options: KA_OPTIONS.building },
    { label: 'Where is the breaker?', name: 'location', type: 'select', value: v.location, options: KA_OPTIONS.location },
    { label: 'Transformer feeding the service', name: 'xfmr', type: 'select', value: v.xfmr, options: KA_OPTIONS.xfmr },
    { label: 'Distance from transformer / service to panel', name: 'distance', type: 'select', value: v.distance, options: KA_OPTIONS.distance },
    { label: 'Feeder / service conductors', name: 'conductor', type: 'select', value: v.conductor, options: KA_OPTIONS.conductor },
    { label: 'Utility source', name: 'source', type: 'select', value: v.source, options: KA_OPTIONS.source },
    { label: 'Large motor loads or generators?', name: 'motor', type: 'select', value: v.motor, options: KA_OPTIONS.motor },
  ], (x) => {
    const r = recommendBreakerKa(x);
    const cec = book === 'CEC-2024';
    const table = h('div', { class: 'calc-ka-ref' },
      h('div', { class: 'calc-label' }, 'Standard ratings used'),
      h('table', { class: 'calc-ka-table' },
        h('thead', null, h('tr', null, h('th', null, 'Rating'), h('th', null, 'Use it for'))),
        h('tbody', null, KA_REFERENCE.map((row) => h('tr', { class: parseInt(row.rating, 10) === r.ratingKa ? 'active' : null },
          h('td', null, h('strong', null, row.rating)), h('td', null, row.use))))));
    return [
      result({
        label: 'Recommended minimum interrupting rating',
        value: r.engineeringReview ? '65+' : String(r.ratingKa), unit: 'kA',
        tone: KA_TONE[r.level] || 'pass',
        badge: r.engineeringReview ? 'Engineering review' : null,
        sub: `Specify ${r.rating} for the breaker and panelboard.`,
        lines: r.reasons,
        children: table,
      }),
      refs(cec ? 'CEC 2024 Rule 14-012' : 'NEC 2023 110.9 / 110.10', 'Conservative selection aid — not a short-circuit study'),
      h('p', { class: 'calc-disclaimer' }, ui.icon('info', 16),
        ' For permit-final or critical installations, verify with the utility’s available fault current, a short-circuit calculation, and manufacturer series-rated combination listings where applicable.'),
    ];
  });
}

// Recessed ("pot") light layout. Code-neutral: the spacing rule-of-thumb and
// the brightness (footcandle) method aren't in the CEC or NEC. Math in
// lib/lighting.js; the same engine lays out a room on the drawing canvas.
const POTLIGHT_ROOMS = {
  kitchen: 'Kitchen', living: 'Living / family', dining: 'Dining', bedroom: 'Bedroom',
  bathroom: 'Bathroom', hallway: 'Hallway', laundry: 'Laundry', garage: 'Garage',
  basement: 'Basement', other: 'Other room',
};
const DRIVER_NOTE = {
  spacing: 'Count set by even spacing for the ceiling height.',
  brightness: 'Count set by the light level — the room needs more than an even grid alone.',
  manual: 'Count set by you; spacing re-solved to stay even.',
};

function potlightTab(rerender) {
  const D = { length: 4.27, width: 3.66, ceiling: 2.44, room: 'living', fc: DEFAULT_TARGET_FC, fixture: '4in', lumens: DEFAULT_LUMENS, count: '' };
  return liveCalc('potlight', D, (v) => [
    { label: 'Room length', name: 'length', qty: 'length', value: v.length },
    { label: 'Room width', name: 'width', qty: 'length', value: v.width },
    { label: 'Ceiling height', name: 'ceiling', qty: 'length', value: v.ceiling, hint: 'Spacing ≈ ceiling height ÷ 2' },
    { label: 'Room', name: 'room', type: 'select', value: v.room, options: [...Object.entries(POTLIGHT_ROOMS).map(([k, l]) => ({ value: k, label: `${l} · ${TARGET_FC[k]} fc` })), { value: 'custom', label: 'Custom light level' }] },
    v.room === 'custom' ? { label: 'Target light level (fc)', name: 'fc', type: 'number', value: v.fc, min: 1, step: 'any', hint: 'Footcandles: kitchen ~40, living ~20, bedroom ~15' } : null,
    { label: 'Fixture', name: 'fixture', type: 'select', value: v.fixture, options: [...FIXTURES.map((f) => ({ value: f.id, label: `${f.label} · ${f.lumens} lm` })), { value: 'custom', label: 'Custom lumens' }] },
    v.fixture === 'custom' ? { label: 'Lumens per light', name: 'lumens', type: 'number', value: v.lumens, min: 1, step: 'any' } : null,
    { label: 'Number of lights', name: 'count', type: 'number', value: v.count, min: 0, step: 1, hint: 'Blank = recommended. Type a number to override and the spacing re-solves.' },
  ], (x) => {
    const L = x.length ?? 0, W = x.width ?? 0;
    if (!(L > 0) || !(W > 0)) return result({ label: 'Enter the room size', tone: 'warn', lines: ['Give the room length and width to lay out the pot lights.'] });
    const targetFc = x.room === 'custom' ? (n(x.fc) || DEFAULT_TARGET_FC) : (TARGET_FC[x.room] ?? DEFAULT_TARGET_FC);
    const lumens = x.fixture === 'custom' ? (n(x.lumens) || DEFAULT_LUMENS) : (FIXTURES.find((f) => f.id === x.fixture)?.lumens || DEFAULT_LUMENS);
    const r = solveLayout({ lengthM: L, widthM: W, ceilingM: x.ceiling ?? 2.44, targetFc, lumens, count: n(x.count) });
    const roomName = x.room === 'custom' ? 'custom' : (POTLIGHT_ROOMS[x.room] || '').toLowerCase();
    const enough = r.fc + 1e-6 >= targetFc;
    const preview = h('div', { class: 'potlight-preview', style: { aspectRatio: `${L} / ${W}` }, role: 'img', 'aria-label': `${r.count} lights, ${r.cols} by ${r.rows}` },
      r.points.map((p) => h('span', { class: 'potlight-dot', style: { left: `${p.u * 100}%`, top: `${p.v * 100}%` } })));
    return [
      result({
        label: 'Pot lights', value: String(r.count), unit: r.count === 1 ? 'light' : 'lights', tone: 'pass',
        badge: `${r.cols} × ${r.rows}`,
        sub: `${len(r.spacingLenM)} × ${len(r.spacingWidM)} apart · ${len(r.spacingLenM / 2)} off the end walls · ${len(r.spacingWidM / 2)} off the sides`,
        lines: [
          DRIVER_NOTE[r.driver],
          `About ${num(r.fc, 0)} fc delivered${roomName === 'custom' ? '' : ` for a ${roomName}`} (target ${num(targetFc, 0)} fc)${enough ? '' : ' — short of target; add lights or use brighter cans'}.`,
          `Even-spacing grid wants ${r.geomCount}; the ${num(targetFc, 0)} fc light level wants ${r.brightCount}.`,
        ],
        children: preview,
      }),
      h('div', { class: 'calc-minis' },
        mini('Recommended', `${Math.max(r.geomCount, r.brightCount)} lights`),
        mini('Light delivered', `${num(r.fc, 0)} fc`),
        mini('Fixtures', `${r.count} × ${num(lumens, 0)} lm`)),
      refs('Spacing rule of thumb: ceiling height ÷ 2', 'Lumen method: fc × area ÷ fixture lumens', 'Estimating aid — not a photometric layout'),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'room' || e?.target?.name === 'fixture') { rerender(); return 'rerender'; } } });
}

// Burial depth: minimum cover for underground wiring from CEC Table 53 (lib/burial.js).
// Every figure is VERIFY (not confirmed against the 2024 text).
function burialTab() {
  return liveCalc('burial', { method: 'cable', location: 'general' }, (v) => [
    { label: 'Wiring method', name: 'method', type: 'select', value: v.method, options: BURIAL_METHODS },
    { label: 'Location', name: 'location', type: 'select', value: v.location, options: BURIAL_LOCATIONS },
  ], (x) => {
    const r = minimumCover(x.method, x.location);
    if (!r) return result({ label: 'Pick a method and location', tone: 'warn', lines: ['Choose the wiring method and where it is buried.'] });
    const mLabel = BURIAL_METHODS.find((o) => o.value === r.method)?.label;
    const lLabel = BURIAL_LOCATIONS.find((o) => o.value === r.location)?.label;
    return [
      result({
        label: 'Minimum cover', value: imperial() ? num(r.inches, 1) : num(r.mm, 0), unit: imperial() ? 'in' : 'mm',
        tone: 'warn', badge: 'VERIFY',
        sub: imperial() ? `${num(r.mm, 0)} mm` : `${num(r.inches, 1)} in`,
        lines: [`${mLabel}, ${lLabel.toLowerCase()}.`, 'Measured from the top of the cable or conduit to finished grade.',
          'Not confirmed against CSA C22.1:24. Cable (600 mm) and PVC (450 mm) in non-vehicular ground match Canadian sources; the vehicular-area and metal-conduit figures are the least certain — check Table 53 and provincial amendments before you dig.'],
      }),
      refs(`${BURIAL_SOURCE} (0-750 V)`, 'VERIFY against CSA C22.1:24', 'Reduced-cover and concrete-encasement allowances not modelled'),
    ];
  });
}

// Conduit thermal expansion: dL = coefficient x length x dT (lib/conduit-expansion.js).
// The fitting threshold and the CEC rule reference are VERIFY.
function expansionTab() {
  const tu = imperial() ? '°F' : '°C';
  const D = { material: 'pvc', length: 30, tmin: imperial() ? -20 : -30, tmax: imperial() ? 90 : 30 };
  return liveCalc('expansion', D, (v) => [
    { label: 'Conduit material', name: 'material', type: 'select', value: v.material, options: CONDUIT_MATERIALS },
    { label: 'Run length', name: 'length', qty: 'length', value: v.length },
    { label: `Lowest temperature (${tu})`, name: 'tmin', type: 'number', step: 'any', value: v.tmin },
    { label: `Highest temperature (${tu})`, name: 'tmax', type: 'number', step: 'any', value: v.tmax, hint: 'Include sun heating on exposed runs' },
  ], (x) => {
    const L = x.length ?? 0;
    if (!(L > 0)) return result({ label: 'Enter the run length', tone: 'warn', lines: ['Give the length of the straight run.'] });
    if (x.tmin === '' || x.tmax === '' || x.tmin == null || x.tmax == null) return result({ label: 'Enter the temperatures', tone: 'warn', lines: ['Give the lowest and highest temperature the run will see.'] });
    const dT = n(x.tmax) - n(x.tmin);
    const dC = imperial() ? deltaFtoC(dT) : dT;
    const mat = CONDUIT_MATERIALS.find((m) => m.value === x.material) || CONDUIT_MATERIALS[0];
    const mm = Math.abs(expansionMm({ material: mat.value, lengthM: L, deltaC: dC }));
    const fit = needsExpansionFitting(mm);
    const count = fittingsNeeded(mm);
    const travel = imperial() ? `${num(FITTING_TRAVEL_MM / EXP_MM_PER_IN, 1)} in` : `${FITTING_TRAVEL_MM} mm`;
    const move = imperial() ? `${num(mm / EXP_MM_PER_IN, 2)} in (${num(mm, 1)} mm)` : `${num(mm, 1)} mm (${num(mm / EXP_MM_PER_IN, 2)} in)`;
    return [
      result({
        label: 'Total movement', value: imperial() ? num(mm / EXP_MM_PER_IN, 2) : num(mm, 1), unit: imperial() ? 'in' : 'mm',
        tone: fit ? 'warn' : 'pass', badge: fit ? `${count} expansion fitting${count === 1 ? '' : 's'}` : 'VERIFY',
        sub: imperial() ? `${num(mm, 1)} mm` : `${num(mm / EXP_MM_PER_IN, 2)} in`,
        lines: [
          `${mat.label}: ${move} over ${len(L)} for a ${num(Math.abs(dT), 0)} ${tu} swing.`,
          fit
            ? `Needs ${count} expansion fitting${count === 1 ? '' : 's'} (about ${travel} of travel each), or let the run flex at offsets.`
            : `Under about ${FITTING_THRESHOLD_MM} mm (1/4 in): an expansion fitting is not normally needed.`,
          'Fitting travel, threshold and coefficients not confirmed against the CEC 2024 text (VERIFY).',
        ],
      }),
      h('div', { class: 'calc-minis' }, mini('Expansion fittings', String(count)), mini('Coefficient', `${num(mat.mmPerMC, 4)} mm/m/°C`), mini('Temperature swing', `${num(Math.abs(dT), 0)} ${tu}`)),
      refs('ΔL = coefficient × length × ΔT', 'CEC Section 12 expansion rule (12-1014 area): VERIFY', 'PVC manufacturer guidance: fitting over ~6 mm'),
    ];
  });
}

// ===========================================================================
// Engineering calculators (code-book-neutral; shown under both books). The math
// lives in pure libs: arc-flash.js, sccr.js, transformer.js, cable-pull.js,
// ductbank.js, grounding-test.js. Each carries its own source citations and
// VERIFY tags. These are estimating / screening aids, not stamped studies.
// ===========================================================================

const MM_PER_IN_L = 25.4;
const mmTxt = (mm) => (mm == null ? '—' : imperial() ? `${num(mm / MM_PER_IN_L, 1)} in (${num(mm, 0)} mm)` : `${num(mm, 0)} mm (${num(mm / MM_PER_IN_L, 1)} in)`);

// Print one node alone, reusing the global .doc-print / body.printing-doc print rules (money.css) and
// the app's native-print hook. Mirrors lib/doc-view.js printNode so the arc-flash label prints the
// same way as the invoice / wire-run PDFs.
function printLabel(node) {
  const wrap = h('div', { class: 'doc-print' }, node);
  document.body.append(wrap);
  document.body.classList.add('printing-doc');
  const done = () => { wrap.remove(); document.body.classList.remove('printing-doc'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 50); }, 50);
}

// A CSA Z462-style arc-flash warning label built from a screening result. Mirrors the printable
// document pattern (a single node mounted for print). Conservative; carries the not-a-study notice.
function arcFlashLabel(r, meta) {
  const line = (label, value) => h('div', { class: 'af-row' }, h('span', { class: 'af-k' }, label), h('span', { class: 'af-v' }, value));
  const ppe = r.ppe.danger ? 'DANGER — over 40 cal/cm²' : r.ppe.category === 0 ? 'Below 1.2 cal/cm² boundary' : `Category ${r.ppe.category} · arc rating ≥ ${r.ppe.minArc} cal/cm²`;
  return h('div', { class: 'af-label' },
    h('div', { class: ['af-head', r.ppe.danger ? 'danger' : 'warn'] },
      h('span', { class: 'af-bang' }, '⚠'),
      h('span', null, r.ppe.danger ? 'DANGER' : 'WARNING'),
      h('span', { class: 'af-sub' }, 'Arc Flash and Shock Hazard — Appropriate PPE Required')),
    h('div', { class: 'af-grid' },
      line('Incident energy', `${num(r.cal, 2)} cal/cm²`),
      line('Working distance', mmTxt(r.inputs.workingMm)),
      line('Arc-flash boundary', mmTxt(r.boundaryMm)),
      line('Minimum PPE', ppe),
      line('Nominal voltage', `${ui.fmtNum(r.inputs.voltV)} V`),
      line('Available fault current', `${num(r.inputs.faultKa, 1)} kA`),
      line('Arc duration', `${num(r.inputs.clearSec, 2)} s`),
      line('Equipment', r.inputs.equipmentLabel),
      meta.equipmentId ? line('Equipment ID', meta.equipmentId) : null,
      line('Method', r.method),
      line('Date', ui.fmtDate(new Date().toISOString()))),
    h('div', { class: 'af-foot' }, `${meta.company || 'Fishtape'} — SCREENING ESTIMATE ONLY (${r.ppe.danger ? 'IE > 40 cal/cm²' : 'IEEE 1584-2002 / Lee'}). NOT a stamped arc-flash study per CSA Z462 Clause 4.3. Verify available fault current and clearing time against the real system; have a qualified engineer complete the study before relying on this label.`));
}

// -- 1. Arc flash (IEEE 1584-2002 empirical + Lee) + CSA Z462 label ----------
function arcflashTab() {
  const D = { faultKa: 25, voltV: 600, equipment: 'lv-switchgear', config: 'box', grounding: 'grounded', clearSec: 0.2, gapMm: '', workingMm: '', equipmentId: '' };
  return liveCalc('arcflash', D, (v) => [
    { label: 'Available bolted fault current (kA)', name: 'faultKa', type: 'number', value: v.faultKa, step: 'any', min: 0, hint: 'From the utility or a short-circuit calc. The "Breaker kA" tab helps judge the magnitude.' },
    { label: 'System voltage (V, line-to-line)', name: 'voltV', type: 'number', value: v.voltV, step: 'any', min: 1 },
    { label: 'Equipment', name: 'equipment', type: 'select', value: v.equipment, options: Object.entries(AF_EQUIPMENT).map(([k, e]) => ({ value: k, label: e.label })), span: true },
    { label: 'Electrode configuration', name: 'config', type: 'select', value: v.config, options: Object.entries(AF_CONFIGS).map(([k, c]) => ({ value: k, label: c.label })) },
    { label: 'System grounding', name: 'grounding', type: 'select', value: v.grounding, options: AF_GROUNDING },
    { label: 'Arc duration / upstream clearing time (s)', name: 'clearSec', type: 'number', value: v.clearSec, step: 'any', min: 0, hint: 'Total time to clear the arc (device trip + delay). 0.2 s is a common default.' },
    { label: 'Conductor gap (mm, blank = default)', name: 'gapMm', type: 'number', value: v.gapMm, step: 'any', min: 0, hint: `Default for this equipment: ${AF_EQUIPMENT[v.equipment]?.gapMm} mm` },
    { label: 'Working distance (mm, blank = default)', name: 'workingMm', type: 'number', value: v.workingMm, step: 'any', min: 0, hint: `Default: ${AF_EQUIPMENT[v.equipment]?.workingMm} mm` },
    { label: 'Equipment ID (for the label)', name: 'equipmentId', type: 'text', value: v.equipmentId },
  ], (x) => {
    const r = arcFlash({ faultKa: n(x.faultKa), voltV: n(x.voltV), equipment: x.equipment, config: x.config, grounding: x.grounding, clearSec: n(x.clearSec), gapMm: x.gapMm, workingMm: x.workingMm });
    const company = ctxCompanyName();
    const tone = r.ppe.danger ? 'fail' : r.ppe.category >= 3 ? 'warn' : 'pass';
    const badge = r.ppe.danger ? 'DANGER > 40 cal/cm²' : r.ppe.category === 0 ? 'Below boundary' : `PPE Cat ${r.ppe.category}`;
    return [
      result({
        label: 'Incident energy at working distance', value: num(r.cal, 2), unit: 'cal/cm²', tone, badge,
        sub: `${r.ppe.danger ? 'No PPE category — energized work not permitted without a study.' : r.ppe.category === 0 ? 'Below the 1.2 cal/cm² boundary.' : `Minimum arc rating ${r.ppe.minArc} cal/cm².`} Arc-flash boundary ${mmTxt(r.boundaryMm)}.`,
        lines: [
          `Arcing current ${num(r.arcKa, 1)} kA (${r.arcEquation || r.method}).`,
          `Method: ${r.method}.`,
          `Gap ${num(r.inputs.gapMm, 0)} mm · working distance ${mmTxt(r.inputs.workingMm)} · ${r.inputs.clearSec} s · distance exponent ${r.inputs.x}.`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Arc-flash boundary', mmTxt(r.boundaryMm)),
        mini('Minimum arc rating', r.ppe.danger ? 'Study required' : `${r.ppe.minArc} cal/cm²`),
        mini('Arcing current', `${num(r.arcKa, 1)} kA`)),
      h('div', { class: 'calc-actions no-print' }, ui.button('Print Z462 label', { icon: 'printer', onClick: () => printLabel(arcFlashLabel(r, { company, equipmentId: x.equipmentId })) })),
      h('ul', { class: 'calc-why' }, r.warnings.map((w) => h('li', null, w))),
      h('p', { class: 'calc-disclaimer' }, ui.icon('info', 16),
        ' SAFETY-CRITICAL screening estimate, NOT a stamped arc-flash study (CSA Z462 Clause 4.3 / Annex D). Available fault current and clearing time must come from the real system; a qualified engineer must complete the study. Values are conservative and the IEEE 1584-2018 model is not applied (see the warnings).'),
      refs('IEEE 1584-2002 empirical model (eq. 1, 3, 5) + Ralph Lee method', 'CSA Z462 arc-rating bands', '1.2 cal/cm² (5 J/cm²) boundary threshold'),
    ];
  });
}

// -- 2. Interrupting / SCCR quick-check --------------------------------------
function sccrTab() {
  const D = { availableKa: 10, ratingKa: 22, deviceKind: 'breaker', marginPct: 0, seriesRated: false };
  return liveCalc('sccr', D, (v) => [
    { label: 'Available fault current (kA)', name: 'availableKa', type: 'number', value: v.availableKa, step: 'any', min: 0, hint: 'At the device terminals (utility / short-circuit calc). See the "Breaker kA" tab.' },
    { label: 'Device interrupting / withstand rating (kA)', name: 'ratingKa', type: 'number', value: v.ratingKa, step: 'any', min: 0 },
    { label: 'Device / equipment', name: 'deviceKind', type: 'select', value: v.deviceKind, options: SCCR_DEVICES },
    { label: 'Required margin over available (%)', name: 'marginPct', type: 'number', value: v.marginPct, step: 'any', min: 0, hint: 'Code minimum is 0%; a margin covers utility growth' },
    { label: 'Relying on a tested series-rated combination', name: 'seriesRated', type: 'checkbox', value: v.seriesRated },
  ], (x) => {
    const r = sccrCheck({ availableKa: n(x.availableKa), ratingKa: n(x.ratingKa), marginPct: n(x.marginPct), deviceKind: x.deviceKind, seriesRated: x.seriesRated });
    return [
      result({
        label: 'Interrupting / SCCR check', value: r.pass ? 'PASS' : 'FAIL', tone: r.pass ? 'pass' : 'fail',
        badge: r.pass ? `${num(r.marginActualPct, 0)}% headroom` : (r.nextStandard ? `Need ${r.nextStandard} kA` : 'Under-rated'),
        sub: `${num(r.ratingKa, 1)} kA rating vs ${num(r.requiredKa, 1)} kA required (available ${num(r.availableKa, 1)} kA${n(x.marginPct) ? ` + ${n(x.marginPct)}%` : ''}).`,
        lines: r.notes,
      }),
      h('div', { class: 'card flat' },
        h('div', { class: 'calc-label' }, 'Breaker vs fuse selectivity (quick note)'),
        h('ul', { class: 'calc-why' }, selectivityNote({ availableKa: n(x.availableKa) }).map((l) => h('li', null, l)))),
      refs(book === 'CEC-2024' ? 'CEC 2024 Rule 14-012' : 'NEC 2023 110.9 / 110.10', 'SCCR per UL 508A Supp. SB', 'Documented quick-check — not a coordination study'),
    ];
  });
}

// -- 3. Transformer sizing (CEC Section 26) ----------------------------------
function transformerTab() {
  const D = { loadKva: 75, loadAmps: 0, primaryV: 600, secondaryV: 208, phase: '3', impedancePct: 0, continuous: true, material: 'cu' };
  return liveCalc('transformer', D, (v) => [
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: XF_PHASES },
    { label: 'Load (kVA, 0 = use amps below)', name: 'loadKva', type: 'number', value: v.loadKva, step: 'any', min: 0 },
    { label: 'or Load current on the secondary (A)', name: 'loadAmps', type: 'number', value: v.loadAmps, step: 'any', min: 0 },
    { label: 'Primary voltage (V)', name: 'primaryV', type: 'number', value: v.primaryV, step: 'any', min: 1 },
    { label: 'Secondary voltage (V)', name: 'secondaryV', type: 'number', value: v.secondaryV, step: 'any', min: 1 },
    { label: 'Impedance %Z (blank = 5% assumed)', name: 'impedancePct', type: 'number', value: v.impedancePct, step: 'any', min: 0, hint: 'Dry-type is typically 3–6%' },
    { label: 'Continuous load (size secondary at 125%)', name: 'continuous', type: 'checkbox', value: v.continuous },
    { label: 'Secondary conductor material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
  ], (x) => {
    const r = sizeTransformer({ loadKva: n(x.loadKva), loadAmps: n(x.loadAmps), primaryV: n(x.primaryV), secondaryV: n(x.secondaryV), phase: Number(x.phase), impedancePct: n(x.impedancePct), continuous: x.continuous, material: x.material });
    return [
      result({
        label: 'Transformer size', value: ui.fmtNum(r.kva), unit: `kVA ${Number(x.phase) === 3 ? '3φ' : '1φ'}`, tone: 'pass',
        badge: `${num(r.loadKva, 1)} kVA load`,
        sub: `Primary ${num(r.primaryFla, 1)} A @ ${ui.fmtNum(r.primaryV)} V · Secondary ${num(r.secondaryFla, 1)} A @ ${ui.fmtNum(r.secondaryV)} V`,
        lines: [
          `Primary overcurrent ≤ ${r.ocpd.pct}% of ${num(r.primaryFla, 1)} A = ${num(r.ocpd.maxAmps, 1)} A → ${r.ocpd.rating} A device (Rule 26-256, primary-only, conservative — VERIFY).`,
          `Secondary conductor at ${r.continuous ? '125%' : '100%'} of ${num(r.secondaryFla, 1)} A = ${num(r.secondary.designAmps, 1)} A → ${r.secondary.sizeLabel || 'over 500 kcmil'} ${C.mat(r.material)} (75 °C, Rule 4-004).`,
          `Secondary available fault ≈ ${num(r.impedance.secFaultKa, 1)} kA at ${r.impedance.pct}% Z${r.impedance.assumed ? ' (assumed)' : ''} (infinite-primary estimate — conservative).`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Primary FLA', `${num(r.primaryFla, 1)} A`),
        mini('Secondary FLA', `${num(r.secondaryFla, 1)} A`),
        mini('Primary OCPD', `${r.ocpd.rating} A`),
        mini('Secondary conductor', r.secondary.sizeLabel ? `${r.secondary.sizeLabel} ${C.mat(r.material)}` : '—'),
        mini(`Inrush (${r.inrush.lowX}–${r.inrush.highX}× FLA)`, `${num(r.inrush.lowKa, 1)}–${num(r.inrush.highKa, 1)} kA`)),
      h('p', { class: 'calc-note muted' }, 'Magnetizing inrush of 8–12× FLA lasts a few cycles on energization — pick a primary device that rides through it (time-delay fuse or an inverse-time breaker with margin). Inrush multiple and %Z are typical values; confirm the nameplate.'),
      refs('CEC Rule 26-256 (primary protection ≤ 750 V)', 'Rule 26-258 / Table 50 (secondary conductors)', 'Rules 4-004, 8-104', 'Estimating aid — VERIFY the 26-256 ladder'),
    ];
  });
}

// -- 4. Cable-pulling tension & sidewall pressure ----------------------------
function cablepullTab() {
  // Weight entered per the user's units; converted to N/m. 1 lb/ft = 14.5939 N/m; 1 kg/m = 9.80665 N/m.
  const N_PER_LBFT = 14.5939029, N_PER_KGM = 9.80665;
  const D = { weight: imperial() ? 2 : 3, length: imperial() ? 150 : 45, mu: 0.4, inclineDeg: 0, bendDeg: 90, radius: imperial() ? 2 : 0.6, areaMm2: 107.2, conductors: 3, material: 'cu', swbpLimit: 500 };
  return liveCalc('cablepull', D, (v) => [
    { label: imperial() ? 'Cable weight (lb/ft, all conductors)' : 'Cable weight (kg/m, all conductors)', name: 'weight', type: 'number', value: v.weight, step: 'any', min: 0 },
    { label: 'Straight run length', name: 'length', qty: 'length', value: v.length },
    { label: 'Coefficient of friction', name: 'mu', type: 'number', value: v.mu, step: 'any', min: 0, hint: 'Lubricated 0.2–0.4; dry 0.5+' },
    { label: 'Incline up from horizontal (deg)', name: 'inclineDeg', type: 'number', value: v.inclineDeg, step: 'any' },
    { label: 'Bend angle at end of run (deg, 0 = none)', name: 'bendDeg', type: 'number', value: v.bendDeg, step: 'any', min: 0 },
    { label: 'Bend radius', name: 'radius', qty: 'length', value: v.radius },
    { label: 'Conductor size each (mm²)', name: 'areaMm2', type: 'select', value: String(v.areaMm2), options: CEC.SIZES.map((s) => ({ value: String(CEC.AREA_MM2[s]), label: `${CEC.sizeLabel(s)} (${CEC.AREA_MM2[s]} mm²)` })) },
    { label: 'Number of conductors', name: 'conductors', type: 'number', value: v.conductors, min: 1, step: 1 },
    { label: 'Conductor material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
    { label: 'Max sidewall pressure (lbf/ft)', name: 'swbpLimit', type: 'number', value: v.swbpLimit, step: 'any', min: 0, hint: 'Cable maker spec; 500 lbf/ft typical' },
  ], (x) => {
    const weightNPerM = n(x.weight) * (imperial() ? N_PER_LBFT : N_PER_KGM);
    const r = cablePull({
      weightNPerM, lengthM: x.length ?? 0, mu: n(x.mu), inclineDeg: n(x.inclineDeg), bendDeg: n(x.bendDeg),
      radiusM: x.radius ?? 0, areaMm2: n(x.areaMm2), conductors: n(x.conductors), material: x.material, swbpLimitLbfFt: n(x.swbpLimit),
    });
    const tensionTxt = (lbf) => `${num(lbf, 0)} lbf (${num(lbf * N_PER_LBF, 0)} N)`;
    const tone = (r.tensionPass === false || r.swbpPass === false) ? 'fail' : 'pass';
    return [
      result({
        label: 'Maximum pulling tension', value: num(r.tensionAfterBendLbf, 0), unit: 'lbf', tone,
        badge: r.tensionPass === false ? 'Over max tension' : r.swbpPass === false ? 'Over sidewall limit' : 'Within limits',
        sub: `${tensionTxt(r.tensionAfterBendLbf)} at the pull end${r.hasBend ? `, after the bend (${tensionTxt(r.tensionBeforeBendLbf)} entering it)` : ''}.`,
        lines: [
          `T = T_in + weight × length × (μ·cosθ + sinθ); each bend ×e^(μ·α).`,
          r.maxTensionLbf != null ? `Max allowed ${tensionTxt(r.maxTensionLbf)} (${x.material === 'al' ? '0.006' : '0.008'} lbf/cmil × ${n(x.conductors)} conductors).` : null,
          r.hasBend ? `Sidewall pressure ${num(r.swbpLbfFt, 0)} lbf/ft vs ${num(r.swbpLimitLbfFt, 0)} lbf/ft limit.` : 'No bend modelled — add the worst bend for sidewall pressure.',
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Tension at pull', `${num(r.tensionAfterBendLbf, 0)} lbf`),
        r.hasBend ? mini('Sidewall pressure', `${num(r.swbpLbfFt, 0)} lbf/ft`) : null,
        r.maxTensionLbf != null ? mini('Max tension', `${num(r.maxTensionLbf, 0)} lbf`) : null),
      refs('Capstan T₂ = T₁·e^(μα); SWBP = T/r', 'Polywater / NECA / IEEE 525 pulling calcs', 'Max tension 0.008 lbf/cmil Cu (0.006 Al) — VERIFY vs cable maker'),
    ];
  });
}

// -- 5. Underground duct-bank ampacity derating (screening) ------------------
function ductbankTab() {
  const D = { size: '4/0', material: 'cu', conductorC: '90', earthAmbientC: 20, loadedDucts: 4, loadFactorPct: 100 };
  return liveCalc('ductbank', D, (v) => [
    { label: 'Conductor size', name: 'size', type: 'select', value: v.size, options: CEC.SIZES.map((s) => ({ value: s, label: `${CEC.sizeLabel(s)} (${CEC.AREA_MM2[s]} mm²)` })) },
    { label: 'Material', name: 'material', type: 'select', value: v.material, options: DB_MATERIALS },
    { label: 'Conductor rating (°C)', name: 'conductorC', type: 'select', value: v.conductorC, options: [{ value: '90', label: '90 °C' }, { value: '75', label: '75 °C' }] },
    { label: 'Earth ambient (°C)', name: 'earthAmbientC', type: 'number', value: v.earthAmbientC, step: 'any', hint: 'Base is 20 °C' },
    { label: 'Loaded ducts in the bank', name: 'loadedDucts', type: 'number', value: v.loadedDucts, min: 1, step: 1 },
    { label: 'Load factor (%)', name: 'loadFactorPct', type: 'number', value: v.loadFactorPct, min: 50, max: 100, step: 'any', hint: '100% = continuous peak; lower lets the earth cool' },
  ], (x) => {
    const r = ductBankAmpacity({ size: x.size, material: x.material, conductorC: Number(x.conductorC), earthAmbientC: n(x.earthAmbientC), loadedDucts: n(x.loadedDucts), loadFactorPct: n(x.loadFactorPct) });
    return [
      result({
        label: 'Derated ampacity (screening)', value: num(r.deratedAmpacity, 0), unit: 'A', tone: 'warn', badge: 'VERIFY',
        sub: `${r.sizeLabel} ${C.mat(r.material)} at ${r.conductorC} °C: base ${num(r.baseAmpacity, 0)} A × factors.`,
        lines: [
          `Earth ambient ${num(r.factors.ambient, 3)} (${r.earthAmbientC} °C) × group ${num(r.factors.group, 3)} (${r.loadedDucts} ducts) × load factor ${num(r.factors.loadFactor, 3)} (${r.loadFactorPct}%).`,
          'NOT a Neher-McGrath calc and NOT a CEC underground table. The group factor is a conservative curve, not a code table.',
          'Confirm the final size against CEC Tables D8A–D17 (underground) or an IEEE 835 study.',
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Base ampacity', `${num(r.baseAmpacity, 0)} A`),
        mini('Combined derate', `${num(r.factors.ambient * r.factors.group * r.factors.loadFactor, 3)}×`),
        mini('Derated', `${num(r.deratedAmpacity, 0)} A`)),
      refs('CEC Tables D8A–D17, Rule 4-004, Appendix D', 'Neher-McGrath / IEEE 835 for a real design', 'All factors VERIFY — screening only'),
    ];
  });
}

// -- 6. Grounding electrode / fall-of-potential test record (stateless) ------
function groundTab() {
  const D = { targetOhms: '25', distance: imperial() ? 100 : 30, r1: 22, r2: 24, r3: 23, r4: '' };
  return liveCalc('ground', D, (v) => [
    { label: 'Target resistance', name: 'targetOhms', type: 'select', value: v.targetOhms, options: GND_TARGETS.map((t) => ({ value: String(t.value), label: t.label })) },
    { label: 'Current-probe distance (for the 62% rule)', name: 'distance', qty: 'length', value: v.distance },
    { label: 'Reading 1 (Ω)', name: 'r1', type: 'number', value: v.r1, step: 'any', min: 0 },
    { label: 'Reading 2 (Ω)', name: 'r2', type: 'number', value: v.r2, step: 'any', min: 0 },
    { label: 'Reading 3 (Ω)', name: 'r3', type: 'number', value: v.r3, step: 'any', min: 0 },
    { label: 'Reading 4 (Ω, optional)', name: 'r4', type: 'number', value: v.r4, step: 'any', min: 0 },
  ], (x) => {
    const readings = [x.r1, x.r2, x.r3, x.r4].map(n).filter((y) => y > 0);
    const r = groundTest({ readings, targetOhms: Number(x.targetOhms), currentProbeDistance: x.distance ?? 0 });
    const probeM = potentialProbeDistance(x.distance ?? 0);
    return [
      result({
        label: 'Ground resistance (median)', value: r.resultOhms == null ? '—' : num(r.resultOhms, 2), unit: r.resultOhms == null ? '' : 'Ω',
        tone: r.pass == null ? 'warn' : r.pass ? 'pass' : 'fail', badge: r.pass == null ? 'Enter readings' : r.pass ? `≤ ${num(r.targetOhms, 0)} Ω` : `Over ${num(r.targetOhms, 0)} Ω`,
        sub: probeM ? `Place the potential probe at 62% = ${len(probeM)} from the electrode (current probe at ${len(x.distance ?? 0)}).` : null,
        lines: r.notes,
      }),
      h('div', { class: 'calc-minis' },
        mini('Readings', String(readings.length)),
        r.resultOhms != null ? mini('Spread', `${num(r.spreadPct, 0)}%`) : null,
        probeM ? mini('62% probe position', len(probeM)) : null),
      refs('CEC Section 10 (Rule 10-700 series)', 'IEEE 81 fall-of-potential (62% rule)', 'Target set by spec / AHJ / utility — the CEC sets no general maximum (VERIFY)'),
    ];
  });
}

// ===========================================================================
// Renewable / standby engineering calculators (code-book-neutral; shown under
// both books). Math in lib/solar-pv.js, lib/ess.js, lib/generator.js. Each cites
// CEC Section 64 / 46 rules, reuses the CEC conductor/rating engine, and marks
// VERIFY on anything not confirmed against CSA C22.1:24. Screening aids, not
// stamped designs.
// ===========================================================================

// A short "design aid — confirm against the printed CEC and your AHJ" footer, mirroring arc flash.
function designAidNote(extra) {
  return h('p', { class: 'calc-disclaimer' }, ui.icon('info', 16),
    ` Design aid — confirm against the printed CSA C22.1:24 (CEC 2024), the utility and the equipment datasheets, and your AHJ before you install. Section 64 / 46 rule numbers below are marked VERIFY where not confirmed.${extra ? ' ' + extra : ''}`);
}

// -- 1. Solar PV sizing + CEC Section 64 interconnection ---------------------
function solarPvTab() {
  const D = {
    moduleWp: 400, vocStc: 49.5, vmpStc: 41.5, iscStc: 10.5, betaPctPerC: -0.27, gammaPctPerC: -0.35,
    tMinC: -40, tMaxC: 65, modulesPerString: 10, strings: 2,
    inverterVmaxDc: 600, inverterMpptMin: 200, inverterAcAmps: 32, inverterAcKw: 0, acVolts: 240, acPhase: '1',
    connection: 'loadside', busbarRating: 200, mainBreaker: 200, dcMaterial: 'cu',
  };
  return liveCalc('solarpv', D, (v) => [
    { label: 'Module power (W)', name: 'moduleWp', type: 'number', value: v.moduleWp, step: 'any', min: 0 },
    { label: 'Module Voc (V)', name: 'vocStc', type: 'number', value: v.vocStc, step: 'any', min: 0, hint: 'Open-circuit voltage at STC (datasheet)' },
    { label: 'Module Vmp (V)', name: 'vmpStc', type: 'number', value: v.vmpStc, step: 'any', min: 0, hint: 'Voltage at max power at STC' },
    { label: 'Module Isc (A)', name: 'iscStc', type: 'number', value: v.iscStc, step: 'any', min: 0, hint: 'Short-circuit current at STC' },
    { label: 'Voc temp coeff (%/°C)', name: 'betaPctPerC', type: 'number', value: v.betaPctPerC, step: 'any', hint: 'Negative, e.g. -0.27' },
    { label: 'Vmp temp coeff (%/°C, optional)', name: 'gammaPctPerC', type: 'number', value: v.gammaPctPerC, step: 'any', hint: 'Negative; blank uses the Voc coeff' },
    { label: 'Record low temperature (°C)', name: 'tMinC', type: 'number', value: v.tMinC, step: 'any', hint: 'Coldest expected — sets the high Voc' },
    { label: 'Record high cell temperature (°C)', name: 'tMaxC', type: 'number', value: v.tMaxC, step: 'any', hint: 'Hottest cell — sets the low Vmp' },
    { label: 'Modules per string', name: 'modulesPerString', type: 'number', value: v.modulesPerString, min: 1, step: 1 },
    { label: 'Parallel strings', name: 'strings', type: 'number', value: v.strings, min: 1, step: 1 },
    { label: 'Inverter max DC input (V)', name: 'inverterVmaxDc', type: 'number', value: v.inverterVmaxDc, step: 'any', min: 0 },
    { label: 'Inverter MPPT minimum (V)', name: 'inverterMpptMin', type: 'number', value: v.inverterMpptMin, step: 'any', min: 0 },
    { label: 'Inverter AC output (A, continuous)', name: 'inverterAcAmps', type: 'number', value: v.inverterAcAmps, step: 'any', min: 0, hint: 'Or enter the AC kW below' },
    { label: 'or Inverter AC power (kW)', name: 'inverterAcKw', type: 'number', value: v.inverterAcKw, step: 'any', min: 0 },
    { label: 'AC voltage (V)', name: 'acVolts', type: 'number', value: v.acVolts, step: 'any', min: 1 },
    { label: 'AC phase', name: 'acPhase', type: 'select', value: v.acPhase, options: PHASES },
    { label: 'Point of connection', name: 'connection', type: 'select', value: v.connection, options: PV_CONNECTION, span: true },
    { label: 'Busbar rating (A, load side)', name: 'busbarRating', type: 'number', value: v.busbarRating, step: 'any', min: 0 },
    { label: 'Service main breaker (A)', name: 'mainBreaker', type: 'number', value: v.mainBreaker, step: 'any', min: 0 },
    { label: 'DC conductor material', name: 'dcMaterial', type: 'select', value: v.dcMaterial, options: MATERIALS },
  ], (x) => {
    const r = solarPv({
      moduleWp: n(x.moduleWp), vocStc: n(x.vocStc), vmpStc: n(x.vmpStc), iscStc: n(x.iscStc),
      betaPctPerC: n(x.betaPctPerC), gammaPctPerC: n(x.gammaPctPerC),
      tMinC: n(x.tMinC), tMaxC: n(x.tMaxC), modulesPerString: n(x.modulesPerString), strings: n(x.strings),
      inverterVmaxDc: n(x.inverterVmaxDc), inverterMpptMin: n(x.inverterMpptMin),
      inverterAcAmps: n(x.inverterAcAmps), inverterAcKw: n(x.inverterAcKw), acVolts: n(x.acVolts), acPhase: Number(x.acPhase),
      connection: x.connection, busbarRating: n(x.busbarRating), mainBreaker: n(x.mainBreaker), dcMaterial: x.dcMaterial,
    });
    const w = r.stringWindow;
    const b = r.busbar120;
    return [
      result({
        label: 'PV array (DC)', value: num(r.array.arrayKwDc, 2), unit: 'kW', tone: w.windowOk ? 'pass' : 'warn',
        badge: w.windowOk ? `${r.array.moduleCount} modules` : 'Check string window',
        sub: `${w.perString} modules × ${w.strings} string${w.strings === 1 ? '' : 's'} · cold string Voc ${w.stringVocCold != null ? num(w.stringVocCold, 0) + ' V' : '—'}`,
        lines: [
          `String window: ${w.minModules || '?'}–${w.maxModules || '?'} modules per string (max keeps cold Voc under the inverter's DC limit; min keeps warm Vmp above the MPPT floor).`,
          `DC max circuit current = 1.25 × Isc × strings = ${num(r.dc.maxCircuitAmps, 1)} A; conductor and overcurrent at 1.25× (continuous) = ${num(r.dc.designAmps, 1)} A (Section 64, Rule 64-014 — VERIFY).`,
          `AC output ${num(r.ac.continuousAmps, 1)} A × 1.25 (continuous) = ${num(r.ac.designAmps, 1)} A.`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Modules per string', `${w.minModules || '?'}–${w.maxModules || '?'} (you: ${w.perString})`),
        mini('DC conductor', r.dc.sizeLabel ? `${r.dc.sizeLabel} ${C.mat(r.material)}` : '—'),
        mini('DC overcurrent', r.dc.ocpd ? `${r.dc.ocpd} A` : '—'),
        mini('AC conductor', r.ac.sizeLabel ? `${r.ac.sizeLabel} ${C.mat(r.material)}` : '—'),
        mini('AC overcurrent / back-feed', r.ac.ocpd ? `${r.ac.ocpd} A` : '—'),
        r.ac.bond ? mini('Bonding (Table 16)', `${CEC.sizeLabel(r.ac.bond.cu)} Cu / ${CEC.sizeLabel(r.ac.bond.al)} Al`) : null),
      b ? h('div', { class: 'card flat' },
        h('div', { class: 'calc-label' }, '120% busbar rule (load-side connection)'),
        result({
          label: 'Busbar check', value: b.pass ? 'PASS' : 'FAIL', tone: b.pass ? 'pass' : 'fail',
          badge: b.pass ? `${num(b.maxBackfeedBreaker, 0)} A back-feed headroom` : 'Over 120%',
          sub: `${b.main} A main + ${b.backfeedBreaker || '—'} A PV = ${b.sumBreakers != null ? num(b.sumBreakers, 0) : '—'} A vs 120% of ${b.busbar} A busbar = ${num(b.allowedTotal, 0)} A.`,
          lines: ['Load-side (back-fed breaker): main OCPD + PV back-feed OCPD ≤ 120% of the busbar rating (Section 64 / Section 84 interconnection — VERIFY the rule number).',
            'A supply-side (line-side) tap ahead of the service main is not limited by the 120% rule.'],
        })) : h('p', { class: 'calc-note muted' }, 'Supply-side connection selected: the 120% busbar rule does not apply (tap ahead of the service main overcurrent device).'),
      r.warnings.length ? h('ul', { class: 'calc-why' }, r.warnings.map((wn) => h('li', null, wn))) : null,
      h('p', { class: 'calc-note muted' }, 'Rapid shutdown / disconnecting means: PV on or in a building needs a readily accessible means to de-energize the conductors (CEC Section 64, Rule 64-218 area — VERIFY; module-level rapid shutdown where required by the AHJ).'),
      refs('CEC Section 64 (Renewable Energy Systems)', 'Rule 64-014 max circuit current = 1.25 × Isc (VERIFY)', '120% busbar rule, load-side interconnection (VERIFY)', 'String window from the module/inverter datasheets — VERIFY'),
      designAidNote('String sizing (cold Voc, warm Vmp) is a datasheet calculation, not a CEC value — confirm against the inverter and module datasheets and the site design temperatures.'),
    ];
  });
}

// -- 2. Battery energy storage (ESS) basics ----------------------------------
function essTab(rerender) {
  const D = { loadKw: 5, hours: 8, chemistry: 'liion', dodPct: 90, deratePct: 95, inverterKw: 6, acVolts: 240, acPhase: '1', dcVolts: 48, material: 'cu' };
  return liveCalc('ess', D, (v) => [
    { label: 'Backup load (kW)', name: 'loadKw', type: 'number', value: v.loadKw, step: 'any', min: 0 },
    { label: 'Backup time (hours)', name: 'hours', type: 'number', value: v.hours, step: 'any', min: 0 },
    { label: 'Battery chemistry', name: 'chemistry', type: 'select', value: v.chemistry, options: ESS_CHEMISTRIES.map((c) => ({ value: c.value, label: c.label })), span: true },
    v.chemistry === 'custom' ? { label: 'Depth of discharge (%)', name: 'dodPct', type: 'number', value: v.dodPct, min: 1, max: 100, step: 'any' } : null,
    { label: 'Round-trip / aging derate (%)', name: 'deratePct', type: 'number', value: v.deratePct, min: 1, max: 100, step: 'any', hint: '100% = none; 90–95% is typical' },
    { label: 'Inverter / charger continuous (kW)', name: 'inverterKw', type: 'number', value: v.inverterKw, step: 'any', min: 0, hint: 'Blank uses the backup load' },
    { label: 'AC voltage (V)', name: 'acVolts', type: 'number', value: v.acVolts, step: 'any', min: 1 },
    { label: 'AC phase', name: 'acPhase', type: 'select', value: v.acPhase, options: PHASES },
    { label: 'Battery DC bus voltage (V)', name: 'dcVolts', type: 'number', value: v.dcVolts, step: 'any', min: 0, hint: '48 V is common for small systems' },
    { label: 'Conductor material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
  ], (x) => {
    const chem = ESS_CHEMISTRIES.find((c) => c.value === x.chemistry) || ESS_CHEMISTRIES[0];
    const dodPct = x.chemistry === 'custom' ? n(x.dodPct) : chem.dodPct;
    const r = sizeEss({
      loadKw: n(x.loadKw), hours: n(x.hours), dodPct, deratePct: n(x.deratePct),
      inverterKw: n(x.inverterKw), acVolts: n(x.acVolts), acPhase: Number(x.acPhase), dcVolts: n(x.dcVolts), material: x.material,
    });
    return [
      result({
        label: 'Battery capacity (nominal)', value: r.energy.nominalKwh != null ? num(r.energy.nominalKwh, 1) : '—', unit: 'kWh', tone: 'warn', badge: 'VERIFY',
        sub: `${num(r.energy.usableKwh, 1)} kWh usable ÷ ${r.energy.dodPct}% depth of discharge${r.energy.deratePct < 100 ? ` ÷ ${r.energy.deratePct}% derate` : ''}.`,
        lines: [
          `Usable energy = load ${num(r.ac.inverterKw, 1)} kW × ${num(n(x.hours), 1)} h = ${num(r.energy.usableKwh, 1)} kWh (the backup it must deliver).`,
          'Size the bank conservatively; real usable energy depends on temperature, age and the inverter cut-off. Confirm against the battery datasheet.',
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Usable energy', `${num(r.energy.usableKwh, 1)} kWh`),
        mini('Nominal capacity', r.energy.nominalKwh != null ? `${num(r.energy.nominalKwh, 1)} kWh` : '—'),
        mini('AC continuous', `${num(r.ac.continuousAmps, 1)} A`),
        mini('AC conductor / overcurrent', r.ac.sizeLabel ? `${r.ac.sizeLabel} ${C.mat(r.material)} · ${r.ac.ocpd} A` : '—'),
        r.dc.volts > 0 ? mini('DC continuous', `${num(r.dc.continuousAmps, 1)} A @ ${num(r.dc.volts, 0)} V`) : null,
        r.dc.sizeLabel ? mini('DC conductor / disconnect', `${r.dc.sizeLabel} ${C.mat(r.material)} · ${r.dc.ocpd} A`) : null),
      r.warnings.length ? h('ul', { class: 'calc-why' }, r.warnings.map((wn) => h('li', null, wn))) : null,
      h('p', { class: 'calc-note muted' }, 'A disconnecting means and overcurrent protection are required on both the AC and DC sides, and the DC conductors and overcurrent are sized at 125% of the continuous current (Section 64 / Rule 8-104). Batteries and battery rooms also fall under Section 26 (Rule 26-500 series) — VERIFY.'),
      refs('CEC Section 64 (energy storage systems) — VERIFY rule numbers', 'CEC Section 26, Rule 26-500 series (batteries) — VERIFY', 'Rule 8-104 (125% continuous)', 'Capacity is conservative — confirm against the battery datasheet'),
      designAidNote(),
    ];
  }, { onChange: (vals, e) => { if (e?.target?.name === 'chemistry') { rerender(); return 'rerender'; } } });
}

// -- 3. Generator / optional-standby sizing + ATS ----------------------------
function generatorTab() {
  const D = { connectedKw: 48, demandPct: 100, pf: 0.8, volts: 208, phase: '3', largestMotorKw: 0, material: 'cu' };
  return liveCalc('generator', D, (v) => [
    { label: 'Connected standby load (kW)', name: 'connectedKw', type: 'number', value: v.connectedKw, step: 'any', min: 0 },
    { label: 'Optional-standby demand (%)', name: 'demandPct', type: 'number', value: v.demandPct, min: 1, max: 100, step: 'any', hint: '100% = whole load; Section 8 may allow a demand factor (VERIFY)' },
    { label: 'Power factor', name: 'pf', type: 'number', value: v.pf, step: 'any', min: 0.1, max: 1, hint: 'Standby gensets are rated at 0.8 PF' },
    { label: 'Voltage (line-to-line)', name: 'volts', type: 'number', value: v.volts, step: 'any', min: 1 },
    { label: 'Phase', name: 'phase', type: 'select', value: v.phase, options: GEN_PHASES },
    { label: 'Largest motor (kW, optional)', name: 'largestMotorKw', type: 'number', value: v.largestMotorKw, step: 'any', min: 0, hint: 'Checks the starting-kVA margin' },
    { label: 'Feeder conductor material', name: 'material', type: 'select', value: v.material, options: MATERIALS },
  ], (x) => {
    const r = sizeGenerator({
      connectedKw: n(x.connectedKw), demandPct: n(x.demandPct), pf: n(x.pf), volts: n(x.volts), phase: Number(x.phase),
      largestMotorKw: n(x.largestMotorKw), material: x.material,
    });
    return [
      result({
        label: 'Generator size', value: r.generator.kw != null ? ui.fmtNum(r.generator.kw) : '—', unit: `kW ${Number(x.phase) === 3 ? '3φ' : '1φ'}`, tone: 'warn', badge: 'VERIFY',
        sub: `${num(r.load.requiredKw, 1)} kW required (${num(r.load.requiredKva, 1)} kVA at ${num(r.pf, 2)} PF) · generator FLA ${num(r.generator.fla, 1)} A @ ${ui.fmtNum(r.volts)} V`,
        lines: [
          `Required kW = connected ${num(r.load.connectedKw, 1)} kW × ${r.load.demandPct}% demand = ${num(r.load.requiredKw, 1)} kW → next catalogue size ${r.generator.kw != null ? r.generator.kw + ' kW' : 'over the list'}.`,
          `Generator FLA = kVA ÷ (${Number(x.phase) === 3 ? '√3 × ' : ''}V) = ${num(r.generator.fla, 1)} A.`,
          `Feeder at 125% of FLA = ${num(r.feeder.designAmps, 1)} A → ${r.feeder.sizeLabel || 'over 500 kcmil'} ${C.mat(r.material)} (75 °C, Rule 4-004), overcurrent ${r.feeder.ocpd} A.`,
        ],
      }),
      h('div', { class: 'calc-minis' },
        mini('Required', `${num(r.load.requiredKw, 1)} kW / ${num(r.load.requiredKva, 1)} kVA`),
        mini('Generator FLA', `${num(r.generator.fla, 1)} A`),
        mini('Feeder conductor', r.feeder.sizeLabel ? `${r.feeder.sizeLabel} ${C.mat(r.material)}` : '—'),
        mini('Feeder overcurrent', `${r.feeder.ocpd} A`),
        mini('Transfer switch (ATS)', `${r.ats.rating} A`),
        r.feeder.bond ? mini('Bonding (Table 16)', `${CEC.sizeLabel(r.feeder.bond.cu)} Cu / ${CEC.sizeLabel(r.feeder.bond.al)} Al`) : null),
      r.warnings.length ? h('ul', { class: 'calc-why' }, r.warnings.map((wn) => h('li', null, wn))) : null,
      h('p', { class: 'calc-note muted' }, 'One-line / ATS: the transfer switch isolates the normal and standby sources so they never parallel; rate it at or above the feeder overcurrent and the switched load. For an optional-standby system the genset and transfer equipment follow Section 46; an emergency/life-safety system has stricter rules. VERIFY the demand factor and the transfer-equipment rating.'),
      refs('CEC Section 46 (emergency / optional-standby) — VERIFY', 'Section 8 optional-standby demand factor — VERIFY', 'Rule 4-004 / Tables 2, 4 (feeder conductor)', 'Rule 8-104 (125% continuous)'),
      designAidNote('Motor starting (locked-rotor) kVA, not running kW, governs where a large motor starts across the line — confirm with the genset manufacturer.'),
    ];
  });
}

// Company name for the printable label, set from settings in render().
let _companyName = 'Fishtape';
const ctxCompanyName = () => _companyName || 'Fishtape';

const ENG = { arcflash: arcflashTab, sccr: sccrTab, transformer: transformerTab, cablepull: cablepullTab, ductbank: ductbankTab, ground: groundTab, solarpv: solarPvTab, ess: essTab, generator: generatorTab };

const VIEWS = {
  'CEC-2024': { vd: cecVoltageDrop, wire: cecWire, conduit: cecConduit, box: cecBox, load: cecLoad, motor: cecMotor, ohms: ohmsTab, '3ph': threePhaseTab, ka: breakerKaTab, potlight: potlightTab, burial: burialTab, expansion: expansionTab, ...ENG },
  'NEC-2023': { vd: necVoltageDrop, wire: necWire, conduit: necConduit, box: necBox, load: necLoad, motor: necMotor, ohms: ohmsTab, '3ph': threePhaseTab, ka: breakerKaTab, potlight: potlightTab, burial: burialTab, expansion: expansionTab, ...ENG },
};

export default {
  id: 'calcs',
  title: 'Calculators',
  icon: 'calculator',
  group: 'field',
  perm: 'calcs',
  render(root, ctx) {
    ui = ctx.ui; h = ui.h;
    const s = ctx.store.settings();
    book = CEC.codeBookOf(s);
    province = s.company?.province || null;
    _companyName = s.company?.name || 'Fishtape';
    units = getUnits(s.units);
    const views = VIEWS[book];
    // No (or unknown) sub-route => the grouped hub; a valid id => that calculator on its own.
    const tab = views[ctx.params[0]] ? ctx.params[0] : null;
    const body = h('div', { class: 'calc-body' });
    const cec = book === 'CEC-2024';
    const amend = cec && province ? CEC.amendmentsFor(province) : [];
    const short = `${cec ? 'CEC 2024' : 'NEC 2023'} · ${imperial() ? 'feet and inches' : 'metres'}`;
    const hub = tab ? null : calcIndex(ctx);
    root.append(ui.page(
      tab
        ? {
          title: TAB_LABEL[tab], subtitle: `${short} · updates as you type`, className: 'calc-page',
          back: { href: '#/calcs', label: 'Calculators' },
          trailing: [ui.navButton({ icon: 'grid', label: 'Switch calculator', onClick: () => calcPicker(ctx, tab) })],
        }
        : {
          title: 'Calculators', subtitle: cec ? 'Canadian Electrical Code 2024 (CSA C22.1:24)' : 'NEC 2023', className: 'calc-page calc-hub-page',
          search: ui.searchField({ placeholder: `Search ${CALC_IDS.length} calculators`, label: 'Search calculators', onInput: (v) => hub.search(v) }),
        },
      body,
      codeFooter(cec, amend),
    ));
    const hash = globalThis.location?.hash || '';
    if (tab) {
      // Count an open once: a re-render of the same open calculator (a shell rebuild) is not a use.
      if (!(opened.tab === tab && opened.hash === hash)) noteUse(USAGE_LIST, tab, { uid: userId(ctx) });
      opened = { tab, hash };
      const draw = () => { ui.clear(body); body.append(views[tab](draw)); };
      draw();
    } else {
      opened = { tab: null, hash: '' };
      body.append(hub);
    }
    // Leaving for another route (the hash has changed by now) means the next open counts again.
    return () => { if ((globalThis.location?.hash || '') !== hash) opened = { tab: null, hash: '' }; };
  },
};
