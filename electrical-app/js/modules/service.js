// Service management (#/service): recurring maintenance agreements and the per-site asset registry.
//   #/service?tab=due          agreements due for a visit (office)
//   #/service?tab=agreements   the agreement list (office)
//   #/service?tab=assets       equipment installed at customer sites (everyone)
//   #/service/asset/:id        one asset
// Pure logic: js/lib/service.js. Recurring visits are logged by hand (local-first, no scheduler):
// "Log a visit" records it, moves the due date on, and can spin up a job for the crew.
// Apple-style flow (docs/ux/flow-guide.md): segments, a "due" status card, inset grouped rows
// (swipe to log a visit), edits in sheets, the create action in the action bar.
import { newAgreement, newAsset, isDue, logVisitPatch, FREQUENCIES, AGREEMENT_STATUSES, ASSET_TYPES, intervalMonths, warrantyState, agreementLabel, assetLabel } from '../lib/service.js';
import { photoStrip } from '../lib/safety-capture.js';
import { moneyFormatter } from '../lib/money.js';
import { moreFields, switchRow } from './clients.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/service.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/service.css';
  document.head.append(link);
}

export default {
  id: 'service',
  title: 'Service',
  icon: 'wrench',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    loadCss();
    const [sub, id] = ctx.params;
    if (sub === 'asset' && id) return assetView(root, ctx, id);
    return home(root, ctx);
  },
};

const clientName = (store, id) => (id ? store.get('clients', id)?.name || '—' : '—');
const typeName = (t) => String(t || 'other').replace(/-/g, ' ');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const ASSET_ICON = { panel: 'panel', service: 'zap', generator: 'zap', 'transfer-switch': 'sliders', 'ev-charger': 'zap', ups: 'box', lighting: 'sun', motor: 'settings', 'hvac-electrical': 'settings', 'fire-alarm': 'bell', other: 'box' };
const STATUS_TONE = { active: 'success', paused: 'warning' };
const short = (ui, d) => ui.fmtDate(d, { month: 'short', day: 'numeric', year: 'numeric' });

function home(root, ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const office = auth.can('clients');
  const tabs = [
    office ? { id: 'due', label: 'Due' } : null,
    office ? { id: 'agreements', label: 'Agreements' } : null,
    { id: 'assets', label: 'Site assets' },
  ].filter(Boolean);
  let tab = tabs.some((t) => t.id === ctx.query.tab) ? ctx.query.tab : tabs[0].id;
  let q = '';
  const segHost = h('div');
  const body = h('div', { class: 'sv-body' });
  const barHost = h('div');
  const searchEl = ui.searchField({ placeholder: 'Assets, makes, serials, sites', label: 'Search site assets', onInput: (v) => { q = v; draw(); } });
  const dueCount = () => store.list('serviceAgreements', (a) => a.status === 'active' && isDue(a, ui.today())).length;
  const draw = () => {
    ui.clear(segHost);
    if (tabs.length > 1) {
      segHost.append(ui.segmented(tabs.map((t) => ({ ...t, count: t.id === 'due' ? (dueCount() || null) : null })), tab,
        (t) => { tab = t; history.replaceState(null, '', `#/service?tab=${t}`); draw(); }, { label: 'Service view', className: 'sv-seg' }));
    }
    searchEl.hidden = !(tab === 'assets' && store.count('assets') > 8);
    ui.clear(body);
    try { ({ due: dueTab, agreements: agreementsTab, assets: assetsTab }[tab])(body, ctx, { q: searchEl.hidden ? '' : q }); }
    catch (e) { console.error(e); body.append(ui.empty({ icon: 'alert', title: 'Something went wrong', text: e.message })); }
    ui.clear(barHost);
    if (tab === 'agreements') barHost.append(ui.actionBar({ label: 'New agreement', icon: 'plus', onClick: () => editAgreement(ctx) }));
    if (tab === 'assets') barHost.append(ui.actionBar({ label: 'New asset', icon: 'plus', onClick: () => createAsset(ctx) }));
  };
  root.append(ui.page({
    title: 'Service', subtitle: 'Maintenance agreements and the gear you look after',
    className: 'is-reading sv-page', search: searchEl,
  }, segHost, body, barHost));
  draw();
  const offs = ['serviceAgreements', 'assets'].map((c) => store.on(c, () => { if (!document.querySelector('.sheet, .dialog')) draw(); }));
  return () => offs.forEach((f) => f());
}

// ---------- agreements ----------
function agreementsTab(el, ctx) {
  const { store, ui } = ctx;
  const money = moneyFormatter(store.settings());
  const rows = store.list('serviceAgreements').sort((a, b) => String(a.nextDueDate || '').localeCompare(String(b.nextDueDate || '')));
  if (!rows.length) {
    el.append(ui.empty({ icon: 'wrench', title: 'No service agreements', text: 'Set up recurring maintenance — quarterly generator checks, annual thermal scans — and never miss a visit.' }));
    return;
  }
  const row = (a) => ui.listRow({
    icon: 'wrench', tone: a.status === 'active' ? 'teal' : 'gray',
    title: clientName(store, a.clientId),
    subtitle: [agreementLabel(a), `every ${intervalMonths(a)} mo`, a.nextDueDate ? `next ${short(ui, a.nextDueDate)}` : null].filter(Boolean).join(' · '),
    value: a.priceCents == null ? null : money(a.priceCents),
    badge: a.status && a.status !== 'active' ? ui.badge(a.status, STATUS_TONE[a.status] || 'neutral') : null,
    onClick: () => editAgreement(ctx, a.id), dataset: { agreement: a.id },
    swipe: a.status === 'active' ? [{ label: 'Log visit', icon: 'check', tone: 'success', onClick: () => logVisit(ctx, a) }] : [],
  });
  const active = rows.filter((a) => (a.status || 'active') === 'active');
  const rest = rows.filter((a) => (a.status || 'active') !== 'active');
  if (active.length) el.append(ui.listGroup({ header: `Active · ${active.length}`, footer: 'Tap an agreement to edit it. Swipe left to log a visit.' }, active.map(row)));
  if (rest.length) el.append(ui.listGroup({ header: `Paused or ended · ${rest.length}` }, rest.map(row)));
}

function editAgreement(ctx, id = null) {
  const { store, ui } = ctx;
  const clients = store.list('clients').sort((a, b) => a.name.localeCompare(b.name));
  const a = id ? store.get('serviceAgreements', id) : newAgreement({ by: store.actorId, startDate: ui.today() });
  if (!a) { ui.toast('That agreement is gone.', 'error'); return; }
  const sheet = ui.formSheet({
    title: id ? 'Edit agreement' : 'New agreement',
    fields: [
      { label: 'Client', name: 'clientId', type: 'select', rank: 'clients', required: true, value: a.clientId || '', options: [{ value: '', label: '— choose —' }, ...ui.recordOptions(clients)] },
      { label: 'Title', name: 'title', value: a.title, span: true, placeholder: 'Quarterly generator maintenance' },
      { label: 'Frequency', name: 'frequency', type: 'select', value: a.frequency || 'quarterly', options: FREQUENCIES.map((f) => ({ value: f.id, label: f.label })) },
      { label: 'Start / next due', name: 'nextDueDate', type: 'date', value: a.nextDueDate || a.startDate || ui.today() },
      { label: 'Price per visit', name: 'priceCents', type: 'money', value: a.priceCents },
      { label: 'Status', name: 'status', type: 'select', value: a.status || 'active', options: AGREEMENT_STATUSES.map((s) => ({ value: s, label: cap(s) })) },
      moreFields(ui, [
        { label: 'Custom interval (months)', name: 'intervalMonths', type: 'number', min: '1', max: '120', value: a.intervalMonths ?? 3, hint: 'Used when frequency is Custom' },
        { label: 'Billing', name: 'billing', type: 'select', value: a.billing || 'per-visit', options: [{ value: 'per-visit', label: 'Per visit' }, { value: 'monthly', label: 'Monthly' }, { value: 'annual', label: 'Yearly' }] },
        { label: 'Notes', name: 'notes', type: 'textarea', value: a.notes, span: true },
      ], { label: 'Custom interval, billing and notes', open: Boolean(id && (a.notes || a.frequency === 'custom' || (a.billing && a.billing !== 'per-visit'))) }),
    ],
    submitLabel: id ? 'Save' : 'Create agreement',
    danger: id ? { label: 'Delete', onClick: () => { store.remove('serviceAgreements', id); ui.toast('Agreement deleted'); } } : null,
    extra: id && (a.status || 'active') === 'active' ? ctx.ui.listGroup({ className: 'sv-sheet-rows' }, ui.listRow({ icon: 'check', tone: 'green', title: 'Log a visit', subtitle: `Due ${a.nextDueDate ? short(ui, a.nextDueDate) : '—'}`, onClick: () => { sheet.close(); logVisit(ctx, a); } })) : null,
    onSubmit: (v) => {
      if (!v.clientId) { ui.toast('Pick a client', 'error'); return false; }
      const patch = {
        clientId: v.clientId, title: v.title || 'Maintenance agreement', frequency: v.frequency,
        intervalMonths: Math.max(1, Number(v.intervalMonths) || 3), priceCents: v.priceCents ?? null, billing: v.billing,
        status: v.status, startDate: a.startDate || v.nextDueDate, nextDueDate: v.nextDueDate, notes: v.notes || '',
      };
      if (id) store.update('serviceAgreements', id, patch);
      else store.add('serviceAgreements', { ...a, ...patch });
      ui.toast(id ? 'Agreement saved' : 'Agreement created', 'success');
    },
  });
}

// ---------- due ----------
function dueTab(el, ctx) {
  const { store, ui } = ctx;
  const today = ui.today();
  const all = store.list('serviceAgreements', (a) => a.status === 'active');
  const due = all.filter((a) => isDue(a, today)).sort((a, b) => String(a.nextDueDate).localeCompare(String(b.nextDueDate)));
  const soon = all.filter((a) => !isDue(a, today) && a.nextDueDate && a.nextDueDate <= ui.today(14)).sort((a, b) => String(a.nextDueDate).localeCompare(String(b.nextDueDate)));
  el.append(ui.statusCard({
    tone: due.length ? 'warning' : 'success', icon: due.length ? 'wrench' : 'check', eyebrow: 'Maintenance', label: 'Maintenance due',
    title: due.length ? `${due.length} visit${due.length === 1 ? '' : 's'} due` : 'Nothing due',
    meta: soon.length ? `${soon.length} more in the next two weeks` : 'No other visits are due in the next two weeks.',
  }));
  if (!due.length && !soon.length) return;
  const row = (a, overdue) => ui.listRow({
    icon: 'wrench', tone: overdue ? 'red' : 'orange',
    title: clientName(store, a.clientId), subtitle: `${agreementLabel(a)} · due ${short(ui, a.nextDueDate)}`,
    badge: overdue ? ui.badge('Due', 'danger') : null,
    onClick: () => logVisit(ctx, a), dataset: { due: a.id },
    swipe: [{ label: 'Edit', icon: 'edit', tone: 'neutral', onClick: () => editAgreement(ctx, a.id) }],
  });
  if (due.length) el.append(ui.listGroup({ header: `Due now · ${due.length}`, footer: 'Tap a visit to log it.' }, due.map((a) => row(a, true))));
  if (soon.length) el.append(ui.listGroup({ header: `Coming up · ${soon.length}` }, soon.map((a) => row(a, false))));
}

function logVisit(ctx, a) {
  const { store, ui, auth, nav } = ctx;
  const { h } = ui;
  const note = h('textarea', { class: 'input', rows: 3, placeholder: 'What was done (optional)', 'aria-label': 'Visit notes' });
  const makeJob = h('input', { type: 'checkbox', checked: false, 'aria-label': 'Also create a job for this visit' });
  const s = ui.openSheet({
    title: 'Log visit', subtitle: `${clientName(store, a.clientId)} · ${agreementLabel(a)}`,
    body: h('div', { class: 'sv-sheet' },
      ui.listGroup({ footer: `Records today's visit and moves the next due date to ${ui.fmtDate(require_next(a))}.` },
        h('div', { class: 'sv-inset' }, note),
        auth.can('jobs') ? switchRow(ui, { title: 'Also create a job for this visit', subtitle: 'Opens it for the crew', input: makeJob }) : null)),
    actions: [
      h('span', { class: 'grow' }),
      ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Log visit', { variant: 'primary', icon: 'check', onClick: () => {
        let jobId = null;
        if (makeJob.checked && auth.can('jobs')) {
          const job = store.add('jobs', { number: store.nextNumber('job'), title: `${agreementLabel(a)} — service visit`, clientId: a.clientId || null,
            status: 'scheduled', startDate: ui.today(), endDate: '', crewIds: [], changeOrders: [], description: note.value.slice(0, 500) });
          jobId = job.id;
        }
        store.update('serviceAgreements', a.id, logVisitPatch(a, { jobId, note: note.value }));
        s.close();
        ui.toast(jobId ? 'Visit logged and job created.' : 'Visit logged.', 'success');
        if (jobId) nav(`#/jobs/${jobId}`);
      } }),
    ],
  });
}
const require_next = (a) => { const p = logVisitPatch(a); return p.nextDueDate; };

// ---------- assets ----------
function warrantyBadge(ui, x, today) {
  const w = warrantyState(x, today);
  if (!w) return null;
  return w === 'expired' ? ui.badge('Warranty expired', 'danger') : w === 'expiring' ? ui.badge(`Warranty to ${ui.fmtDate(x.warrantyUntil, { month: 'short', day: 'numeric' })}`, 'warning') : null;
}

function assetsTab(el, ctx, { q }) {
  const { store, ui } = ctx;
  const today = ui.today();
  const clients = new Map(store.list('clients').map((c) => [c.id, c.name]));
  const term = String(q || '').trim().toLowerCase();
  const all = store.list('assets');
  const rows = all.filter((x) => !term || [assetLabel(x), x.type, x.make, x.model, x.serial, x.location, clients.get(x.clientId)].join(' ').toLowerCase().includes(term))
    .sort((a, b) => String(clients.get(a.clientId) || '~').localeCompare(String(clients.get(b.clientId) || '~')) || assetLabel(a).localeCompare(assetLabel(b)));
  if (!all.length) {
    el.append(ui.empty({ icon: 'box', title: 'No site assets yet', text: 'Log the panels, generators, EV chargers and gear you install or maintain, with make, model, serial and warranty — the start of a service history per site.' }));
    return;
  }
  if (!rows.length) { el.append(ui.empty({ icon: 'search', title: 'No assets match', text: 'Try a make, a serial number or a site.', compact: true })); return; }
  // Grouped by site (the client), the way a tech looks for gear.
  const bySite = new Map();
  for (const x of rows) { const k = clients.get(x.clientId) || 'No site'; if (!bySite.has(k)) bySite.set(k, []); bySite.get(k).push(x); }
  for (const [site, list] of bySite) {
    el.append(ui.listGroup({ header: `${site} · ${list.length}` }, list.map((x) => ui.listRow({
      icon: ASSET_ICON[x.type] || 'box', tone: x.status === 'needs-attention' ? 'red' : x.status === 'retired' ? 'gray' : 'teal',
      title: assetLabel(x), subtitle: [cap(typeName(x.type)), [x.make, x.model].filter(Boolean).join(' '), x.location].filter(Boolean).join(' · '),
      badge: x.status === 'needs-attention' ? ui.badge('Needs attention', 'danger') : warrantyBadge(ui, x, today),
      href: `#/service/asset/${x.id}`, dataset: { asset: x.id },
    }))));
  }
}

function createAsset(ctx) {
  const { store, nav } = ctx;
  const a = store.add('assets', newAsset({ by: store.actorId }));
  nav(`#/service/asset/${a.id}`);
}

function assetView(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const a = store.get('assets', id);
  if (!a) { ui.toast('That asset is gone.', 'error'); nav('#/service?tab=assets'); return; }
  a.photos = a.photos || [];
  const clients = store.list('clients').sort((x, y) => x.name.localeCompare(y.name));
  const jobs = store.list('jobs').sort((x, y) => (y.number || '').localeCompare(x.number || ''));
  const save = (patch) => store.update('assets', id, patch);
  const titleEl = () => root.querySelector('.page-head h1');

  // Every field saves as you type (no Save button): the record is the screen.
  const fieldEl = (f, onVal, delay = 500) => {
    const el = ui.field(f);
    const c = el.querySelector('[name]');
    c.addEventListener(c.tagName === 'SELECT' ? 'change' : 'input', () => {
      onVal(ui.readForm(el)[f.name]);
      clearTimeout(el._t); el._t = setTimeout(() => save(collect()), delay);
      if (f.name === 'name' || f.name === 'make' || f.name === 'model') { const t = titleEl(); if (t) t.textContent = assetLabel(a); }
    });
    return el;
  };
  const collect = () => ({ name: a.name, type: a.type, clientId: a.clientId, jobId: a.jobId, location: a.location, make: a.make, model: a.model, serial: a.serial, specs: a.specs, installedAt: a.installedAt, warrantyUntil: a.warrantyUntil, status: a.status, notes: a.notes });
  const inset = (...fields) => h('div', { class: 'sv-inset form-grid' }, fields);

  const photos = photoStrip({ photos: a.photos, max: 4, label: 'Add nameplate photo', toast: ui.toast, onChange: () => save({ photos: a.photos }) });

  const remove = async () => {
    if (!(await ui.confirmDialog(`Delete the asset "${assetLabel(a)}"?`, { okLabel: 'Delete' }))) return;
    store.remove('assets', id); ui.toast('Asset deleted'); nav('#/service?tab=assets');
  };
  const w = warrantyState(a, ui.today());

  root.append(ui.page({
    title: assetLabel(a) || 'Asset',
    subtitle: [cap(typeName(a.type)), clientName(store, a.clientId) !== '—' ? clientName(store, a.clientId) : null].filter(Boolean).join(' · '),
    back: { href: '#/service?tab=assets', label: 'Site assets' },
    className: 'is-reading sv-page sv-asset-page',
  },
  w === 'expired' || w === 'expiring' || a.status === 'needs-attention' ? ui.statusCard({
    tone: a.status === 'needs-attention' || w === 'expired' ? 'danger' : 'warning', icon: 'alert', eyebrow: a.status === 'needs-attention' ? 'Needs attention' : 'Warranty', label: 'Asset status',
    title: a.status === 'needs-attention' ? 'This equipment needs attention' : w === 'expired' ? 'Warranty expired' : 'Warranty ends soon',
    meta: a.warrantyUntil ? `Warranty until ${ui.fmtDate(a.warrantyUntil)}` : null,
  }) : null,
  ui.listGroup({ header: 'Equipment', footer: 'Changes save as you type.' }, inset(
    fieldEl({ label: 'Name', name: 'name', value: a.name, placeholder: 'Main panel' }, (v) => { a.name = v; }),
    fieldEl({ label: 'Type', name: 'type', type: 'select', value: a.type || 'panel', options: ASSET_TYPES.map((t) => ({ value: t, label: cap(typeName(t)) })) }, (v) => { a.type = v; }, 0),
    fieldEl({ label: 'Status', name: 'status', type: 'select', value: a.status || 'in-service', options: [{ value: 'in-service', label: 'In service' }, { value: 'needs-attention', label: 'Needs attention' }, { value: 'retired', label: 'Retired' }] }, (v) => { a.status = v; }, 0),
    fieldEl({ label: 'Location on site', name: 'location', value: a.location, placeholder: 'Basement mechanical room' }, (v) => { a.location = v; }))),
  ui.listGroup({ header: 'Site' }, inset(
    fieldEl({ label: 'Client / site', name: 'clientId', type: 'select', rank: 'clients', value: a.clientId || '', options: [{ value: '', label: '—' }, ...ui.recordOptions(clients)] }, (v) => { a.clientId = v || null; }, 0),
    fieldEl({ label: 'Linked job', name: 'jobId', type: 'select', rank: 'jobs', value: a.jobId || '', options: [{ value: '', label: '—' }, ...ui.recordOptions(jobs, (j) => `${j.number} - ${j.title}`)] }, (v) => { a.jobId = v || null; }, 0))),
  ui.listGroup({ header: 'Nameplate' }, inset(
    fieldEl({ label: 'Make', name: 'make', value: a.make }, (v) => { a.make = v; }),
    fieldEl({ label: 'Model', name: 'model', value: a.model }, (v) => { a.model = v; }),
    fieldEl({ label: 'Serial', name: 'serial', value: a.serial }, (v) => { a.serial = v; }),
    fieldEl({ label: 'Ratings / specs', name: 'specs', value: a.specs, span: true, placeholder: '200 A, 120/240 V, 42 circuits' }, (v) => { a.specs = v; }))),
  ui.listGroup({ header: 'Nameplate photos' }, h('div', { class: 'sv-inset' }, photos)),
  ui.listGroup({ header: 'Dates and notes' }, inset(
    fieldEl({ label: 'Installed', name: 'installedAt', type: 'date', value: a.installedAt }, (v) => { a.installedAt = v || null; }, 0),
    fieldEl({ label: 'Warranty until', name: 'warrantyUntil', type: 'date', value: a.warrantyUntil }, (v) => { a.warrantyUntil = v || null; }, 0),
    fieldEl({ label: 'Notes', name: 'notes', type: 'textarea', value: a.notes, span: true }, (v) => { a.notes = v; }))),
  a.jobId && store.get('jobs', a.jobId) ? ui.listGroup({}, ui.listRow({ icon: 'briefcase', tone: 'orange', title: `Open ${store.get('jobs', a.jobId).number}`, subtitle: store.get('jobs', a.jobId).title, href: `#/jobs/${a.jobId}` })) : null,
  ui.listGroup({ className: 'sv-danger' }, ui.listRow({ title: 'Delete asset', danger: true, onClick: remove }))));
}
