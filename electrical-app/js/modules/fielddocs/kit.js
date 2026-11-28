// Small building blocks shared by the field-record screens (daily log, punch list, RFIs, submittals,
// fire-alarm verification, IR, testing, field tickets, safety). They follow docs/ux/flow-guide.md and
// are built only from ui.js components and tokens; their few styles live in css/fielddocs.css,
// which each screen loads with loadKitCss().
//   jobScope(ctx, { jobId, onPick })    the "which job" row on top of a list (opens pickJob)
//   pickJob(ctx, { ... })               a search-first job picker sheet, most-used first
//   group(ui, { header, footer }, ...)  an inset grouped card that holds form fields
//   more(ui, label, ...)                a quiet disclosure row for the less-used fields
//   choice(ui, options, value, fn)      big pass / fail / n/a style buttons (44pt, gloves)
//   dangerRow(ui, label, fn)            the red, last row (Delete …)
//   sheetFoot(ui, sheet, primary)       Cancel + the one primary button for a sheet footer
import { jobFocus, rankJobs, jobLabel } from '../../lib/job-focus.js';

export { jobLabel };

/** Load the kit's stylesheet once (css/fielddocs.css). */
export function loadKitCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/fielddocs.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/fielddocs.css';
  document.head.append(link);
}

const byNumberDesc = (a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true });

/**
 * Pick a job in a sheet: search first (over 6 jobs), the Working on job and the most-used first,
 * the current choice checked. Resolves to a job id, '' (All jobs), '__none' (not linked) or null.
 */
export function pickJob(ctx, { title = 'Show which job', current = '', allowAll = true, allowNone = false, jobs: given } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  return new Promise((resolve) => {
    let picked = null;
    const all = rankJobs((given || store.list('jobs')).slice().sort(byNumberDesc), { focus: jobFocus(store, auth) });
    const focus = jobFocus(store, auth);
    const list = h('div');
    const check = (id) => (current === id ? ui.icon('check', 18) : null);
    const paint = (q = '') => {
      const n = q.trim().toLowerCase();
      const rows = all.filter((j) => !n || `${jobLabel(j)} ${j.address || ''}`.toLowerCase().includes(n));
      ui.clear(list).append(
        !n && (allowAll || allowNone) ? ui.listGroup({},
          allowAll ? ui.listRow({ icon: 'layers', tone: 'gray', title: 'All jobs', onClick: () => done(''), accessory: check(''), chevron: false }) : null,
          allowNone ? ui.listRow({ icon: 'x', tone: 'gray', title: 'Not linked to a job', onClick: () => done('__none'), accessory: check('__none'), chevron: false }) : null) : '',
        ui.listGroup({ header: n ? `${rows.length} match${rows.length === 1 ? '' : 'es'}` : 'Jobs' },
          rows.map((j) => ui.listRow({ icon: 'briefcase', tone: j.id === focus ? 'amber' : 'orange', title: jobLabel(j),
            subtitle: [j.id === focus ? 'Working on' : null, j.address].filter(Boolean).join(' · ') || null,
            onClick: () => done(j.id), accessory: check(j.id), chevron: false })),
          !rows.length ? ui.listRow({ title: 'No job matches', subtitle: 'Try a job number, a name or a street' }) : null));
    };
    const done = (id) => { picked = id; sheet.close(); };
    paint();
    const searchable = all.length > 6;
    const sheet = ui.openSheet({
      title, detent: searchable ? 'large' : undefined,
      body: h('div', { class: 'stack' }, searchable ? ui.searchField({ placeholder: 'Find a job', label: 'Find a job', onInput: paint }) : null, list),
      initialFocus: searchable ? 'input[type=search]' : null,
      onClose: () => resolve(picked),
    });
  });
}

/**
 * The job a list is showing, as one tappable row on top: "All jobs" or "1234 · Smith reno". It
 * replaces the old job dropdown and the "Showing … · Show all" note; the picker has All jobs on top.
 */
export function jobScope(ctx, { jobId, onPick, allowNone = true, label = 'Job' }) {
  const { store, ui, auth } = ctx;
  const job = jobId && jobId !== '__none' ? store.get('jobs', jobId) : null;
  const focus = jobFocus(store, auth);
  const title = jobId === '__none' ? 'Not linked to a job' : job ? jobLabel(job) : 'All jobs';
  const subtitle = job ? [job.id === focus ? 'Working on' : null, job.address].filter(Boolean).join(' · ') || 'This job only' : jobId === '__none' ? 'Records with no job' : 'Tap to show one job';
  return ui.listGroup({ className: 'fd-scope', label },
    ui.listRow({ icon: job ? 'briefcase' : 'layers', tone: job ? (job.id === focus ? 'amber' : 'orange') : 'gray', title, subtitle,
      value: job || jobId === '__none' ? 'Change' : 'Pick',
      dataset: { jobScope: jobId || 'all' },
      label: `${label}: ${title}. Change`,
      onClick: async () => { const id = await pickJob(ctx, { current: jobId || '', allowNone }); if (id != null) onPick(id); } }));
}

/** An inset grouped card holding form fields: group(ui, { header, footer, className }, ...children). */
export function group(ui, { header, footer, className, dataset } = {}, ...children) {
  const { h } = ui;
  return h('section', { class: ['ios-group', 'fd-group', className], 'aria-label': typeof header === 'string' ? header : null, dataset },
    header ? h('div', { class: 'ios-group-header' }, h('h2', null, header)) : null,
    h('div', { class: 'fd-card' }, children.flat(Infinity).filter((c) => c != null && c !== false)),
    footer ? h('p', { class: 'ios-group-footer' }, footer) : null);
}

/** A quiet disclosure for the less-used fields: more(ui, 'More details', ...children). */
export function more(ui, label, ...children) {
  const { h } = ui;
  return h('details', { class: 'fd-more' }, h('summary', null, label), h('div', { class: 'fd-more-body' }, children.flat(Infinity).filter(Boolean)));
}

/**
 * Big choice buttons (a radiogroup): choice(ui, [[value, label, tone]], current, onChange, { label }).
 * Tones: success, danger, neutral, accent. Tap the selected one again to clear it when `clearable`.
 */
export function choice(ui, options, value, onChange, { label = '', clearable = false, className } = {}) {
  const { h } = ui;
  let cur = value ?? '';
  const host = h('div', { class: ['fd-choice', className], role: 'radiogroup', 'aria-label': label });
  const btns = options.map(([v, text, tone]) => h('button', {
    type: 'button', role: 'radio', class: ['fd-choice-btn', `tone-${tone || 'neutral'}`], dataset: { value: v },
    onClick: () => { const next = clearable && cur === v ? '' : v; set(next); ui.haptic('selection'); onChange(next); },
  }, text));
  const set = (v) => { cur = v; btns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === v))); };
  host.append(...btns);
  set(cur);
  host.set = set;
  return host;
}

/** The red, centred last row (Delete report). Confirm in the handler. */
export function dangerRow(ui, label, onClick) {
  return ui.listGroup({ className: 'fd-danger' }, ui.listRow({ title: label, danger: true, onClick }));
}

/** Sheet footer: Cancel on the left, the one primary on the right (they fill the width on phones). */
export function sheetFoot(ui, getSheet, primary) {
  return [ui.button('Cancel', { variant: 'ghost', onClick: () => getSheet()?.close() }), primary];
}

/** "Today", "Yesterday" or "Tue, Nov 24". */
export function dayLabel(ui, day) {
  if (!day) return '—';
  const d = ui.daysUntil(day);
  if (d === 0) return 'Today';
  if (d === -1) return 'Yesterday';
  if (d === 1) return 'Tomorrow';
  return ui.fmtDate(day, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** "November 2026" for grouping lists by month. */
export function monthLabel(day) {
  if (!day) return 'No date';
  const d = new Date(String(day).slice(0, 10) + 'T00:00:00');
  return Number.isNaN(d.getTime()) ? 'No date' : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

/** Group rows by a key, keeping first-seen order: [[key, rows]]. */
export function groupBy(rows, keyOf) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return [...m.entries()];
}

/** Does a record match a search needle over the given strings? */
export const matches = (needle, ...parts) => !needle || parts.flat().filter(Boolean).join(' ').toLowerCase().includes(needle);
