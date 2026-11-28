// Clients (S12): list, detail with related records, add/edit/delete.
// Apple-style flow (docs/ux/flow-guide.md): the list is search, a type segment and inset grouped
// rows (swipe to call, email or edit); a client is a status card, contact rows, one row per kind of
// record (each its own screen with Back), the tax-exemption and credit groups, then Delete.
// Release 1 (docs/releases/r1-get-paid.md 3.2, 4.6): the tax-exemption evidence group (evidence
// only: the exemption is marked on each job it applies to), the credit group (application, limit,
// terms, statement email, reminders, hold override) and a printable blank credit application.
import { invoiceShown, docTotals } from '../lib/money.js';
import { EXEMPT_BASES } from '../lib/exemption.js';
import { PROVINCES, provincialTaxId, exemptNumberProblem } from '../lib/tax.js';
import { printNode } from '../lib/doc-view.js';
import { openLeadSheet, leadStageBadge, stageLabel } from './leads.js';
import { moduleOn } from '../lib/modules.js';
import { BILLING_MODES } from '../lib/tm.js';
import { lastEdited } from './drawings.js';
import { qboBadge, lookupAction } from '../lib/qbo-ui.js';

const TYPES = ['residential', 'commercial', 'industrial'];
const TYPE_TILE = { residential: 'blue', commercial: 'orange', industrial: 'gray' };
const CLOSED_JOB = new Set(['complete', 'invoiced']);
const typeLabel = (t) => (t ? t[0].toUpperCase() + t.slice(1) : 'Client');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const telOf = (phone) => String(phone || '').replace(/[^0-9+]/g, '');

/** The client an invoice belongs to: its own clientId, else its job's. */
export function invoiceClientId(store, inv) {
  if (inv.clientId) return inv.clientId;
  return inv.jobId ? store.get('jobs', inv.jobId)?.clientId || null : null;
}

export function clientBalanceCents(store, clientId) {
  return store.list('invoices', (i) => i.status !== 'void' && i.status !== 'draft' && invoiceClientId(store, i) === clientId)
    .reduce((s, i) => s + Math.max(0, invoiceShown(store, i).balanceCents), 0);
}

// ---- small building blocks shared by the sales screens (clients, leads, sequences, service) ----

/**
 * Fields that most records don't need, behind a "More details" disclosure inside a form sheet.
 * readForm still reads them (they stay in the form). Open when any of them already has a value.
 */
export function moreFields(ui, fields, { label = 'More details', open } = {}) {
  const list = fields.filter(Boolean);
  const filled = open ?? list.some((f) => !(f instanceof Node) && f.value != null && f.value !== '' && f.value !== false && !(Array.isArray(f.value) && !f.value.length));
  return ui.h('details', { class: 'crm-more span-2', open: filled },
    ui.h('summary', null, label), ui.formGrid(list));
}

/** A row with an on/off switch; the whole row toggles it (a <label>). */
export function switchRow(ui, { title, subtitle, input }) {
  const { h } = ui;
  input.classList.add('switch');
  input.setAttribute('role', 'switch');
  return h('div', { class: 'ios-row-wrap', role: 'listitem' }, h('label', { class: 'ios-row crm-switch-row' },
    h('span', { class: 'ios-row-body' },
      h('span', { class: 'ios-row-text' }, h('span', { class: 'ios-row-title' }, title), subtitle ? h('span', { class: 'ios-row-sub' }, subtitle) : null),
      input)));
}

/** A row that holds form controls (an input and a button) inside an inset group. */
export function controlRow(ui, ...kids) {
  return ui.h('div', { class: 'ios-row-wrap', role: 'listitem' }, ui.h('div', { class: 'crm-control-row' }, kids));
}

/** A round initials avatar, coloured by client type. */
function avatar(ui, c) {
  return ui.h('span', { class: ['ios-tile', 'crm-initials', `tone-${TYPE_TILE[c?.type] || 'gray'}`], 'aria-hidden': 'true' }, ui.initials(c?.name || ''));
}

export function openClientSheet({ store, ui, nav }, client = null, { onSaved, prefill = {} } = {}) {
  const c = client || prefill;
  return ui.formSheet({
    title: client ? 'Edit client' : 'New client',
    submitLabel: client ? 'Save' : 'Add client',
    fields: [
      { label: 'Name', name: 'name', value: c.name, required: true, span: true },
      { label: 'Phone', name: 'phone', type: 'tel', value: c.phone },
      { label: 'Email', name: 'email', type: 'email', value: c.email },
      { label: 'Address', name: 'address', value: c.address, span: true },
      moreFields(ui, [
        { label: 'Type', name: 'type', type: 'select', value: c.type || 'residential', options: TYPES.map((t) => ({ value: t, label: typeLabel(t) })) },
        { label: 'Billing for new jobs', name: 'billingMode', type: 'select', value: c.billingMode || '', hint: 'e.g. this customer is always time & material',
          options: [{ value: '', label: 'Company default' }, ...BILLING_MODES.map((m) => ({ value: m.value, label: `Always ${m.label.toLowerCase()}` }))] },
        { label: 'Tags', name: 'tags', value: (c.tags || []).join(', '), hint: 'Comma separated, e.g. repeat, referral', span: true },
        { label: 'Notes', name: 'notes', type: 'textarea', value: c.notes, span: true },
      ], { label: 'Type, billing, tags and notes', open: Boolean(client && ((c.tags || []).length || c.notes || c.billingMode || (c.type && c.type !== 'residential'))) }),
    ],
    danger: client ? { label: 'Delete', onClick: () => deleteClient({ store, ui, nav }, client) } : null,
    onSubmit(v) {
      v.tags = String(v.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
      v.billingMode = v.billingMode === 'tm' || v.billingMode === 'fixed' ? v.billingMode : null;
      const saved = client ? store.update('clients', client.id, v) : store.add('clients', v);
      ui.toast(client ? 'Client saved' : `${saved.name || 'Client'} added`, 'success');
      onSaved?.(saved);
    },
  });
}

async function deleteClient({ store, ui, nav }, client) {
  const jobs = store.count('jobs', (j) => j.clientId === client.id);
  const msg = jobs ? `${client.name} has ${jobs} job(s). They will keep their history but lose the client link.` : `Delete ${client.name}?`;
  if (!(await ui.confirmDialog(msg, { title: 'Delete client', okLabel: 'Delete' }))) return;
  store.remove('clients', client.id);
  ui.toast('Client deleted');
  nav('#/clients');
}

/**
 * Clients list: search first, a type segment (All · Residential · Commercial · Industrial), then an
 * inset grouped list (A–Z sections once it is long). Swipe a client to call, email or edit it.
 */
function listView(root, ctx) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  let q = '', type = TYPES.includes(ctx.query.type) ? ctx.query.type : 'all';
  const body = h('div', { class: 'crm-list' });
  const showOwed = moduleOn(store.settings(), 'invoices');
  const add = () => openClientSheet(ctx, null, { onSaved: (c) => nav('#/clients/' + c.id) });

  const row = (c) => {
    const phone = telOf(c.phone);
    return ui.listRow({
      leading: avatar(ui, c),
      title: c.name,
      subtitle: [c.openJobs ? plural(c.openJobs, 'open job') : null, c.phone, c.address].filter(Boolean).join(' · ') || typeLabel(c.type),
      value: showOwed && c.balance > 0 ? h('span', { class: 'crm-owed' }, ui.fmtMoney(c.balance)) : null,
      href: '#/clients/' + c.id, dataset: { client: c.id },
      swipe: [
        phone ? { label: 'Call', icon: 'phone', tone: 'success', onClick: () => { location.href = 'tel:' + phone; } } : null,
        c.email ? { label: 'Email', icon: 'mail', tone: 'info', onClick: () => { location.href = 'mailto:' + c.email; } } : null,
        { label: 'Edit', icon: 'edit', tone: 'neutral', onClick: () => openClientSheet(ctx, store.get('clients', c.id)) },
      ],
    });
  };

  const draw = () => {
    ui.clear(body);
    const term = q.trim().toLowerCase();
    const rows = store.list('clients', (c) => (type === 'all' || c.type === type) &&
      (!term || [c.name, c.email, c.phone, c.address, ...(c.tags || [])].join(' ').toLowerCase().includes(term)))
      .map((c) => ({
        ...c,
        openJobs: store.count('jobs', (j) => j.clientId === c.id && !CLOSED_JOB.has(j.status)),
        balance: clientBalanceCents(store, c.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!rows.length) {
      body.append(ui.empty({ icon: 'users', title: term || type !== 'all' ? 'No matching clients' : 'No clients yet',
        text: term ? 'Try a name, a phone number, a street or a tag.' : type !== 'all' ? `No ${type} clients yet.` : 'Add the people and companies you work for.',
        action: term ? null : ui.button('Add client', { variant: 'primary', icon: 'plus', onClick: add }) }));
      return;
    }
    if (!term && rows.length > 12) {
      const groups = new Map();
      for (const c of rows) {
        const k = /[a-z]/i.test(c.name[0] || '') ? c.name[0].toUpperCase() : '#';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(c);
      }
      for (const [k, list] of groups) body.append(ui.listGroup({ header: k, className: 'crm-letter' }, list.map(row)));
    } else {
      body.append(ui.listGroup({ header: plural(rows.length, 'client') }, rows.map(row)));
    }
    body.append(h('p', { class: 'ios-group-footer crm-hint' }, 'Tip: swipe a client left to call, email or edit.'));
  };

  const seg = ui.segmented([{ id: 'all', label: 'All' }, ...TYPES.map((t) => ({ id: t, label: typeLabel(t) }))], type,
    (id) => { type = id; draw(); }, { label: 'Client type', className: 'crm-seg' });
  root.append(ui.page({
    title: 'Clients',
    subtitle: plural(store.count('clients'), 'client'),
    className: 'is-reading crm-page',
    search: ui.searchField({ placeholder: 'Name, phone, street or tag', label: 'Search clients', onInput: (v) => { q = v; draw(); } }),
  }, seg, body, ui.actionBar({ label: 'Add client', icon: 'plus', onClick: add })));
  draw();
  return store.on('*', (e) => { if (['clients', 'jobs', 'invoices', 'payments'].includes(e.coll)) draw(); });
}

// The kinds of records a client has; each is its own screen (#/clients/<id>?tab=<id>).
const SECTION_META = {
  jobs: { label: 'Jobs', icon: 'briefcase', tone: 'orange' },
  estimates: { label: 'Estimates', icon: 'file-text', tone: 'blue' },
  invoices: { label: 'Invoices', icon: 'receipt', tone: 'green' },
  leads: { label: 'Leads', icon: 'funnel', tone: 'purple' },
  drawings: { label: 'Drawings', icon: 'pen', tone: 'red' },
};

function detailView(root, ctx, id) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  const on = (m) => (ctx.on ? ctx.on(m) : moduleOn(store.settings(), m));
  const money = !auth || auth.can('invoices') || auth.can('estimates');
  const tab = ctx.query.tab || 'overview';

  const draw = () => {
    ui.clear(root);
    const c = store.get('clients', id);
    if (!c) {
      root.append(ui.page({ title: 'Client not found', back: { href: '#/clients', label: 'Clients' } },
        ui.empty({ icon: 'users', title: 'This client no longer exists', action: ui.button('Back to clients', { href: '#/clients' }) })));
      return;
    }
    const jobs = store.list('jobs', (j) => j.clientId === id);
    const jobIds = new Set(jobs.map((j) => j.id));
    const estimates = store.list('estimates', (e) => e.clientId === id || (e.jobId && jobIds.has(e.jobId)));
    const invoices = store.list('invoices', (i) => invoiceClientId(store, i) === id);
    const leads = store.list('leads', (l) => l.clientId === id);
    const drawings = store.list('drawings', (d) => d.clientId === id || (d.jobId && jobIds.has(d.jobId)), { omit: ['underlay', 'strokes', 'texts', 'rooms', 'history', 'tombstones'] });
    const owed = clientBalanceCents(store, id);
    const lifetime = invoices.filter((i) => i.status !== 'void').reduce((s, i) => s + docTotals(i).totalCents, 0);
    const openJobs = jobs.filter((j) => !CLOSED_JOB.has(j.status)).length;
    const phone = telOf(c.phone);
    const records = { jobs, estimates, invoices, leads, drawings };

    // Sections for turned-off modules are left out; their records are kept.
    const sections = ['jobs', on('estimates') ? 'estimates' : null, on('invoices') ? 'invoices' : null, on('leads') ? 'leads' : null, on('drawings') ? 'drawings' : null].filter(Boolean);
    const href = (t) => `#/clients/${encodeURIComponent(id)}${t === 'overview' ? '' : `?tab=${t}`}`;
    const newLead = () => openLeadSheet(ctx, null, { prefill: { clientId: id, contactName: c.name, email: c.email, phone: c.phone } });

    // ---- a section screen: back to the client, sibling sections in a scrollable row ----
    if (tab !== 'overview' && sections.includes(tab)) {
      const meta = SECTION_META[tab];
      const content = sectionBody(tab);
      root.append(ui.page({ title: meta.label, subtitle: c.name, back: { href: href('overview'), label: c.name }, className: 'is-reading crm-page crm-section-page' },
        h('div', { class: 'crm-tabs-row' }, ui.tabs([{ id: 'overview', label: 'Overview' }, ...sections.map((t) => ({ id: t, label: `${SECTION_META[t].label} ${records[t].length}` }))], tab, (t) => nav(href(t)))),
        ...content));
      return;
    }

    function sectionBody(t) {
      const jobLabel = (jid) => store.get('jobs', jid)?.number || null;
      const short = (d) => (d ? ui.fmtDate(d, { month: 'short', day: 'numeric', year: 'numeric' }) : null);
      if (t === 'jobs') {
        const newJob = ui.actionBar({ label: 'New job', icon: 'plus', href: `#/jobs?new=1&clientId=${id}` });
        if (!jobs.length) return [ui.empty({ icon: 'briefcase', title: 'No jobs yet', text: `Jobs for ${c.name} show up here.` }), newJob];
        const sorted = [...jobs].sort((a, b) => (CLOSED_JOB.has(a.status) - CLOSED_JOB.has(b.status)) || String(b.startDate || '').localeCompare(String(a.startDate || '')));
        return [ui.listGroup({ header: `${plural(jobs.length, 'job')} · ${openJobs} open` }, sorted.map((j) => ui.listRow({
          leading: h('span', { class: ['ios-dot', `status-${j.status}`], 'aria-hidden': 'true' }),
          title: j.title || j.number, subtitle: [j.number, String(j.status || '').replace(/-/g, ' '), j.startDate ? `Starts ${short(j.startDate)}` : null].filter(Boolean).join(' · '),
          href: '#/jobs/' + j.id,
        }))), newJob];
      }
      if (t === 'estimates') {
        const newEst = ui.actionBar({ label: 'New estimate', icon: 'plus', href: `#/estimates/new?clientId=${id}` });
        if (!estimates.length) return [ui.empty({ icon: 'file-text', title: 'No estimates yet', text: `Quote ${c.name} and it shows up here.` }), newEst];
        return [ui.listGroup({ header: plural(estimates.length, 'estimate') }, estimates.map((e) => ui.listRow({
          icon: 'file-text', tone: 'blue', title: e.title || e.number, subtitle: [e.number, e.jobId ? jobLabel(e.jobId) : null].filter(Boolean).join(' · '),
          badge: ui.statusBadge(e.status), value: ui.fmtMoney(docTotals(e).totalCents), href: '#/estimates/' + e.id,
        }))), newEst];
      }
      if (t === 'invoices') {
        if (!invoices.length) return [ui.empty({ icon: 'receipt', title: 'No invoices yet', text: 'Invoices for this client and their jobs show up here.' })];
        const sorted = [...invoices].sort((a, b) => String(b.dueDate || '').localeCompare(String(a.dueDate || '')));
        return [ui.listGroup({ header: plural(invoices.length, 'invoice'), footer: owed > 0 ? `${ui.fmtMoney(owed)} owed in all.` : null }, sorted.map((i) => {
          const shown = invoiceShown(store, i);
          const bal = Math.max(0, shown.balanceCents);
          return ui.listRow({
            icon: 'receipt', tone: 'green', title: [i.number, i.jobId ? jobLabel(i.jobId) : null].filter(Boolean).join(' · '),
            subtitle: [i.dueDate ? `Due ${short(i.dueDate)}` : null, `Total ${ui.fmtMoney(docTotals(i).totalCents)}`].filter(Boolean).join(' · '),
            badge: ui.statusBadge(shown.status), value: bal > 0 ? ui.fmtMoney(bal) : null, href: '#/invoices/' + i.id,
          });
        }))];
      }
      if (t === 'leads') {
        const add = ui.actionBar({ label: 'New lead', icon: 'plus', onClick: newLead });
        if (!leads.length) return [ui.empty({ icon: 'funnel', title: 'No leads for this client', text: 'New enquiries from this client show up here.' }), add];
        return [ui.listGroup({ header: plural(leads.length, 'lead') }, leads.map((l) => ui.listRow({
          icon: 'funnel', tone: 'purple', title: l.title, subtitle: [stageLabel(store, l.stage), l.nextActionAt ? `Next ${short(l.nextActionAt)}` : null].filter(Boolean).join(' · '),
          badge: leadStageBadge(ui, store, l.stage), value: ui.fmtMoney(l.valueCents, { whole: true }), onClick: () => openLeadSheet(ctx, store.get('leads', l.id)),
        }))), add];
      }
      // Drawings: one drawing set per customer. The action opens it, or starts it.
      const open = ui.actionBar({ label: `Open ${c.name}'s drawings`, icon: 'pen', href: `#/drawings/customer?clientId=${encodeURIComponent(id)}` });
      if (!drawings.length) return [ui.empty({ icon: 'pen', title: 'No drawings yet', text: 'Open the customer\'s drawings to start their plan set. Drawings on their jobs show up here too.' }), open];
      return [
        ui.listGroup({}, ui.listRow({ icon: 'layers', tone: 'gray', title: 'All their drawings', value: String(drawings.length), href: `#/drawings?clientId=${encodeURIComponent(id)}` })),
        h('div', { class: 'crm-drawings' }, drawings.map((d) => h('a', { class: 'crm-drawing', href: '#/drawings/' + d.id },
          d.thumb ? h('img', { src: d.thumb, alt: '' }) : h('div', { class: 'crm-drawing-ph' }, ui.icon('pen', 28)),
          h('div', { class: 'crm-drawing-name' }, d.name), h('div', { class: 'crm-drawing-sub' }, [d.jobId ? jobLabel(d.jobId) : null, lastEdited(ui, d)].filter(Boolean).join(' · '))))),
        open];
    }

    // ---- the overview ----
    const hold = c.credit?.hold?.on ? c.credit.hold : null;
    const showMoney = on('invoices') && money;
    const status = hold
      ? ui.statusCard({ tone: 'danger', icon: 'alert', eyebrow: 'Credit hold', label: 'Client status', title: HOLD_REASON[hold.reason] || 'Hold work',
        meta: [hold.since ? `Since ${ui.fmtDate(hold.since)}` : null, showMoney && owed > 0 ? `${ui.fmtMoney(owed)} owed` : null].filter(Boolean).join(' · ') || null })
      : showMoney && owed > 0
        ? ui.statusCard({ tone: 'warning', icon: 'receipt', eyebrow: 'Owed', label: 'Client status', title: ui.fmtMoney(owed),
          meta: `${plural(openJobs, 'open job')} · ${ui.fmtMoney(lifetime, { whole: true })} invoiced to date`,
          action: sections.includes('invoices') ? ui.button('See invoices', { href: href('invoices'), size: 'lg' }) : null })
        : ui.statusCard({ tone: 'neutral', icon: 'users', eyebrow: typeLabel(c.type), label: 'Client status', title: openJobs ? plural(openJobs, 'open job') : 'No open jobs',
          meta: showMoney ? `${ui.fmtMoney(lifetime, { whole: true })} invoiced to date` : null });
    status.dataset.clientStatus = hold ? 'hold' : owed > 0 ? 'owed' : 'clear';

    const billing = BILLING_MODES.find((m) => m.value === c.billingMode);
    const contact = ui.listGroup({ className: 'crm-contact' },
      c.phone ? ui.listRow({ icon: 'phone', tone: 'green', title: c.phone, subtitle: 'Call', href: 'tel:' + phone, chevron: false }) : null,
      c.email ? ui.listRow({ icon: 'mail', tone: 'blue', title: c.email, subtitle: 'Email', href: 'mailto:' + c.email, chevron: false }) : null,
      c.address ? ui.listRow({ icon: 'map-pin', tone: 'red', title: c.address, subtitle: 'Directions in Maps', href: 'https://maps.apple.com/?q=' + encodeURIComponent(c.address), target: '_blank', rel: 'noopener', multiline: true }) : null,
      !c.phone && !c.email && !c.address ? ui.listRow({ icon: 'user', tone: 'gray', title: 'No contact details yet', subtitle: 'Add a phone, email or address', onClick: () => openClientSheet(ctx, c) }) : null,
      (c.tags || []).length ? ui.listRow({ icon: 'star', tone: 'purple', title: h('span', { class: 'crm-tags' }, c.tags.map((t) => ui.badge(t))), subtitle: 'Tags', multiline: true }) : null,
      billing ? ui.listRow({ icon: 'dollar', tone: 'green', title: 'Billing for new jobs', value: `Always ${billing.label.toLowerCase()}` }) : null,
      c.notes ? ui.listRow({ icon: 'info', tone: 'gray', title: h('span', { class: 'crm-notes' }, c.notes), subtitle: 'Notes', multiline: true }) : null);

    const recordsGroup = ui.listGroup({ header: 'Work with this client', className: 'crm-sections' }, sections.map((t) => {
      const sub = t === 'jobs' ? (openJobs ? `${openJobs} open` : null)
        : t === 'invoices' && showMoney && owed > 0 ? `${ui.fmtMoney(owed)} owed`
          : t === 'leads' ? (() => { const n = leads.filter((l) => !['won', 'lost'].includes(l.stage)).length; return n ? `${n} open` : null; })() : null;
      return ui.listRow({ icon: SECTION_META[t].icon, tone: SECTION_META[t].tone, title: SECTION_META[t].label, subtitle: sub, value: String(records[t].length), href: href(t), dataset: { clientSection: t } });
    }),
    on('estimates') ? ui.listRow({ icon: 'plus', tone: 'amber', title: 'New estimate', href: `#/estimates/new?clientId=${id}` }) : null,
    on('leads') ? ui.listRow({ icon: 'plus', tone: 'amber', title: 'New lead', onClick: newLead }) : null);

    const qbo = lookupAction(ctx, { entity: 'customers', clientId: id });

    root.append(ui.page({
      title: c.name,
      subtitle: h('span', { class: 'crm-sub-line' }, typeLabel(c.type), qboBadge(ctx, 'clients', id, { record: c })),
      back: { href: '#/clients', label: 'Clients' },
      className: 'is-reading crm-page crm-client-page',
      trailing: [ui.navButton({ text: 'Edit', label: `Edit ${c.name}`, onClick: () => openClientSheet(ctx, c) })],
    },
    status,
    contact,
    recordsGroup,
    exemptionCard(ctx, c),
    creditCard(ctx, c, { money: !auth || (typeof auth.seesMoney === 'function' ? auth.seesMoney() : auth.can('invoices')) }),
    qbo ? h('div', { class: 'crm-qbo' }, qbo) : null,
    ui.listGroup({ className: 'crm-danger' }, ui.listRow({ title: 'Delete client', danger: true, onClick: () => deleteClient(ctx, c) })),
    ui.actionBar({ label: 'New job', icon: 'plus', href: `#/jobs?new=1&clientId=${id}` },
      phone ? { label: '', icon: 'phone', title: `Call ${c.name}`, href: 'tel:' + phone } : null,
      c.email ? { label: '', icon: 'mail', title: `Email ${c.name}`, href: 'mailto:' + c.email } : null)));
  };
  draw();
  return store.on('*', (e) => { if (['clients', 'jobs', 'estimates', 'invoices', 'payments', 'leads', 'drawings'].includes(e.coll)) draw(); });
}

// ---- tax exemption evidence (r1-get-paid.md 2.9, 3.2) ------------------------------------

const BASIS_LABEL = Object.fromEntries(EXEMPT_BASES.map((b) => [b.id, b.label]));
const DETAIL_LABEL = { name: 'Name', registryNo: 'Status registry no.', band: 'Band', reserve: 'Reserve', farmCertNo: 'Farm certificate no.', department: 'Federal department', endCustomer: 'End customer', note: 'Note' };
const filled = (v) => v != null && String(v).trim() !== '';

/** The evidence on file for a client, as [label, value] rows. */
export function exemptionRows(c) {
  const d = c.taxExemptDetails || {};
  const tax = provincialTaxId(c.taxExemptProvince) || 'RST/PST';
  return [
    c.taxExemptBasis ? ['Basis', BASIS_LABEL[c.taxExemptBasis] || c.taxExemptBasis] : null,
    filled(c.taxExemptNumber) ? [`${tax} number`, c.taxExemptNumber] : null,
    c.taxExemptProvince ? ['Province', PROVINCES.find((x) => x.code === c.taxExemptProvince)?.name || c.taxExemptProvince] : null,
    ...Object.keys(DETAIL_LABEL).filter((k) => filled(d[k])).map((k) => [DETAIL_LABEL[k], d[k]]),
  ].filter(Boolean);
}

function exemptionCard(ctx, c) {
  const { ui, auth } = ctx;
  const canEdit = !auth || auth.can('clients');
  const rows = exemptionRows(c);
  const warn = exemptNumberProblem({ province: c.taxExemptProvince, basis: c.taxExemptBasis, number: c.taxExemptNumber });
  const footer = [c.taxExemptCheckedAt ? `Evidence checked ${ui.fmtDate(c.taxExemptCheckedAt)}.` : null,
    'This is evidence on file. Mark the exemption on each job it applies to.'].filter(Boolean).join(' ');
  const group = ui.listGroup({ header: 'Tax exemption', footer, className: 'crm-facts crm-tax' },
    rows.length ? rows.map(([k, v]) => ui.listRow({ title: k, value: v })) : ui.listRow({ title: 'No exemption evidence on file' }),
    warn ? ui.listRow({ icon: 'alert', tone: 'orange', title: warn, multiline: true }) : null,
    canEdit ? ui.listRow({ icon: rows.length ? 'edit' : 'plus', tone: 'blue', title: rows.length ? 'Edit exemption evidence' : 'Add exemption evidence', onClick: () => openExemptionSheet(ctx, c) }) : null);
  group.dataset.exemptionCard = '1';
  return group;
}

function openExemptionSheet({ store, ui }, c) {
  const d = c.taxExemptDetails || {};
  const province = c.taxExemptProvince || store.settings().company?.province || '';
  ui.formSheet({
    title: `Tax exemption · ${c.name}`,
    submitLabel: 'Save',
    fields: [
      { label: 'Why the customer may be exempt', name: 'taxExemptBasis', type: 'select', value: c.taxExemptBasis || '', span: true,
        options: [{ value: '', label: 'No exemption on file' }, ...EXEMPT_BASES.map((b) => ({ value: b.id, label: b.label }))] },
      { label: 'RST or PST number', name: 'taxExemptNumber', value: c.taxExemptNumber || '', hint: 'Manitoba: 7 digits (Bulletin 004). The format is only checked as a warning.' },
      { label: 'Province', name: 'taxExemptProvince', type: 'select', value: ['MB', 'SK', 'BC'].includes(province) ? province : '',
        options: [{ value: '', label: '—' }, ...PROVINCES.filter((p) => ['MB', 'SK', 'BC'].includes(p.code)).map((p) => ({ value: p.code, label: p.name }))] },
      { label: 'Evidence checked on', name: 'taxExemptCheckedAt', type: 'date', value: c.taxExemptCheckedAt || ui.today(), hint: 'When you last saw their certificate or licence' },
      moreFields(ui, [
        { label: 'Name (person or band)', name: 'd.name', value: d.name || '', hint: 'First Nations' },
        { label: 'Status registry number', name: 'd.registryNo', value: d.registryNo || '', hint: 'First Nations' },
        { label: 'Band', name: 'd.band', value: d.band || '', hint: 'First Nations' },
        { label: 'Reserve', name: 'd.reserve', value: d.reserve || '', hint: 'First Nations' },
        { label: 'Farm-use certificate number', name: 'd.farmCertNo', value: d.farmCertNo || '' },
        { label: 'Federal department', name: 'd.department', value: d.department || '' },
      ], { label: 'First Nations, farm or federal details' }),
      { label: 'Note', name: 'd.note', type: 'textarea', rows: 2, value: d.note || '', span: true },
    ],
    extra: ui.h('p', { class: 'muted crm-sub' }, 'Evidence only. An exemption applies per contract: mark it on each job (Job → Contract and payment) before invoicing without RST.'),
    onSubmit(v) {
      const details = {};
      for (const k of ['name', 'registryNo', 'band', 'reserve', 'farmCertNo', 'department', 'note']) { const x = String(v[`d.${k}`] || '').trim(); if (x) details[k] = x; }
      const basis = v.taxExemptBasis || null;
      const number = String(v.taxExemptNumber || '').trim() || null;
      const patch = basis || number || Object.keys(details).length
        ? { taxExemptBasis: basis, taxExemptNumber: number, taxExemptProvince: v.taxExemptProvince || null, taxExemptDetails: details, taxExemptCheckedAt: v.taxExemptCheckedAt || null }
        : { taxExemptBasis: null, taxExemptNumber: null, taxExemptProvince: null, taxExemptDetails: null, taxExemptCheckedAt: null };
      store.update('clients', c.id, patch, { summary: 'Tax exemption evidence' });
      const warn = exemptNumberProblem({ province: patch.taxExemptProvince, basis, number });
      ui.toast(warn ? `Saved. ${warn}` : 'Exemption evidence saved', warn ? 'info' : 'success', warn ? 6000 : 2600);
    },
  });
}

// ---- credit (r1-get-paid.md 4.6) ------------------------------------------------------

const APPLICATION_STATUS = [
  { value: 'none', label: 'No application' }, { value: 'sent', label: 'Application sent' }, { value: 'received', label: 'Application received' },
  { value: 'approved', label: 'Approved' }, { value: 'declined', label: 'Declined' },
];
const HOLD_MODES = [
  { value: 'auto', label: 'Automatic (past due or over the limit)' }, { value: 'hold', label: 'Hold work (forced)' }, { value: 'release', label: 'Don’t hold (forced)' },
];
const HOLD_REASON = { past_due: 'Past due: hold work', over_limit: 'Over the credit limit: hold work' };

function creditCard(ctx, c, { money }) {
  const { ui, auth } = ctx;
  const { h } = ui;
  const cr = c.credit || {};
  const canEdit = !auth || auth.can('invoices');
  const hold = cr.hold?.on ? ui.listRow({ icon: 'alert', tone: 'red', title: HOLD_REASON[cr.hold.reason] || 'Hold work',
    subtitle: cr.hold.since ? `Since ${ui.fmtDate(cr.hold.since)}` : null, dataset: { creditHold: '1' } }) : null;
  const ov = cr.holdOverride?.mode && cr.holdOverride.mode !== 'auto' ? ui.listRow({ icon: 'lock', tone: 'gray', multiline: true,
    title: `${cr.holdOverride.mode === 'hold' ? 'Held' : 'Not held'} by ${cr.holdOverride.by || 'the office'}${cr.holdOverride.until ? ` until ${ui.fmtDate(cr.holdOverride.until)}` : ''}`,
    subtitle: cr.holdOverride.reason || null }) : null;
  const status = APPLICATION_STATUS.find((x) => x.value === (cr.applicationStatus || 'none'))?.label;
  const rows = [
    ['Application', [status, cr.applicationSentAt ? `sent ${ui.fmtDate(cr.applicationSentAt)}` : null, cr.applicationReceivedAt ? `received ${ui.fmtDate(cr.applicationReceivedAt)}` : null].filter(Boolean).join(', ')],
    cr.approvedAt || cr.approvedBy ? ['Approved', [cr.approvedBy, cr.approvedAt ? ui.fmtDate(cr.approvedAt) : null].filter(Boolean).join(', ')] : null,
    money ? ['Credit limit', Number.isInteger(cr.limitCents) ? ui.fmtMoney(cr.limitCents, { whole: true }) : 'No limit'] : null,
    ['Terms', cr.termsDays ? `Net ${cr.termsDays} days` : 'From the invoice'],
    cr.statementEmail ? ['Statements to', cr.statementEmail] : null,
    cr.remindersPaused ? ['Reminders', 'Paused'] : null,
  ].filter(Boolean);
  const group = ui.listGroup({ header: 'Credit', className: 'crm-facts crm-credit' },
    hold, ov,
    rows.map(([k, v]) => ui.listRow({ title: k, value: v })),
    cr.note ? ui.listRow({ title: h('span', { class: 'crm-notes' }, cr.note), subtitle: 'Note', multiline: true }) : null,
    canEdit ? ui.listRow({ icon: 'edit', tone: 'blue', title: 'Edit credit details', onClick: () => openCreditSheet(ctx, c, { money }) }) : null,
    ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print credit application', onClick: () => printNode(creditApplicationNode(ctx, c)) }));
  group.dataset.creditCard = '1';
  return group;
}

/** The credit limit typed: null for a blank field (no limit), else whole cents, never negative. */
export function creditLimitFrom(raw, cents) {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Math.round(Number(cents));
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

function openCreditSheet({ store, ui, auth }, c, { money }) {
  const cr = c.credit || {};
  const ho = cr.holdOverride || {};
  ui.formSheet({
    title: `Credit · ${c.name}`,
    submitLabel: 'Save',
    fields: [
      { label: 'Credit application', name: 'applicationStatus', type: 'select', value: cr.applicationStatus || 'none', options: APPLICATION_STATUS },
      { label: 'Sent on', name: 'applicationSentAt', type: 'date', value: cr.applicationSentAt || '' },
      { label: 'Received on', name: 'applicationReceivedAt', type: 'date', value: cr.applicationReceivedAt || '' },
      { label: 'Approved on', name: 'approvedAt', type: 'date', value: cr.approvedAt || '' },
      { label: 'Approved by', name: 'approvedBy', value: cr.approvedBy || '' },
      money ? { label: 'Credit limit', name: 'limitCents', type: 'money', value: Number.isInteger(cr.limitCents) ? cr.limitCents : null, hint: 'Blank for no limit' } : null,
      { label: 'Payment terms (days)', name: 'termsDays', type: 'number', min: '0', step: '1', value: cr.termsDays ?? '', hint: 'Blank: the terms on each invoice' },
      { label: 'Statements and reminders to', name: 'statementEmail', type: 'email', value: cr.statementEmail || '', hint: 'Accounts payable. Blank uses the client’s email.' },
      { label: 'Pause payment reminders', name: 'remindersPaused', type: 'checkbox', value: Boolean(cr.remindersPaused) },
      { label: 'Hold work for this client', name: 'holdMode', type: 'select', value: ho.mode || 'auto', options: HOLD_MODES },
      { label: 'Until', name: 'holdUntil', type: 'date', value: ho.until || '', hint: 'Blank: until changed' },
      { label: 'Why', name: 'holdReason', value: ho.reason || '', span: true },
      { label: 'Note', name: 'note', type: 'textarea', rows: 2, value: cr.note || '', span: true },
    ].filter(Boolean),
    onSubmit(v, form) {
      const mode = v.holdMode || 'auto';
      const reason = String(v.holdReason || '').trim();
      if (mode !== 'auto' && reason.length < 3) { ui.toast('Say why the hold is forced', 'error'); return false; }
      const termsDays = v.termsDays == null || v.termsDays === '' ? null : Math.max(0, Math.round(Number(v.termsDays)));
      const overrideChanged = mode !== (ho.mode || 'auto') || (v.holdUntil || '') !== (ho.until || '') || reason !== (ho.reason || '');
      const credit = {
        ...cr,
        applicationStatus: v.applicationStatus || 'none',
        applicationSentAt: v.applicationSentAt || null,
        applicationReceivedAt: v.applicationReceivedAt || null,
        approvedAt: v.approvedAt || null,
        approvedBy: String(v.approvedBy || '').trim() || null,
        termsDays,
        statementEmail: String(v.statementEmail || '').trim() || null,
        remindersPaused: Boolean(v.remindersPaused),
        holdOverride: overrideChanged
          ? { mode, until: v.holdUntil || null, reason: reason || null, by: auth?.who?.().name || null, at: new Date().toISOString() }
          : (cr.holdOverride || { mode: 'auto' }),
        note: String(v.note || '').trim() || null,
      };
      // Blank is "no limit"; $0 is a real limit (cash only: any balance is over it).
      if (money) credit.limitCents = creditLimitFrom(form?.querySelector?.('[name="limitCents"]')?.value, v.limitCents);
      store.update('clients', c.id, { credit }, { summary: 'Credit details' });
      ui.toast('Credit details saved', 'success');
    },
  });
}

/** A blank credit application to print and hand to a general contractor or customer. */
export function creditApplicationNode({ store, ui }, client = null) {
  const { h } = ui;
  const s = store.settings();
  const co = s.company || {};
  const terms = client?.credit?.termsDays ? `Net ${client.credit.termsDays} days from the invoice date` : 'as stated on each invoice';
  const blank = (label, wide = false) => h('div', { class: ['crm-app-field', wide ? 'wide' : null] }, h('div', { class: 'doc-label' }, label), h('div', { class: 'crm-app-line' }));
  const section = (title, ...kids) => h('section', { class: 'crm-app-section' }, h('h4', null, title), h('div', { class: 'crm-app-grid' }, kids));
  return h('article', { class: 'doc-sheet crm-app', dataset: { creditApplication: '1' } },
    h('header', { class: 'doc-top' },
      h('div', null,
        h('div', { class: 'doc-brand' }, co.name || 'Company'),
        h('div', { class: 'doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · ')),
        co.gstHstNo ? h('div', { class: 'doc-small' }, `GST/HST No. ${co.gstHstNo}`) : null),
      h('div', { class: 'doc-title' }, h('div', { class: 'doc-kind' }, 'Credit application'),
        client ? h('div', { class: 'doc-small' }, `For ${client.name}`) : null)),
    section('Business',
      blank('Legal name', true), blank('Operating name (if different)', true),
      blank('Business address', true), blank('Mailing address (if different)', true),
      blank('Phone'), blank('Email for invoices and statements'),
      blank('Type of business (corporation, partnership, sole proprietor)'), blank('Years in business'),
      blank('GST/HST number'), blank('RST/PST number (attach your certificate if our work is exempt)')),
    section('Accounts payable contact',
      blank('Name'), blank('Title'), blank('Phone'), blank('Email')),
    section('Bank reference',
      blank('Bank and branch'), blank('Contact and phone'), blank('Account in the name of', true)),
    section('Trade references',
      blank('1. Company'), blank('Contact and phone'), blank('2. Company'), blank('Contact and phone'), blank('3. Company'), blank('Contact and phone')),
    section('Terms',
      h('p', { class: 'doc-small wide' }, `Payment terms: ${terms}.`),
      s.collections?.termsText ? h('p', { class: 'doc-small wide' }, s.collections.termsText) : null,
      blank('Credit limit requested')),
    section('Authorized signature',
      h('p', { class: 'doc-small wide' }, `I confirm the information above is true, and I authorize ${co.name || 'the company'} to contact the bank and trade references listed to assess this application. The information is used only to assess and manage credit.`),
      blank('Signature'), blank('Date'), blank('Name'), blank('Title')),
    h('footer', { class: 'doc-foot doc-small' }, `Please return it to ${co.name || 'us'}${co.email ? ` at ${co.email}` : ''}.`));
}

export default {
  id: 'clients',
  title: 'Clients',
  icon: 'users',
  group: 'sales',
  perm: 'clients',
  render(root, ctx) {
    if (ctx.params[0]) return detailView(root, ctx, ctx.params[0]);
    const off = listView(root, ctx);
    if (ctx.query.new) openClientSheet(ctx, null, { onSaved: (c) => ctx.nav('#/clients/' + c.id) });
    return off;
  },
};
