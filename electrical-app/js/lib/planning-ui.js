// Small UI helpers shared by the people-and-planning screens (schedule, work plans, employees,
// labour, SOPs, compliance). Built only from ui.js components (docs/ux/flow-guide.md).

/** Load a stylesheet once (screens whose CSS index.html does not link). */
export function loadCss(href) {
  if (typeof document === 'undefined' || document.querySelector(`link[href$="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

/**
 * A picker sheet: a search field (when the list is long) and rows, the current choice checked.
 * items: [{ id, title, subtitle?, leading?, icon?, tone? }]. Resolves to the picked id, or null when
 * dismissed. `allLabel` adds a first row for "all" / "none" (id '').
 */
export function pickerSheet(ui, { title, subtitle, items, current = '', allLabel = null, allSubtitle = null, placeholder = 'Search', empty = 'Nothing matches' }) {
  const { h } = ui;
  return new Promise((resolve) => {
    let picked = null;
    const list = h('div');
    const long = items.length > 7;
    const check = (id) => (String(current ?? '') === String(id) ? ui.icon('check', 18) : null);
    const paint = (q = '') => {
      const n = q.trim().toLowerCase();
      const rows = items.filter((it) => !n || `${it.title} ${it.subtitle || ''} ${it.search || ''}`.toLowerCase().includes(n));
      ui.clear(list).append(ui.listGroup({},
        allLabel && !n ? ui.listRow({ title: allLabel, subtitle: allSubtitle, icon: 'list', tone: 'gray', chevron: false, accessory: check(''), label: String(current ?? '') === '' ? `${allLabel}, selected` : null, onClick: () => done('') }) : null,
        rows.map((it) => ui.listRow({
          title: it.title, subtitle: it.subtitle || null, leading: it.leading || null, icon: it.leading ? null : it.icon, tone: it.tone,
          chevron: false, accessory: check(it.id), label: String(current ?? '') === String(it.id) ? `${it.title}, selected` : null, onClick: () => done(it.id),
        })),
        !rows.length ? ui.listRow({ title: empty, subtitle: n ? 'Try another word' : null }) : null));
    };
    const done = (id) => { picked = id; sheet.close(); };
    paint();
    const sheet = ui.openSheet({
      title, subtitle, detent: long ? 'large' : undefined,
      body: h('div', { class: 'stack' }, long ? ui.searchField({ placeholder, onInput: paint }) : null, list),
      initialFocus: long ? 'input[type=search]' : null,
      onClose: () => resolve(picked),
    });
  });
}

/** A person's avatar (the coloured initials disc). */
export function avatar(ui, p, size) {
  const el = ui.h('span', { class: ['avatar', size ? `avatar-${size}` : null], style: { background: p?.color || '#5f5a51' }, 'aria-hidden': 'true' }, ui.initials(p?.name || '?'));
  return el;
}

/** A filter pill: a rounded button showing the current choice, with an optional clear button. */
export function filterPill(ui, { label, value, on, onClick, onClear, icon }) {
  const { h } = ui;
  return h('span', { class: ['pl-pill', on ? 'is-on' : null] },
    h('button', { type: 'button', class: 'pl-pill-btn', onClick, 'aria-label': `${label}: ${value}` },
      icon ? ui.icon(icon, 16) : null, h('span', { class: 'pl-pill-text' }, value), ui.icon('chevron-down', 14)),
    on && onClear ? h('button', { type: 'button', class: 'pl-pill-clear', 'aria-label': `Clear ${label.toLowerCase()} filter`, onClick: onClear }, ui.icon('x', 14)) : null);
}
