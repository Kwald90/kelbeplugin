// Pickers in a bottom sheet, for the plans and files screens (drawings, drawing register, files,
// walkthroughs, AR tape). The flow guide's picker pattern (docs/ux/flow-guide.md "Pickers"):
// a search field when the list is long, rows most-used first, a check on the current choice.
//
//   pickSheet(ui, { title, subtitle, items, current, searchPlaceholder })  -> Promise<id | null>
//   filterButton(ui, { label, value, onClick, dataset })                   "Job  All jobs ⌄" pill
//   jobItems(jobs, { all, none, label })                                   All jobs, Not linked, then each job
//   grouped(sheet)                                                         a sheet of inset lists: grouped background

/**
 * Pick one item in a sheet. items: [{ id, title, subtitle, icon, tone, leading, header }].
 * An item with `header` starts a new group. Resolves to the picked id, or null when dismissed.
 */
export function pickSheet(ui, { title, subtitle, items = [], current = null, searchPlaceholder = 'Search', emptyTitle = 'Nothing matches', emptyText = 'Try another word.' }) {
  const { h } = ui;
  return new Promise((resolve) => {
    let picked = null;
    const searchable = items.length > 7;
    const list = h('div', { class: 'pf-pick-list' });
    const paint = (q = '') => {
      const n = q.trim().toLowerCase();
      const rows = items.filter((it) => !n || `${it.title} ${it.subtitle || ''} ${it.keywords || ''}`.toLowerCase().includes(n));
      ui.clear(list);
      if (!rows.length) { list.append(ui.empty({ compact: true, icon: 'search', title: emptyTitle, text: emptyText })); return; }
      // Group runs of rows that share a header (a header item starts a new group).
      const groups = [];
      for (const it of rows) {
        if (!groups.length || (it.header && !n)) groups.push({ header: n ? null : it.header || null, rows: [] });
        groups[groups.length - 1].rows.push(it);
      }
      for (const g of groups) {
        list.append(ui.listGroup({ header: g.header || undefined }, g.rows.map((it) => ui.listRow({
          icon: it.leading ? null : it.icon, tone: it.tone, leading: it.leading, title: it.title, subtitle: it.subtitle || null,
          chevron: false, accessory: it.id === current ? ui.icon('check', 20) : null,
          label: it.id === current ? `${it.title}, current` : null, dataset: { pick: String(it.id) },
          onClick: () => { picked = it.id; sheet.close(); },
        }))));
      }
    };
    paint();
    const sheet = grouped(ui.openSheet({
      title, subtitle, detent: searchable ? 'large' : undefined,
      body: h('div', { class: 'stack pf-pick' }, searchable ? ui.searchField({ placeholder: searchPlaceholder, onInput: paint }) : null, list),
      initialFocus: searchable && !(globalThis.matchMedia?.('(pointer: coarse)').matches) ? 'input[type=search]' : null,
      onClose: () => resolve(picked),
    }));
  });
}

/**
 * A sheet that holds inset grouped lists gets the grouped background (as in iOS), so its white rows
 * read as rows and not as the sheet itself. Returns the sheet.
 */
export function grouped(sheet) {
  sheet?.el?.classList.add('pf-grouped');
  return sheet;
}

/** A compact filter button under the search field: "Job · All jobs ⌄". */
export function filterButton(ui, { label, value, onClick, dataset, icon = 'briefcase' }) {
  const { h } = ui;
  return h('button', { type: 'button', class: 'pf-filter', onClick, dataset, 'aria-label': `${label}: ${value}. Change` },
    ui.icon(icon, 16), h('span', { class: 'pf-filter-label' }, label), h('span', { class: 'pf-filter-value' }, value), ui.icon('chevron-down', 16));
}

/** Items for a job filter: All jobs, Not linked to a job (optional), then each job (already ranked). */
export function jobItems(jobs, { all = 'All jobs', none = 'Not linked to a job', label = (j) => [j.number, j.title].filter(Boolean).join(' · ') } = {}) {
  return [
    all ? { id: '', title: all, icon: 'layers', tone: 'gray' } : null,
    none ? { id: '__none', title: none, icon: 'x', tone: 'gray' } : null,
    ...jobs.map((j, i) => ({ id: j.id, title: label(j), subtitle: j.address || null, icon: 'briefcase', tone: 'orange', keywords: j.title, header: i === 0 ? 'Jobs' : null })),
  ].filter(Boolean);
}
