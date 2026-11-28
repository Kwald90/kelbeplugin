// Incidents and near misses: a quick report from the phone, then (managers) the
// investigation with 5 whys, corrective actions, the "reportable?" prompt by province
// and status. Medical details are visible to managers only (the server strips them too).
// Flow (docs/ux/flow-guide.md): the list has the job row and "Report a near miss" in the action bar;
// the report form asks what happened first and keeps people and witnesses behind disclosures; a
// report is a pushed screen with its status as a status card and "Add corrective action" at the bottom.
import { CATEGORIES, INJURY_TYPES, BODY_PARTS, INCIDENT_STATUSES } from '../../lib/safety.js';
import { reportableFor } from '../../lib/safety-reporting.js';
import { photoStrip } from '../../lib/safety-capture.js';
import { provinceName } from '../../lib/tax.js';
import { me, jobOptions, jobLabel, nameOf, chips, seg, notifySafety, emptyNoEmployee, focusOf, listJob, listNote, ICON_STOP } from './common.js';
import { newAction, actionList } from './actions.js';
import { group, more, choice, dayLabel, groupBy } from '../fielddocs/kit.js';

const TREATMENTS = [['none', 'No treatment'], ['first-aid', 'First aid on site'], ['medical-aid', 'Doctor / clinic (health care)'], ['lost-time', 'Time off work'], ['hospital', 'Admitted to hospital'], ['fatality', 'Fatality']];
const STATUS_TONE = { reported: 'warning', investigating: 'info', actions: 'accent', closed: 'success' };
const STATUS_CARD = { reported: 'warning', investigating: 'info', actions: 'accent', closed: 'success' };
const PRIVACY = 'Medical details are visible to managers only.';

const localInput = (iso) => { const d = iso ? new Date(iso) : new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

export function incidentsList(el, ctx) {
  const { store, ui } = ctx;
  const job = listJob(ctx);
  const rows = store.list('incidents', (r) => !job || r.jobId === job).sort((a, b) => String(b.occurredAt || b.createdAt).localeCompare(String(a.occurredAt || a.createdAt)));
  el.append(listNote(ctx));
  if (!rows.length) el.append(ui.empty({ icon: 'alert', title: 'No reports yet', text: 'Report near misses as well as injuries: every one fixed is an injury that doesn\'t happen.' }));
  for (const [day, list] of groupBy(rows, (r) => String(r.occurredAt || r.createdAt || '').slice(0, 10))) {
    el.append(ui.listGroup({ header: dayLabel(ui, day), className: 'fd-list' }, list.map((r) => ui.listRow({
      icon: r.kind === 'near-miss' ? 'alert' : ICON_STOP, tone: r.kind === 'near-miss' ? 'orange' : 'red',
      title: r.title || (r.description || '').slice(0, 80) || 'Report',
      subtitle: [r.kind === 'near-miss' ? 'Near miss' : 'Incident', ui.fmtTime(r.occurredAt), jobLabel(store.get('jobs', r.jobId)), r.location, `by ${nameOf(store, r.reportedBy)}`].filter(Boolean).join(' · '),
      badge: ui.badge(r.status || 'reported', STATUS_TONE[r.status] || 'warning'),
      href: `#/safety/incidents/${r.id}`, dataset: { incident: r.id },
    }))));
  }
  if (!ctx.readOnly) {
    el.append(ui.actionBar({ label: 'Report a near miss', icon: 'alert', href: '#/safety/incidents/new?kind=near-miss', dataset: { primary: 'near-miss' } },
      { label: 'Incident', icon: ICON_STOP, title: 'Report an incident', href: '#/safety/incidents/new?kind=incident' }));
  }
}

/** #/safety/incidents/new?kind=near-miss|incident */
export function incidentForm(root, ctx) {
  const { store, ui, nav, query } = ctx;
  const { h } = ui;
  const person = me(ctx);
  const back = { href: '#/safety?tab=incidents', label: 'Safety' };
  if (!person.id) { root.append(ui.page({ title: 'Report', back, className: 'is-reading fd-pushed' }, emptyNoEmployee(ui))); return; }
  let kind = query.kind === 'incident' ? 'incident' : 'near-miss';
  const photos = [];
  const people = new Set();
  const parts = new Set();
  const witnesses = [];
  const flags = { electricalContact: false, fire: false, structuralFailure: false, dangerousOccurrence: false, hospital: false, critical: false };

  const form = h('form', { class: 'stack', onSubmit: (e) => e.preventDefault() }, ui.formGrid([
    { label: 'What happened', name: 'description', type: 'textarea', rows: 4, required: true, span: true, placeholder: 'Plain words: what you saw, what could have happened' },
    { label: 'Where on site', name: 'location', placeholder: 'e.g. Stairwell B, 3rd floor' },
    { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: query.jobId || focusOf(ctx), options: jobOptions(ctx) },
    { label: 'When', name: 'occurredAt', type: 'datetime-local', value: localInput(), required: true },
    { label: 'Type', name: 'category', type: 'select', value: 'other', options: CATEGORIES.map(([value, label]) => ({ value, label })) },
    { label: 'What was done right away', name: 'immediateActions', type: 'textarea', rows: 2, span: true, placeholder: 'Area barricaded, power locked out, first aid given...' },
  ]));

  const injuredHost = h('div', { class: 'stack', hidden: true });
  const medForm = h('div', { class: 'stack' },
    ui.formGrid([
      { label: 'Injury type', name: 'injuryType', type: 'select', options: ['', ...INJURY_TYPES] },
      { label: 'Treatment', name: 'treatment', type: 'select', value: 'first-aid', options: TREATMENTS.map(([value, label]) => ({ value, label })) },
    ]),
    h('div', { class: 'field' }, h('span', null, 'Body part'), chips(ui, BODY_PARTS.map((b) => [b, b]), parts, null, 'Body part')),
    h('p', { class: 'fd-hint' }, ui.icon('lock', 14), ' ', PRIVACY));
  injuredHost.append(medForm);
  const injured = seg(ui, [['no', 'No'], ['yes', 'Yes']], 'no', (v) => { injuredHost.hidden = v !== 'yes'; }, { label: 'Was anyone hurt?' });

  const peopleHost = chips(ui, store.list('employees', (e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name)).map((e) => [e.id, e.name]), people, null, 'People involved');
  const witnessHost = h('div', { class: 'stack' });
  const drawWitnesses = () => {
    ui.clear(witnessHost);
    witnesses.forEach((w, i) => witnessHost.append(h('div', { class: 'sf-witness' },
      h('input', { class: 'input', placeholder: 'Name', 'aria-label': `Witness ${i + 1} name`, value: w.name, onInput: (e) => { w.name = e.target.value; } }),
      h('input', { class: 'input', type: 'tel', placeholder: 'Phone', 'aria-label': `Witness ${i + 1} phone`, value: w.phone, onInput: (e) => { w.phone = e.target.value; } }),
      h('textarea', { class: 'input', rows: 2, placeholder: 'What they saw', 'aria-label': `Witness ${i + 1} statement`, onInput: (e) => { w.statement = e.target.value; } }, w.statement))));
    witnessHost.append(h('div', { class: 'fd-actions' }, ui.button('Add witness', { icon: 'plus', onClick: () => { witnesses.push({ name: '', phone: '', statement: '' }); drawWitnesses(); } })));
  };
  drawWitnesses();

  const flagBoxes = h('div', { class: 'sf-flags' }, [
    ['electricalContact', 'Electrical contact or shock'], ['fire', 'Fire or explosion'], ['structuralFailure', 'Collapse or structural failure'],
    ['dangerousOccurrence', 'Fall from height, crane/hoist or other dangerous occurrence'], ['hospital', 'Someone went to hospital'], ['critical', 'Serious or life-threatening injury'],
  ].map(([k, label]) => h('label', { class: 'field check' }, h('input', { type: 'checkbox', onChange: (e) => { flags[k] = e.target.checked; } }), h('span', null, label))));

  const title = h('span', null, kind === 'incident' ? 'Report an incident' : 'Report a near miss');
  const injuredWrap = group(ui, { className: 'sf-injured' }, h('div', { class: 'sf-q' }, h('strong', { class: 'grow' }, 'Was anyone hurt?'), injured), injuredHost);
  const flagsWrap = group(ui, { header: 'Did any of these happen?', footer: 'These decide whether the regulator and the board must be told.' }, flagBoxes);
  const showKind = () => { injuredWrap.hidden = kind !== 'incident'; flagsWrap.hidden = kind !== 'incident'; };
  const kindSeg = seg(ui, [['near-miss', 'Near miss'], ['incident', 'Incident']], kind, (v) => { kind = v; showKind(); title.textContent = v === 'incident' ? 'Report an incident' : 'Report a near miss'; }, { label: 'Kind', cls: 'sf-kind' });
  showKind();

  function submit() {
    if (!form.reportValidity()) return;
    const v = ui.readForm(form);
    const med = ui.readForm(medForm);
    const hurt = kind === 'incident' && !injuredHost.hidden;
    const rec = store.add('incidents', {
      kind, category: v.category, title: v.description.trim().split('\n')[0].slice(0, 120), description: v.description.trim(),
      occurredAt: new Date(v.occurredAt).toISOString(), jobId: v.jobId || null, location: v.location,
      province: store.settings().company?.province || null,
      reportedBy: person.id, reportedAt: new Date().toISOString(),
      people: [...people].map((id) => ({ employeeId: id, name: nameOf(store, id, ''), role: 'involved' })),
      witnesses: witnesses.filter((w) => w.name.trim()),
      immediateActions: v.immediateActions, photos, status: 'reported',
      flags: kind === 'incident' ? flags : {},
      ...(hurt ? { medical: { injured: true, injuryType: med.injuryType, bodyParts: [...parts], treatment: med.treatment } } : {}),
    });
    notifySafety(ctx, kind === 'incident' ? 'incident' : 'near-miss', `${person.name} reported: ${rec.title}`, rec.id);
    ui.toast('Report filed. Thank you for speaking up.', 'success', 3500);
    nav(`safety/incidents/${rec.id}`);
  }

  root.append(ui.page({ title: h('span', null, title), subtitle: `${person.name} · offline is fine, it syncs when you're back`, back, className: 'is-reading fd-pushed sf-report-form' },
    h('div', { class: 'sf-kind-row' }, kindSeg),
    group(ui, {}, form),
    injuredWrap,
    group(ui, { header: 'Photos' }, photoStrip({ photos, max: 8, toast: ui.toast })),
    more(ui, 'People involved', peopleHost),
    more(ui, 'Witnesses', witnessHost),
    flagsWrap,
    ui.actionBar({ label: 'File report', icon: 'send', onClick: submit, dataset: { primary: 'file-report' } })));
}

/** #/safety/incidents/<id> */
export function incidentView(root, ctx, id) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const manager = auth.isManager();
  const host = h('div');
  root.append(host);
  const back = { href: '#/safety?tab=incidents', label: 'Safety' };
  const draw = () => {
    ui.clear(host);
    const r = store.get('incidents', id);
    if (!r) { host.append(ui.page({ title: 'Report', back, className: 'is-reading fd-pushed' }, ui.empty({ icon: 'alert', title: 'Not found', action: ui.button('Safety', { href: '#/safety?tab=incidents' }) }))); return; }
    const job = r.jobId && store.get('jobs', r.jobId);
    const actions = store.list('correctiveActions', (a) => a.sourceType === 'incident' && a.sourceId === r.id);
    const st = r.status || 'reported';
    host.append(ui.page({
      title: r.title || 'Report',
      subtitle: [ui.fmtDateTime(r.occurredAt), jobLabel(job), r.location].filter(Boolean).join(' · '),
      back, className: 'is-reading fd-pushed sf-incident',
      trailing: [ui.navButton({ icon: 'printer', label: 'Print', onClick: () => print() })],
    },
    ui.statusCard({ tone: STATUS_CARD[st] || 'warning', icon: r.kind === 'near-miss' ? 'alert' : ICON_STOP, eyebrow: `${r.kind === 'near-miss' ? 'Near miss' : 'Incident'} · ${st}`,
      title: st === 'closed' ? 'Closed' : st === 'actions' ? 'Corrective actions under way' : st === 'investigating' ? 'Being investigated' : 'Reported',
      meta: `Reported by ${nameOf(store, r.reportedBy)} · ${ui.fmtDateTime(r.reportedAt)}${actions.length ? ` · ${actions.length} action${actions.length === 1 ? '' : 's'}` : ''}`, dataset: { incidentStatus: st } }),
    manager ? group(ui, { header: 'Status', className: 'prominent' }, statusPick(ctx, r)) : null,
    group(ui, { header: 'What happened', className: 'prominent' }, h('p', { class: 'sf-pre sf-flat' }, r.description || ''),
      r.immediateActions ? h('p', { class: 'sf-flat' }, h('strong', null, 'Done right away: '), r.immediateActions) : null,
      (r.people || []).length ? h('p', { class: 'sf-flat' }, h('strong', null, 'People involved: '), r.people.map((p) => p.name || nameOf(store, p.employeeId)).join(', ')) : null),
    (r.witnesses || []).length ? ui.listGroup({ header: 'Witnesses', className: 'prominent fd-list' }, r.witnesses.map((w) => ui.listRow({
      icon: 'user', tone: 'gray', title: w.name, subtitle: w.statement || null, multiline: true, href: w.phone ? 'tel:' + w.phone : null, value: w.phone || null, chevron: false }))) : null,
    (r.photos || []).length ? group(ui, { header: 'Photos', className: 'prominent' }, photoStrip({ photos: r.photos, readOnly: true })) : null,
    group(ui, { header: 'Medical', className: 'prominent' }, medicalSection(ctx, r)),
    manager ? group(ui, { header: 'Reportable?', className: 'prominent' }, reportablePanel(ctx, r)) : null,
    manager ? group(ui, { header: 'Investigation', className: 'prominent' }, investigation(ctx, r)) : null,
    ui.listGroup({ header: `Corrective actions · ${actions.length}`, className: 'prominent fd-list' }, actionList(ctx, actions, 'None yet.')),
    ctx.readOnly ? null : ui.actionBar({ label: 'Add corrective action', icon: 'plus', dataset: { primary: 'add-action' }, onClick: () => newAction(ctx, { sourceType: 'incident', sourceId: r.id, jobId: r.jobId || null }, () => {
      if (manager && (r.status || 'reported') !== 'closed') store.update('incidents', r.id, { status: 'actions' });
    }) })));
  };
  draw();
  const offs = ['incidents', 'correctiveActions'].map((c) => store.on(c, draw));
  return () => offs.forEach((f) => f());
}

/** Managers move the report through its statuses with big buttons. */
function statusPick(ctx, r) {
  const { store, ui } = ctx;
  const LABEL = { reported: 'Reported', investigating: 'Investigating', actions: 'Actions', closed: 'Closed' };
  return choice(ui, INCIDENT_STATUSES.map((s) => [s, LABEL[s] || s, s === 'closed' ? 'success' : 'accent']), r.status || 'reported', (status) => {
    if (!status) return;
    store.update('incidents', r.id, { status, closedAt: status === 'closed' ? new Date().toISOString() : null });
    ui.toast(`Status: ${status}`, 'success');
  }, { label: 'Status', className: 'sf-status' });
}

function medicalSection(ctx, r) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  if (!auth.isManager()) return h('p', { class: 'fd-hint' }, ui.icon('lock', 14), ' ', PRIVACY);
  const m = r.medical || {};
  const form = h('form', { class: 'stack', onSubmit: (e) => e.preventDefault() }, ui.formGrid([
    { label: 'Injured', name: 'injured', type: 'checkbox', value: Boolean(m.injured) },
    { label: 'Injury type', name: 'injuryType', type: 'select', value: m.injuryType || '', options: ['', ...INJURY_TYPES] },
    { label: 'Body parts (comma separated)', name: 'bodyParts', value: (m.bodyParts || []).join(', ') },
    { label: 'Treatment', name: 'treatment', type: 'select', value: m.treatment || 'none', options: TREATMENTS.map(([value, label]) => ({ value, label })) },
    { label: 'Days away', name: 'daysAway', type: 'number', min: 0, value: m.daysAway ?? '' },
    { label: 'Modified work', name: 'modifiedWork', type: 'checkbox', value: Boolean(m.modifiedWork) },
    { label: 'Hospital / clinic', name: 'hospital', value: m.hospital || '' },
    { label: 'WCB claim number', name: 'claimNumber', value: m.claimNumber || '' },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 2, value: m.notes || '', span: true },
  ]));
  return h('div', { class: 'stack sf-medical' }, h('p', { class: 'fd-hint' }, ui.icon('lock', 14), ' ', PRIVACY), form,
    h('div', { class: 'fd-actions' }, ui.button('Save medical details', { onClick: () => {
      const v = ui.readForm(form);
      store.update('incidents', r.id, { medical: { ...m, ...v, bodyParts: String(v.bodyParts || '').split(',').map((s) => s.trim()).filter(Boolean), daysAway: v.daysAway == null ? null : Math.max(0, Math.round(v.daysAway)) } }, { summary: 'medical details updated' });
      ui.toast('Saved', 'success');
    } })));
}

function reportablePanel(ctx, r) {
  const { store, ui } = ctx;
  const { h } = ui;
  const province = r.province || store.settings().company?.province;
  const rep = reportableFor(r, province);
  const reporting = r.reporting || {};
  const mark = (field, label) => (reporting[field]
    ? ui.badge(`${label} ${ui.fmtDateTime(reporting[field])}`, 'success')
    : ui.button(`Mark ${label.toLowerCase()}`, { icon: 'check', onClick: () => store.update('incidents', r.id, { reporting: { ...reporting, [field]: new Date().toISOString() } }) }));
  if (!rep.covered) return h('p', { class: 'sf-flat' }, `Reporting rules for ${province || 'your province'} aren't in Fishtape yet. Check with the provincial OHS regulator and workers' compensation board.`);
  const due = (iso, hours) => (hours === 0 ? 'Immediately' : `By ${ui.fmtDateTime(iso)}`);
  return h('div', { class: ['stack', 'sf-report', rep.any ? 'reportable' : null] },
    h('div', { class: 'fd-meta' }, rep.any ? ui.badge('Likely reportable', 'danger') : ui.badge('Not reportable on these facts', 'neutral'),
      h('span', { class: 'muted' }, provinceName(province)), h('span', { class: 'grow' }),
      rep.regulator?.phone ? h('a', { class: 'btn', href: 'tel:' + rep.regulator.phone.replace(/[^0-9+]/g, '') }, ui.icon('phone', 16), h('span', null, `Call ${rep.regulator.phone}`)) : null),
    rep.notify.length ? h('div', { class: 'list' }, rep.notify.map((n) => h('div', { class: 'list-row' }, h('div', { class: 'grow' },
      h('div', { class: 'title' }, `${rep.regulator.name}: ${n.timeline}`),
      h('div', { class: 'meta' }, n.what), h('div', { class: 'meta mono' }, n.ref, n.verify ? h('span', { class: 'text-danger' }, ' · VERIFY with the regulator') : null)),
    h('span', { class: 'muted nowrap' }, due(n.dueAt, n.hours))))) : null,
    rep.wcb ? h('div', { class: 'list-row' }, h('div', { class: 'grow' },
      h('div', { class: 'title' }, `${rep.wcb.name} ${rep.wcb.form}: ${rep.wcb.deadline}`), h('div', { class: 'meta' }, rep.wcb.what),
      h('div', { class: 'meta' }, h('a', { href: rep.wcb.url, target: '_blank', rel: 'noopener' }, 'Report online'), rep.wcb.verify ? h('span', { class: 'text-danger' }, ' · VERIFY with the board') : null)),
    h('span', { class: 'muted nowrap' }, `By ${ui.fmtDate(rep.wcb.dueAt)}`)) : null,
    h('div', { class: 'fd-actions' }, mark('regulatorNotifiedAt', 'Regulator notified'), mark('wcbReportedAt', 'WCB reported'), rep.regulator ? h('a', { href: rep.regulator.url, target: '_blank', rel: 'noopener', class: 'btn ghost' }, 'Regulator page') : null),
    h('p', { class: 'fd-hint' }, 'A prompt from the facts entered, not legal advice. When in doubt, call the regulator. Sources: docs/safety/README.md.'));
}

function investigation(ctx, r) {
  const { store, ui } = ctx;
  const { h } = ui;
  const person = me(ctx);
  const inv = structuredClone(r.investigation || { whys: ['', '', '', '', ''], rootCause: '', findings: '', factors: [] });
  while ((inv.whys || []).length < 5) inv.whys.push('');
  const whys = inv.whys.map((w, i) => h('label', { class: 'field' }, h('span', null, i === 0 ? 'Why did it happen?' : `Why? (${i + 1})`),
    h('input', { class: 'input', value: w, onInput: (e) => { inv.whys[i] = e.target.value; } })));
  const root = h('textarea', { class: 'input', rows: 2, 'aria-label': 'Root cause', onInput: (e) => { inv.rootCause = e.target.value; } }, inv.rootCause || '');
  const findings = h('textarea', { class: 'input', rows: 3, 'aria-label': 'Findings', onInput: (e) => { inv.findings = e.target.value; } }, inv.findings || '');
  const save = (complete) => {
    const next = { ...inv, by: inv.by || person.id, startedAt: inv.startedAt || new Date().toISOString(), ...(complete ? { completedAt: new Date().toISOString() } : {}) };
    const status = (r.status || 'reported') === 'reported' ? 'investigating' : r.status;
    store.update('incidents', r.id, { investigation: next, status }, { summary: complete ? 'investigation completed' : 'investigation saved' });
    ui.toast(complete ? 'Investigation completed' : 'Saved', 'success');
  };
  return h('div', { class: 'stack' },
    inv.completedAt ? ui.badge(`Completed ${ui.fmtDate(inv.completedAt)} by ${nameOf(store, inv.by)}`, 'success') : null,
    h('p', { class: 'fd-hint' }, '5 whys: ask "why" until you reach something the company can fix (a system, not a person).'),
    ...whys,
    h('label', { class: 'field' }, h('span', null, 'Root cause'), root),
    h('label', { class: 'field' }, h('span', null, 'Findings'), findings),
    h('div', { class: 'fd-actions' }, ui.button('Save', { onClick: () => save(false) }), ui.button('Complete investigation', { icon: 'check', onClick: () => save(true) })));
}
