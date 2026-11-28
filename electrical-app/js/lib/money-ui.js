// Small building blocks shared by the money screens (estimates, invoices, get paid, books, month-end,
// job costing, assemblies, price lists), on top of js/ui.js. Styled in css/estimate-experience.css.
// See docs/ux/flow-guide.md: inset grouped sections, a summary under the title, quiet disclosures.

/**
 * An inset grouped section that holds anything (a form, a line editor, a preview), with the same
 * header as ui.listGroup: card(ui, { header, action, footer, className, dataset }, ...children).
 */
export function card(ui, { header, action, footer, className, dataset, label } = {}, ...children) {
  const { h } = ui;
  return h('section', { class: ['ios-group', 'mx-section', className], dataset, 'aria-label': label || (typeof header === 'string' ? header : null) },
    header || action ? h('div', { class: 'ios-group-header' }, h('h2', null, header || ''), action || null) : null,
    h('div', { class: 'mx-card' }, children),
    footer ? h('p', { class: 'ios-group-footer' }, footer) : null);
}

/**
 * The few numbers that matter, under the title: summary(ui, [{ label, value, hint, tone, onClick, href, dataset }]).
 * Three fit across a phone. tone: 'danger' | 'success' | 'accent' | 'warning'.
 */
export function summary(ui, tiles, { label = 'Summary', className } = {}) {
  const { h } = ui;
  return h('div', { class: ['mx-summary', className], role: 'group', 'aria-label': label }, tiles.filter(Boolean).map((t) => {
    const tag = t.href ? 'a' : t.onClick ? 'button' : 'div';
    return h(tag, { class: ['mx-tile', t.tone ? `is-${t.tone}` : null, t.href || t.onClick ? 'is-link' : null], href: t.href, type: tag === 'button' ? 'button' : null, onClick: t.onClick, dataset: t.dataset },
      h('span', { class: 'mx-tile-label' }, t.label),
      h('span', { class: 'mx-tile-value num' }, t.value),
      t.hint ? h('span', { class: 'mx-tile-hint' }, t.hint) : null);
  }));
}

/** A quiet row that opens in place (advanced settings, long detail): details(ui, label, { open, className, onToggle }, ...children). */
export function details(ui, label, { open = false, className, onToggle } = {}, ...children) {
  const { h } = ui;
  return h('details', { class: ['mx-details', className], open, onToggle },
    h('summary', null, label), h('div', { class: 'mx-details-body' }, children));
}

/** A one-line note with an icon (info, a warning, a lock): note(ui, text, { tone, icon, dataset }). */
export function note(ui, text, { tone = 'info', icon, dataset, className } = {}) {
  const { h } = ui;
  const ic = icon || (tone === 'warning' || tone === 'danger' ? 'alert' : 'info');
  return h('div', { class: ['mx-note', `tone-${tone}`, className], dataset, role: tone === 'danger' ? 'alert' : null },
    h('span', { class: 'mx-note-icon', 'aria-hidden': 'true' }, ui.icon(ic, 18)), h('div', { class: 'mx-note-text' }, text));
}

/** "3 invoices" / "1 invoice". */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Does this text (lowercased) contain the search needle? Any of several fields. */
export const matches = (needle, ...fields) => !needle || fields.some((f) => String(f ?? '').toLowerCase().includes(needle));

/** A sheet that shows a record's figures as rows: factSheet(ui, { title, subtitle, rows: [[label, value]], actions, footer }). */
export function factSheet(ui, { title, subtitle, rows, groups, actions = [], footer, extra }) {
  const { h } = ui;
  const list = (items) => items.filter(Boolean).map(([label, value, o = {}]) => ui.listRow({ title: label, value: value ?? '—', chevron: false, ...o }));
  const s = ui.openSheet({
    title, subtitle,
    body: h('div', { class: 'mx-fact-sheet' },
      rows ? ui.listGroup({}, list(rows)) : null,
      (groups || []).map((g) => ui.listGroup({ header: g.header, footer: g.footer }, list(g.rows))),
      extra || null,
      footer ? h('p', { class: 'ios-group-footer' }, footer) : null),
    actions: typeof actions === 'function' ? actions(() => s.close()) : actions,
  });
  return s;
}
