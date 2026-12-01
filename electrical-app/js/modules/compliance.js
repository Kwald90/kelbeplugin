// Compliance: permits, inspections, licences/certificates, code checklists.
// Checklists follow the company's code book: CEC 2024 with the province's
// amendments (js/lib/cec/checklists.js) by default, NEC 2023 when chosen.
// Apple-style (docs/ux/flow-guide.md): summary tiles, segments for the four lists, search, inset rows
// that open their record in a sheet, and the tab's "add" in the action bar. checklistCards stays as it
// was: Security (another screen) uses it.
import { cecTemplates } from '../lib/cec/checklists.js';
import { adoptionFor, permitAuthority, codeBookOf } from '../lib/cec/provinces.js';
import { provinceName } from '../lib/tax.js';
import { jobFocus, onJobFocus, rankJobs } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { loadCss } from '../lib/planning-ui.js';
import { inspectionShortfalls } from '../lib/photo-proof-ui.js';

// NEC 2023 checklist templates (article numbers); local amendments may differ,
// so the inspector's reading wins.
export const NEC_TEMPLATES = [
  {
    title: 'Residential rough-in (NEC 2023)', items: [
      ['Two or more 20A small-appliance branch circuits for kitchen/dining countertops', '210.11(C)(1)'],
      ['20A laundry circuit and 20A bathroom receptacle circuit', '210.11(C)(2)-(3)'],
      ['GFCI protection: kitchens, baths, laundry, garages, outdoors, basements, within 6 ft of sinks', '210.8(A)'],
      ['AFCI protection on 120V 15/20A branch circuits in habitable rooms, kitchens and laundry', '210.12(A)'],
      ['Receptacle spacing: no point along a wall more than 6 ft from a receptacle', '210.52(A)'],
      ['Countertop receptacle placement per 210.52(C)', '210.52(C)'],
      ['Tamper-resistant receptacles throughout the dwelling', '406.12'],
      ['Box fill calculated and within limits', '314.16'],
      ['Cables secured within 12 in. of boxes and every 4.5 ft (NM)', '334.30'],
      ['Equipment grounding conductors connected in every box', '250.148'],
      ['Lighting outlet and switch in every habitable room, bath, hallway, stair, garage', '210.70'],
    ],
  },
  {
    title: 'Service upgrade', items: [
      ['Service conductors sized for calculated load', '230.42 / 310.12'],
      ['Service disconnect readily accessible, nearest point of entry', '230.70(A)'],
      ['Emergency disconnect outside for one- and two-family dwellings', '230.85'],
      ['Grounding electrode system complete (rods, water pipe, Ufer as present)', '250.50 / 250.52'],
      ['Grounding electrode conductor sized per Table 250.66', '250.66'],
      ['Main bonding jumper installed; neutral and ground separated downstream', '250.24(B) / 250.142'],
      ['Working space: 30 in. wide, 36 in. deep, 6.5 ft headroom', '110.26(A)'],
      ['Surge protective device installed for dwelling service', '230.67'],
      ['Panel directory legible and complete', '408.4(A)'],
      ['Terminations torqued to manufacturer values', '110.14(D)'],
    ],
  },
  {
    title: 'Commercial tenant fit-out', items: [
      ['Load calculation and panel schedules match installed circuits', '220 / 408.4'],
      ['GFCI protection in commercial kitchens, rooftops, outdoors, bathrooms', '210.8(B)'],
      ['Wiring methods suitable for occupancy (MC/EMT; no NM where prohibited)', '334.10 / 334.12'],
      ['Raceways supported and secured', '358.30 / 330.30'],
      ['Egress and exit lighting on unswitched circuits / emergency source', '700.12 / 700.16'],
      ['Working clearance at panels and equipment maintained', '110.26'],
      ['Arc-flash hazard label on equipment', '110.16'],
      ['Available fault current marked at service', '110.24'],
      ['Fire-stopping at rated wall and floor penetrations', '300.21'],
      ['Lighting controls installed per energy code', 'Energy code'],
    ],
  },
  {
    title: 'EV charger install', items: [
      ['Branch circuit rated 125% of the EVSE continuous load', '625.42 / 210.19(A)'],
      ['Individual branch circuit for the EVSE', '625.40'],
      ['GFCI protection for personnel', '625.54'],
      ['Disconnect means for EVSE over 60A or over 150V to ground', '625.43'],
      ['EVSE listed and installed per its instructions', '625.5 / 110.3(B)'],
      ['Load calculation shows capacity, or energy management system in place', '220.87 / 625.42(A)'],
      ['Outdoor locations: equipment rated for the location', '625.50'],
      ['Conductors and overcurrent device torqued and labelled', '110.14(D)'],
    ],
  },
];

/** Kept for older imports; use templatesFor(settings). */
export const CODE_TEMPLATES = NEC_TEMPLATES;

/** Checklist templates for the company's code book and province. */
export function templatesFor(settings) {
  return codeBookOf(settings) === 'NEC-2023' ? NEC_TEMPLATES : cecTemplates(settings?.company?.province);
}

const RESULT_TONE = { scheduled: 'info', passed: 'success', failed: 'danger', partial: 'warning' };

export function certStatus(expiry, daysUntil) {
  if (!expiry) return 'valid';
  const d = daysUntil(expiry);
  return d < 0 ? 'expired' : d <= 30 ? 'expiring' : 'valid';
}

/**
 * Shared checklist editor used by Compliance (kind 'code') and Security (kind 'security').
 * Opens a wide sheet that edits items in place.
 */
export function openChecklist(ctx, id) {
  const { store, ui } = ctx;
  const { h } = ui;
  const cl = store.get('checklists', id);
  if (!cl) return;
  const draft = structuredClone(cl);
  const prog = h('div', { class: 'stack' });
  const drawProgress = () => {
    ui.clear(prog);
    const p = checklistProgress(draft);
    prog.append(h('div', { class: 'row' }, h('strong', null, `${p.done} of ${p.total} checked`), h('span', { class: 'grow' }),
      p.fail ? ui.badge(`${p.fail} failed`, 'danger') : null, p.pass ? ui.badge(`${p.pass} pass`, 'success') : null),
    h('div', { class: 'progress' }, h('i', { style: { width: `${p.total ? (p.done / p.total) * 100 : 0}%` } })));
  };
  const STATES = [['pass', 'Pass'], ['fail', 'Fail'], ['na', 'N/A'], ['open', 'Open']];
  const list = h('div', { class: 'check-items' }, draft.items.map((it) => {
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': it.text });
    const note = h('input', { class: 'input', placeholder: 'Note', value: it.note || '', 'aria-label': 'Note', onInput: (e) => { it.note = e.target.value; } });
    const drawSeg = () => {
      ui.clear(seg);
      for (const [v, label] of STATES) {
        seg.append(h('button', { type: 'button', role: 'radio', class: ['seg-btn', v], 'aria-checked': String(it.status === v),
          onClick: () => { it.status = v; drawSeg(); drawProgress(); } }, label));
      }
    };
    drawSeg();
    return h('div', { class: ['check-item', `is-${it.status}`] },
      h('div', { class: 'check-text' }, h('div', null, it.text), it.ref ? h('div', { class: 'meta muted mono' }, it.ref) : null),
      seg, note);
  }));
  drawProgress();
  const save = (complete) => {
    const patch = { items: draft.items };
    if (complete === true) patch.completedAt = new Date().toISOString();
    if (complete === false) patch.completedAt = null;
    store.update('checklists', id, patch, { summary: `${cl.title}${complete ? ' completed' : ''}` });
    ui.toast(complete ? 'Checklist completed' : 'Saved', 'success');
    sheet.close();
  };
  const job = cl.jobId && store.get('jobs', cl.jobId);
  const sheet = ui.openSheet({
    title: cl.title, wide: true,
    body: h('div', { class: 'stack' },
      job ? h('div', { class: 'muted' }, 'Job: ', h('a', { href: `#/jobs/${job.id}` }, `${job.number} · ${job.title}`)) : null,
      cl.completedAt ? ui.badge(`Completed ${ui.fmtDate(cl.completedAt)}`, 'success') : null,
      prog, list),
    actions: [
      ui.button('Delete', { variant: 'ghost danger', icon: 'trash', onClick: async () => { if (await ui.confirmDialog(`Delete "${cl.title}"?`, { okLabel: 'Delete' })) { store.remove('checklists', id); sheet.close(); } } }),
      h('span', { class: 'grow' }),
      cl.completedAt ? ui.button('Reopen', { onClick: () => save(false) }) : ui.button('Mark complete', { icon: 'check', onClick: () => save(true) }),
      ui.button('Save', { variant: 'primary', onClick: () => save() }),
    ],
  });
}

export function checklistProgress(cl) {
  const items = cl.items || [];
  const c = (s) => items.filter((i) => i.status === s).length;
  const total = items.length;
  return { total, pass: c('pass'), fail: c('fail'), na: c('na'), open: c('open'), done: total - c('open') };
}

/** Card grid of checklists, used by both modules. */
export function checklistCards(ctx, rows, emptyNode) {
  const { ui, store } = ctx;
  const { h } = ui;
  if (!rows.length) return emptyNode;
  return h('div', { class: 'grid' }, rows.map((cl) => {
    const p = checklistProgress(cl);
    const job = cl.jobId && store.get('jobs', cl.jobId);
    return h('div', { class: 'card click', tabindex: 0, onClick: () => openChecklist(ctx, cl.id), onKeydown: (e) => { if (e.key === 'Enter') openChecklist(ctx, cl.id); } },
      h('div', { class: 'row' }, cl.completedAt ? ui.badge('Complete', 'success') : ui.badge('In progress', 'info'), h('span', { class: 'grow' }),
        p.fail ? ui.badge(`${p.fail} failed`, 'danger') : null),
      h('h3', { style: { marginTop: '8px' } }, cl.title),
      job ? h('div', { class: 'meta muted' }, `${job.number} · ${job.title}`) : null,
      h('div', { class: 'meta muted', style: { margin: '6px 0' } }, `${p.done}/${p.total} checked`),
      h('div', { class: 'progress' }, h('i', { style: { width: `${p.total ? (p.done / p.total) * 100 : 0}%` } })));
  }));
}

/** Pick a template (and optionally a job), create the checklist, open it. */
export function newChecklistFromTemplate(ctx, kind, templates, defaults = {}) {
  const { store, ui } = ctx;
  const jobs = store.list('jobs');
  ui.formSheet({
    title: kind === 'code' ? 'New code checklist' : 'New security audit',
    submitLabel: 'Create',
    fields: [
      { label: 'Template', name: 'template', type: 'select', options: templates.map((t, i) => ({ value: i, label: t.title })), span: true },
      kind === 'code' ? { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: defaults.jobId || '', options: ui.recordOptions(jobs, (j) => `${j.number} · ${j.title}`), span: true } : null,
    ].filter(Boolean),
    onSubmit: (v) => {
      const t = templates[Number(v.template)];
      const rec = store.add('checklists', {
        kind, title: t.title, jobId: v.jobId || null, completedAt: null,
        items: t.items.map(([text, ref]) => ({ text, ref, status: 'open', note: '' })),
      });
      setTimeout(() => openChecklist(ctx, rec.id), 50);
    },
  });
}

export default {
  id: 'compliance',
  title: 'Compliance',
  icon: 'shield-check',
  group: 'field',
  perm: 'compliance',
  render(root, ctx) {
    loadCss('css/planning.css');
    const { store, ui, query, auth } = ctx;
    const { h } = ui;
    const settings = store.settings();
    const province = settings.company?.province || '';
    const cec = codeBookOf(settings) === 'CEC-2024';
    const adoption = cec ? adoptionFor(province) : null;
    const TAB_IDS = ['permits', 'inspections', 'certs', 'checklists'];
    let tab = TAB_IDS.includes(query.tab) ? query.tab : 'permits';
    let q = '';
    // Opens on the job in the link, else the "Working on" job (lib/job-focus.js); "Show all" lifts it.
    let jobFilter = query.jobId || jobFocus(store, auth);
    const noteHost = h('div');
    const statsHost = h('div');
    const tabsHost = h('div');
    const body = h('div', { class: 'comp-body' });
    const barHost = h('div');
    const job = query.jobId && store.get('jobs', query.jobId);
    const jobName = (id) => { const j = id && store.get('jobs', id); return j ? `${j.number} · ${j.title}` : ''; };
    const jobOpts = () => ui.recordOptions(rankJobs(store.list('jobs')), (j) => `${j.number} · ${j.title}`);
    const inJob = (r) => !jobFilter || r.jobId === jobFilter;
    const match = (...parts) => !q || parts.join(' ').toLowerCase().includes(q.trim().toLowerCase());
    const canWrite = !ctx.readOnly;

    const drawStats = () => {
      ui.clear(statsHost);
      const permitsOpen = store.count('permits', (p) => p.status !== 'closed' && inJob(p));
      const t = ui.today(), wk = ui.today(7);
      const inspWeek = store.count('inspections', (i) => i.result === 'scheduled' && i.date >= t && i.date <= wk && inJob(i));
      const expiring = allCerts().filter((c) => c.status !== 'valid').length;
      const failed = store.list('checklists', (c) => c.kind === 'code' && inJob(c)).reduce((s, c) => s + checklistProgress(c).fail, 0)
        + store.count('inspections', (i) => i.result === 'failed' && inJob(i));
      const tile = (id, value, label, tone) => h('button', { type: 'button', class: ['pl-tile', tone ? `tone-${tone}` : null], 'aria-label': `${value} ${label}`, onClick: () => { tab = id; draw(); } },
        h('b', null, String(value)), h('span', null, label));
      statsHost.append(h('div', { class: 'pl-tiles comp-tiles' },
        tile('permits', permitsOpen, 'permits open'),
        tile('inspections', inspWeek, 'inspections next 7 days', inspWeek ? 'accent' : null),
        tile('certs', expiring, 'certs expiring or expired', expiring ? 'danger' : 'success'),
        tile('checklists', failed, 'failed items', failed ? 'danger' : 'success')));
    };

    function allCerts() {
      const emps = store.list('employees');
      const name = (id) => emps.find((e) => e.id === id)?.name || '—';
      const rows = store.list('certifications').map((c) => ({ ...c, holder: c.employeeId ? name(c.employeeId) : 'Company', source: 'cert' }));
      for (const e of emps) {
        if (e.active === false || !e.licenceNo) continue;
        rows.push({ id: 'lic-' + e.id, employeeId: e.id, holder: e.name, name: 'Electrical licence / certificate', issuer: cec ? `${provinceName(province)} licensing` : 'State licensing board', number: e.licenceNo, expiry: e.licenceExpiry, source: 'employee' });
      }
      for (const r of rows) { r.status = certStatus(r.expiry, ui.daysUntil); r.days = r.expiry ? ui.daysUntil(r.expiry) : Infinity; }
      return rows.sort((a, b) => a.days - b.days);
    }

    function editPermit(p) {
      ui.formSheet({
        title: p ? `Permit ${p.number}` : 'New permit',
        fields: [
          { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: p?.jobId ?? (jobFilter || jobFocus(store, auth)), options: jobOpts(), span: true },
          { label: cec && province === 'ON' ? 'Notification / permit number' : 'Permit number', name: 'number', value: p?.number, required: true },
          { label: 'Authority', name: 'authority', value: p?.authority ?? (cec ? permitAuthority(province) : '') },
          { label: 'Type', name: 'type', value: p?.type ?? (cec && province === 'ON' ? 'Notification of work' : 'Electrical permit') },
          { label: 'Status', name: 'status', type: 'select', value: p?.status ?? 'applied', options: ['applied', 'issued', 'closed'] },
          { label: 'Applied', name: 'appliedDate', type: 'date', value: p?.appliedDate ?? ui.today() },
          { label: 'Issued', name: 'issuedDate', type: 'date', value: p?.issuedDate },
          { label: 'Expires', name: 'expiryDate', type: 'date', value: p?.expiryDate },
        ],
        danger: p ? { label: 'Delete', onClick: () => store.remove('permits', p.id) } : null,
        onSubmit: (v) => { v.jobId = v.jobId || null; if (p) store.update('permits', p.id, v); else store.add('permits', v); ui.toast('Permit saved', 'success'); },
      });
    }

    function editInspection(i) {
      const permits = store.list('permits');
      const sheet = ui.formSheet({
        title: i ? 'Inspection' : 'Schedule inspection',
        fields: [
          { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: i?.jobId ?? (jobFilter || jobFocus(store, auth)), options: jobOpts(), span: true },
          { label: 'Permit', name: 'permitId', type: 'select', value: i?.permitId ?? '', options: ui.recordOptions(permits, (p) => `${p.number} · ${p.type}`) },
          { label: 'Type', name: 'type', type: 'select', value: i?.type ?? 'rough-in', options: ['rough-in', 'service', 'final', 'other'] },
          { label: 'Date', name: 'date', type: 'date', value: i?.date ?? ui.today(1), required: true },
          { label: 'Result', name: 'result', type: 'select', value: i?.result ?? 'scheduled', options: ['scheduled', 'passed', 'partial', 'failed'] },
          { label: 'Inspector', name: 'inspector', value: i?.inspector },
          { label: 'Notes / corrections', name: 'notes', type: 'textarea', value: i?.notes, span: true },
        ],
        danger: i ? { label: 'Delete', onClick: () => store.remove('inspections', i.id) } : null,
        onSubmit: (v) => {
          v.jobId = v.jobId || null; v.permitId = v.permitId || null;
          const save = () => { if (i) store.update('inspections', i.id, v); else store.add('inspections', v); ui.toast('Inspection saved', 'success'); };
          // A passed inspection needs the job's photo checklists for that type (docs/field/photo-proof.md);
          // the server checks the same rule.
          const gated = ['passed', 'partial'].includes(v.result) && (!i || i.result !== v.result || i.type !== v.type || i.jobId !== v.jobId)
            && v.jobId && store.count('photoRequirements', (r) => r.jobId === v.jobId) > 0;
          if (!gated) { save(); return; }
          inspectionShortfalls(store, v).then((short) => {
            if (short.length) {
              ui.toast(`Photos still needed first: ${short.map((x) => `${x.title} (${x.have} of ${x.need})`).join('; ')}. Take them on the job's Photos tab, or a foreman can waive the checklist.`, 'error', 7000);
              return;
            }
            save(); sheet.close();
          });
          return false;
        },
      });
    }

    function editCert(c) {
      if (c?.source === 'employee') { ui.toast('Edit licences on the employee record', 'info'); return ctx.nav(`employees/${c.employeeId}`); }
      ui.formSheet({
        title: c ? c.name : 'Add certificate',
        fields: [
          { label: 'Name', name: 'name', value: c?.name, required: true, span: true, placeholder: cec ? 'e.g. WSIB clearance, liability insurance, Working at Heights' : 'e.g. General liability insurance, OSHA 30' },
          { label: 'Held by', name: 'employeeId', type: 'select', value: c?.employeeId ?? '', options: ui.recordOptions(store.list('employees', (e) => e.active !== false), 'name', 'Company-wide') },
          { label: 'Issuer', name: 'issuer', value: c?.issuer },
          { label: 'Number', name: 'number', value: c?.number },
          { label: 'Expires', name: 'expiry', type: 'date', value: c?.expiry },
        ],
        danger: c ? { label: 'Delete', onClick: () => store.remove('certifications', c.id) } : null,
        onSubmit: (v) => { v.employeeId = v.employeeId || null; if (c) store.update('certifications', c.id, v); else store.add('certifications', v); ui.toast('Saved', 'success'); },
      });
    }

    /** Who inspects here, and which code edition applies: one row, the details in a sheet. */
    function authorityCard() {
      if (!cec) return ui.listGroup({ className: 'comp-authority', header: 'Code book' }, ui.listRow({ icon: 'shield-check', tone: 'gray', title: 'NEC 2023', subtitle: 'Checklists use NEC article numbers.' }));
      if (!adoption) return ui.listGroup({ className: 'comp-authority', header: 'Code book' }, ui.listRow({ icon: 'map-pin', tone: 'orange', title: 'Set your province', subtitle: 'For the right inspection authority and amendments', href: '#/settings' }));
      const details = () => ui.openSheet({ title: `${provinceName(province)} code and inspections`, body: h('div', null,
        ui.listGroup({ footer: adoption.verify ? 'Edition not confirmed: check with the inspection authority.' : null },
          ui.listRow({ icon: 'shield-check', tone: 'blue', title: adoption.inForce, multiline: true }),
          adoption.permitNote ? ui.listRow({ icon: 'info', tone: 'gray', title: 'Permits', subtitle: adoption.permitNote, multiline: true }) : null,
          ui.listRow({ icon: 'link', tone: 'gray', title: adoption.authority.name, subtitle: 'Inspections and permits (opens their site)', href: adoption.authority.url, target: '_blank', rel: 'noopener' }))) });
      return ui.listGroup({ className: 'comp-authority', header: 'Code book and authority' },
        ui.listRow({ icon: 'shield-check', tone: 'blue', title: `${provinceName(province)} · ${adoption.authority.name}`, subtitle: adoption.inForce, onClick: details,
          badge: adoption.verify ? ui.badge('check edition', 'warning') : null }));
    }

    const TABS = [
      { id: 'permits', label: 'Permits' }, { id: 'inspections', label: 'Inspections' },
      { id: 'certs', label: 'Licences' }, { id: 'checklists', label: 'Checklists' },
    ];
    const ADD = {
      permits: ['New permit', () => editPermit(null)],
      inspections: ['Schedule inspection', () => editInspection(null)],
      certs: ['Add certificate', () => editCert(null)],
      checklists: ['New checklist', () => newChecklistFromTemplate(ctx, 'code', templatesFor(store.settings()), { jobId: jobFilter || jobFocus(store, auth) })],
    };
    const PLACEHOLDER = { permits: 'Permit number, job, authority', inspections: 'Job, permit, inspector', certs: 'Name, person, issuer, number', checklists: 'Checklist or job' };
    const search = ui.searchField({ placeholder: PLACEHOLDER[tab], label: 'Search compliance', onInput: (v) => { q = v; drawBody(); } });
    const empty = (o) => ui.empty({ compact: true, ...o, action: q ? null : o.action });

    const drawBody = () => {
      ui.clear(body);
      search.input.placeholder = PLACEHOLDER[tab];
      if (tab === 'permits') {
        const rows = store.list('permits', inJob).filter((p) => match(p.number, p.type, p.authority, jobName(p.jobId), p.status))
          .sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || String(a.expiryDate || '9').localeCompare(String(b.expiryDate || '9')));
        const row = (p) => {
          const d = p.expiryDate ? ui.daysUntil(p.expiryDate) : null;
          return ui.listRow({ icon: 'file-text', tone: p.status === 'closed' ? 'gray' : 'blue', title: p.number, dataset: { permit: p.id },
            subtitle: [p.type, jobName(p.jobId) || 'No job', p.authority].filter(Boolean).join(' · '),
            value: p.expiryDate ? `exp. ${ui.fmtDate(p.expiryDate, { month: 'short', day: 'numeric' })}` : null,
            badge: d != null && d < 30 && p.status !== 'closed' ? ui.badge(d < 0 ? 'expired' : `${d}d left`, 'danger') : ui.statusBadge(p.status),
            onClick: () => editPermit(p) });
        };
        const open = rows.filter((p) => p.status !== 'closed'), closed = rows.filter((p) => p.status === 'closed');
        if (!rows.length) body.append(empty({ icon: 'file-text', title: q ? 'No permits match' : 'No permits', text: 'Track every permit from application to close.', action: canWrite ? ui.button('New permit', { variant: 'primary', icon: 'plus', onClick: () => editPermit(null) }) : null }));
        if (open.length) body.append(ui.listGroup({ header: `Open · ${open.length}` }, open.map(row)));
        if (closed.length) body.append(ui.listGroup({ header: `Closed · ${closed.length}` }, closed.map(row)));
      } else if (tab === 'inspections') {
        const t = ui.today();
        const permits = Object.fromEntries(store.list('permits').map((p) => [p.id, p]));
        const rows = store.list('inspections', inJob).filter((i) => match(i.type, i.inspector, i.result, jobName(i.jobId), permits[i.permitId]?.number));
        const upcoming = rows.filter((i) => i.result === 'scheduled' && i.date >= t).sort((a, b) => a.date.localeCompare(b.date));
        const past = rows.filter((i) => !upcoming.includes(i)).sort((a, b) => b.date.localeCompare(a.date));
        const row = (i) => ui.listRow({
          icon: 'calendar', tone: RESULT_TONE[i.result] === 'danger' ? 'red' : RESULT_TONE[i.result] === 'success' ? 'green' : RESULT_TONE[i.result] === 'warning' ? 'orange' : 'blue',
          title: `${String(i.type || '').replace('-', ' ')} · ${ui.fmtDate(i.date, { weekday: 'short', month: 'short', day: 'numeric' })}`, dataset: { inspection: i.id }, multiline: true,
          subtitle: [jobName(i.jobId) || 'No job', permits[i.permitId]?.number ? `permit ${permits[i.permitId].number}` : null, i.inspector].filter(Boolean).join(' · '),
          badge: i.result === 'scheduled' && i.date < t ? ui.badge('result missing', 'danger') : ui.badge(i.result, RESULT_TONE[i.result] || 'neutral'),
          onClick: () => editInspection(i) });
        if (!rows.length) body.append(empty({ icon: 'calendar', title: q ? 'No inspections match' : 'No inspections', text: 'Book rough-in, service and final inspections and record the result.', action: canWrite ? ui.button('Schedule inspection', { variant: 'primary', icon: 'plus', onClick: () => editInspection(null) }) : null }));
        if (upcoming.length) body.append(ui.listGroup({ header: `Upcoming · ${upcoming.length}` }, upcoming.map(row)));
        if (past.length) body.append(ui.listGroup({ header: `Past · ${past.length}` }, past.map(row)));
      } else if (tab === 'certs') {
        const rows = allCerts().filter((c) => match(c.name, c.holder, c.issuer, c.number));
        const row = (c) => ui.listRow({
          icon: c.source === 'employee' ? 'id-card' : 'shield-check', tone: c.status === 'expired' ? 'red' : c.status === 'expiring' ? 'orange' : 'green',
          title: c.name, dataset: { cert: c.id }, multiline: true,
          subtitle: [c.holder, c.issuer, c.number].filter(Boolean).join(' · '),
          value: c.expiry ? ui.fmtDate(c.expiry, { month: 'short', day: 'numeric', year: 'numeric' }) : 'No expiry',
          badge: c.expiry && c.status !== 'valid' ? ui.badge(c.days < 0 ? `${-c.days}d ago` : `${c.days}d left`, c.status === 'expired' ? 'danger' : 'warning') : null,
          onClick: () => editCert(c) });
        if (!rows.length) body.append(empty({ icon: 'id-card', title: q ? 'Nothing matches' : 'No licences or certificates', text: 'Licences come from each employee; add insurance, WSIB and training certificates here.', action: canWrite ? ui.button('Add certificate', { variant: 'primary', icon: 'plus', onClick: () => editCert(null) }) : null }));
        for (const [st, label] of [['expired', 'Expired'], ['expiring', 'Expiring in 30 days'], ['valid', 'Valid']]) {
          const list = rows.filter((c) => c.status === st);
          if (list.length) body.append(ui.listGroup({ header: `${label} · ${list.length}`, footer: st === 'valid' ? 'Licences are edited on the employee.' : null }, list.map(row)));
        }
      } else {
        const rows = store.list('checklists', (c) => c.kind === 'code' && inJob(c)).filter((c) => match(c.title, jobName(c.jobId)));
        const row = (cl) => {
          const p = checklistProgress(cl);
          return ui.listRow({ icon: 'check', tone: cl.completedAt ? 'green' : p.fail ? 'red' : 'blue', title: cl.title, dataset: { checklist: cl.id }, multiline: true,
            subtitle: h('span', { class: 'pl-sub' }, h('span', { class: 'pl-sub-line' }, [jobName(cl.jobId), `${p.done}/${p.total} checked`].filter(Boolean).join(' · ')),
              h('span', { class: 'pl-progress', role: 'progressbar', 'aria-valuenow': p.total ? Math.round((p.done / p.total) * 100) : 0, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Checked' }, h('i', { style: { width: `${p.total ? (p.done / p.total) * 100 : 0}%` } }))),
            badge: p.fail ? ui.badge(`${p.fail} failed`, 'danger') : cl.completedAt ? ui.badge('Complete', 'success') : null,
            onClick: () => openChecklist(ctx, cl.id) });
        };
        const open = rows.filter((c) => !c.completedAt), done = rows.filter((c) => c.completedAt);
        if (!rows.length) body.append(empty({ icon: 'check', title: q ? 'No checklists match' : 'No code checklists', text: cec ? 'Start one from a template: dwelling rough-in, service, final, EV charger, commercial fit-out.' : 'Start one from a template: rough-in, service upgrade, fit-out, EV charger.',
          action: canWrite ? ui.button('New checklist', { variant: 'primary', icon: 'plus', onClick: ADD.checklists[1] }) : null }));
        if (open.length) body.append(ui.listGroup({ header: `In progress · ${open.length}` }, open.map(row)));
        if (done.length) body.append(ui.listGroup({ header: `Complete · ${done.length}` }, done.map(row)));
      }
      if (tab === 'permits' || tab === 'checklists') body.append(authorityCard());
    };

    const draw = () => {
      ui.clear(noteHost).append(focusNote(ctx, jobFilter, () => { jobFilter = ''; draw(); }) || '');
      drawStats();
      ui.clear(tabsHost).append(ui.segmented(TABS, tab, (t) => { tab = t; draw(); }, { label: 'Compliance list', className: 'pl-seg' }));
      ui.clear(barHost).append(canWrite ? ui.actionBar({ label: ADD[tab][0], icon: 'plus', onClick: ADD[tab][1], dataset: { primary: `add-${tab}` } }) : '');
      drawBody();
    };

    root.append(ui.page({
      title: 'Compliance', className: 'is-reading comp-page', search,
      subtitle: job ? h('span', null, 'Filtered to ', h('a', { href: `#/jobs/${job.id}` }, `${job.number} · ${job.title}`), ' · ', h('a', { href: '#/compliance' }, 'show all')) : `Permits, inspections, licences and ${cec ? 'CEC 2024' : 'NEC 2023'} checklists`,
      back: job ? { href: `#/jobs/${job.id}`, label: job.number || 'Job' } : null,
    }, noteHost, statsHost, tabsHost, body, barHost));
    draw();
    const offs = ['permits', 'inspections', 'certifications', 'checklists', 'employees'].map((c) => store.on(c, draw));
    offs.push(onJobFocus((id) => { jobFilter = id; draw(); }));
    return () => offs.forEach((f) => f());
  },
};
