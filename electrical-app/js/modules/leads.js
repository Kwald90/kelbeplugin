// Leads & funnels (S13): the list (follow-ups due, then one inset group per stage), the kanban board,
// the conversion funnel, and the lead sheet. Apple-style flow: docs/ux/flow-guide.md.
import { openClientSheet, moreFields, controlRow } from './clients.js';
import { processSequences } from './sequences.js';
import { pipelineStages, stageById, funnelOrder, reachedCounts, leadIsOpen } from '../lib/pipeline.js';

const OPEN = (l) => leadIsOpen(l.stage);
const SOURCES = ['Website', 'Referral', 'Repeat', 'Google', 'Yard sign', 'Cold call', 'Social', 'Other'];

/** The company's pipeline stages (editable in Settings → Sales pipeline). */
const stagesOf = (store) => pipelineStages(store.settings());

/** A badge coloured by stage kind — Won green, Lost red, open stages by their shared status tone. */
function stageBadge(ui, stage) {
  const tone = stage.kind === 'won' ? 'success' : stage.kind === 'lost' ? 'danger' : (ui.STATUS_TONE?.[stage.id] || 'info');
  return ui.badge(stage.label, tone);
}

/** The stage label (and a matching badge) for a lead's stage id, for screens outside this module. */
export function stageLabel(store, id) {
  return stageById(stagesOf(store), id)?.label || String(id || '—').replace(/-/g, ' ');
}
export function leadStageBadge(ui, store, id) {
  const stages = stagesOf(store);
  const st = stageById(stages, id) || { id, label: String(id || '—').replace(/-/g, ' '), kind: 'open' };
  return stageBadge(ui, st);
}

/** 'overdue' | 'today' | null for an open lead's next action. */
export function leadDue(l, today) {
  if (!OPEN(l) || !l.nextActionAt) return null;
  const d = String(l.nextActionAt).slice(0, 10);
  return d < today ? 'overdue' : d === today ? 'today' : null;
}

function clientName(store, l) {
  return (l.clientId && store.get('clients', l.clientId)?.name) || l.contactName || '—';
}

/** Create a job for a won lead (creating its client first if needed), then open it. */
function createJobFromLead(ctx, lead) {
  const { store, ui, nav } = ctx;
  let clientId = lead.clientId;
  if (!clientId || !store.get('clients', clientId)) {
    const c = store.add('clients', { name: lead.contactName || lead.title, type: 'residential', email: lead.email || '', phone: lead.phone || '', address: '', notes: `Created from lead "${lead.title}"`, tags: [] });
    clientId = c.id;
    store.update('leads', lead.id, { clientId });
  }
  const client = store.get('clients', clientId);
  const estimate = store.list('estimates', (e) => e.clientId === clientId && e.status === 'accepted' && !e.jobId)[0];
  const job = store.add('jobs', {
    number: store.nextNumber('job'), title: lead.title, clientId, address: client?.address || '', status: 'scheduled',
    startDate: ui.today(), endDate: '', crewIds: [], estimateId: estimate?.id || null, description: lead.notes || '', changeOrders: [],
  });
  ui.toast(`Job ${job.number} created`, 'success');
  nav('#/jobs/' + job.id);
}

/** Change a lead's stage; moving to won offers to create a job, and a stage can start a sequence. */
export async function setStage(ctx, lead, stage) {
  const { store, ui } = ctx;
  if (lead.stage === stage) return;
  const stages = stagesOf(store);
  const target = stageById(stages, stage);
  const fromLabel = stageById(stages, lead.stage)?.label || lead.stage;
  store.update('leads', lead.id, { stage }, { summary: `${lead.title}: ${fromLabel} → ${target?.label || stage}` });
  if (stage === 'won' || stage === 'lost') processSequences(store);
  else if (target?.sequenceId && store.get('sequences', target.sequenceId)) {
    // The stage triggers a follow-up: enrol the lead unless it is already active in that sequence.
    const already = store.list('enrolments', (e) => e.leadId === lead.id && e.sequenceId === target.sequenceId && e.status === 'active').length;
    if (!already) {
      store.add('enrolments', { sequenceId: target.sequenceId, leadId: lead.id, startedAt: new Date().toISOString(), stepIndex: 0, status: 'active' });
      const n = processSequences(store);
      ui.toast(`Moved to ${target.label} · started ${store.get('sequences', target.sequenceId).name}${n ? ` · ${n} queued` : ''}`, 'success');
    }
  }
  if (stage === 'won') {
    ui.toast('Lead won', 'success');
    if (await ui.confirmDialog(`Create a job for "${lead.title}" now?`, { title: 'Lead won', okLabel: 'Create job', danger: false })) {
      createJobFromLead(ctx, store.get('leads', lead.id));
    }
  }
}

export function openLeadSheet(ctx, lead = null, { prefill = {} } = {}) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const l = lead || { stage: 'new', nextActionAt: ui.today(), ...prefill };
  const clients = store.list('clients').sort((a, b) => a.name.localeCompare(b.name));
  const sources = [...new Set([...SOURCES, ...store.list('leads').map((x) => x.source).filter(Boolean)])];

  let extra = null;
  if (lead) {
    const sequences = store.list('sequences', (s) => s.active);
    const enrols = store.list('enrolments', (e) => e.leadId === lead.id);
    const seqSelect = h('select', { class: 'input', 'aria-label': 'Sequence' },
      h('option', { value: '' }, sequences.length ? 'Choose a sequence…' : 'No active sequences'),
      sequences.map((s) => h('option', { value: s.id }, s.name)));
    const enrol = ui.button('Enrol', {
      icon: 'send', onClick: () => {
        if (!seqSelect.value) return ui.toast('Pick a sequence first', 'error');
        if (enrols.some((e) => e.sequenceId === seqSelect.value && e.status === 'active')) return ui.toast('Already enrolled in that sequence', 'error');
        store.add('enrolments', { sequenceId: seqSelect.value, leadId: lead.id, startedAt: new Date().toISOString(), stepIndex: 0, status: 'active' });
        const n = processSequences(store);
        ui.toast(`Enrolled${n ? ` · ${n} message${n > 1 ? 's' : ''} queued` : ''}`, 'success');
        sheet.close();
      },
    });
    extra = h('div', { class: 'crm-lead-extra span-2' },
      ui.listGroup({ header: 'Next steps' },
        lead.phone ? ui.listRow({ icon: 'phone', tone: 'green', title: `Call ${lead.phone}`, href: 'tel:' + String(lead.phone).replace(/[^0-9+]/g, ''), chevron: false }) : null,
        lead.email ? ui.listRow({ icon: 'mail', tone: 'blue', title: `Email ${lead.email}`, href: 'mailto:' + lead.email, chevron: false }) : null,
        ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Create estimate', onClick: () => { sheet.close(); nav(`#/estimates/new?leadId=${lead.id}${lead.clientId ? `&clientId=${lead.clientId}` : ''}`); } }),
        !lead.clientId ? ui.listRow({ icon: 'user', tone: 'green', title: 'Create client from lead', onClick: () => {
          sheet.close();
          openClientSheet(ctx, null, { prefill: { name: lead.contactName || lead.title, email: lead.email, phone: lead.phone, notes: `From lead "${lead.title}"` },
            onSaved: (c) => store.update('leads', lead.id, { clientId: c.id }) });
        } }) : ui.listRow({ icon: 'users', tone: 'green', title: 'Open client', onClick: () => { sheet.close(); nav('#/clients/' + lead.clientId); } }),
        lead.stage === 'won' ? ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Create job', onClick: () => { sheet.close(); createJobFromLead(ctx, store.get('leads', lead.id)); } }) : null),
      ui.listGroup({ header: 'Follow-up sequence', className: 'crm-enrols' },
        controlRow(ui, seqSelect, enrol),
        enrols.map((e) => {
          const s = store.get('sequences', e.sequenceId);
          return ui.listRow({ icon: 'send', tone: 'gray', title: s?.name || 'Deleted sequence',
            subtitle: `Step ${Math.min(e.stepIndex + 1, s?.steps?.length || 0)} of ${s?.steps?.length || 0}`, badge: ui.statusBadge(e.status) });
        })));
  }

  const stageField = { label: 'Stage', name: 'stage', type: 'select', value: l.stage, options: stagesOf(store).map((s) => ({ value: s.id, label: s.label })) };
  const sheet = ui.formSheet({
    title: lead ? lead.title : 'New lead',
    submitLabel: lead ? 'Save' : 'Add lead',
    fields: [
      { label: 'What is the work?', name: 'title', value: l.title, required: true, span: true, placeholder: 'e.g. Panel upgrade 100A → 200A' },
      { label: 'Contact name', name: 'contactName', value: l.contactName },
      { label: 'Phone', name: 'phone', type: 'tel', value: l.phone },
      { label: 'Email', name: 'email', type: 'email', value: l.email },
      { label: 'Client', name: 'clientId', type: 'select', rank: 'clients', value: l.clientId || '', options: ui.recordOptions(clients, 'name', '— not a client yet —') },
      lead ? stageField : null,
      { label: 'Estimated value', name: 'valueCents', type: 'money', value: l.valueCents ?? 0 },
      { label: 'Next action', name: 'nextActionAt', type: 'date', value: l.nextActionAt ? String(l.nextActionAt).slice(0, 10) : '' },
      moreFields(ui, [
        { label: 'Source', name: 'source', type: 'select', value: l.source || 'Website', options: sources },
        lead ? null : stageField,
        { label: 'Notes', name: 'notes', type: 'textarea', value: l.notes, span: true },
      ], { label: lead ? 'Source and notes' : 'Source, stage and notes', open: Boolean(l.notes) }),
    ].filter(Boolean),
    extra,
    danger: lead ? { label: 'Delete', onClick: async () => {
      if (!(await ui.confirmDialog(`Delete lead "${lead.title}"?`, { okLabel: 'Delete' }))) return;
      for (const e of store.list('enrolments', (x) => x.leadId === lead.id)) store.update('enrolments', e.id, { status: 'stopped' });
      store.remove('leads', lead.id);
      ui.toast('Lead deleted');
    } } : null,
    onSubmit(v) {
      v.clientId = v.clientId || null;
      if (lead) {
        const { stage, ...rest } = v;
        store.update('leads', lead.id, rest);
        if (stage !== lead.stage) setStage(ctx, store.get('leads', lead.id), stage);
        else ui.toast('Lead saved', 'success');
      } else {
        store.add('leads', v);
        ui.toast('Lead added', 'success');
      }
    },
  });
  return sheet;
}

/** Move a lead from a sheet: every stage as a row, a check on the current one. */
export function stageSheet(ctx, lead) {
  const { store, ui } = ctx;
  const { h } = ui;
  const s = ui.openSheet({
    title: 'Move to stage', subtitle: lead.title,
    body: h('div', { class: 'crm-sheet' }, ui.listGroup({}, stagesOf(store).map((st) => ui.listRow({
      title: st.label, chevron: false, leading: h('span', { class: ['ios-dot', `crm-stage-${st.kind}`], 'aria-hidden': 'true' }),
      accessory: st.id === lead.stage ? ui.icon('check', 20) : null, label: st.id === lead.stage ? `${st.label}, current` : null,
      onClick: () => { s.close(); if (st.id !== lead.stage) setStage(ctx, store.get('leads', lead.id), st.id); },
    })))),
  });
  return s;
}

function card(ctx, l, today, stages) {
  const { store, ui } = ctx;
  const { h } = ui;
  const due = leadDue(l, today);
  const select = h('select', {
    class: 'crm-stage-select', 'aria-label': `Stage for ${l.title}`,
    onClick: (e) => e.stopPropagation(), onKeydown: (e) => e.stopPropagation(),
    onChange: (e) => setStage(ctx, l, e.target.value),
  }, stages.map((s) => h('option', { value: s.id, selected: s.id === l.stage }, s.label)));
  return h('article', {
    class: ['kanban-card', 'crm-card', due === 'overdue' ? 'crm-due' : due === 'today' ? 'crm-due-today' : null], draggable: 'true', tabindex: 0,
    'aria-label': l.title, dataset: { lead: l.id },
    onDragstart: (e) => { e.dataTransfer.setData('text/plain', l.id); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('crm-dragging'); },
    onDragend: (e) => e.currentTarget.classList.remove('crm-dragging'),
    onClick: () => openLeadSheet(ctx, store.get('leads', l.id)),
    onKeydown: (e) => { if (e.key === 'Enter') openLeadSheet(ctx, store.get('leads', l.id)); },
  },
  h('div', { class: 'crm-card-title' }, l.title),
  h('div', { class: 'crm-card-sub' }, clientName(store, l), l.source ? ` · ${l.source}` : ''),
  h('div', { class: 'crm-card-foot' },
    h('strong', { class: 'num' }, ui.fmtMoney(l.valueCents, { whole: true })),
    due ? ui.badge(due === 'overdue' ? 'Overdue' : 'Due today', due === 'overdue' ? 'danger' : 'warning')
      : (OPEN(l) && l.nextActionAt ? h('span', { class: 'crm-card-sub' }, ui.fmtDate(l.nextActionAt, { month: 'short', day: 'numeric' })) : null),
    h('span', { class: 'grow' }), select));
}

function kanban(ctx, leads, today, stages) {
  const { store, ui } = ctx;
  const { h } = ui;
  return h('div', { class: 'kanban crm-kanban' }, stages.map((s) => {
    const rows = leads.filter((l) => l.stage === s.id)
      .sort((a, b) => String(a.nextActionAt || '9').localeCompare(String(b.nextActionAt || '9')));
    const total = rows.reduce((sum, l) => sum + (Number(l.valueCents) || 0), 0);
    const col = h('section', {
      class: ['kanban-col', `crm-col-${s.kind}`], 'aria-label': s.label,
      onDragover: (e) => { e.preventDefault(); col.classList.add('drag-over'); },
      onDragleave: (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); },
      onDrop: (e) => {
        e.preventDefault(); col.classList.remove('drag-over');
        const lead = store.get('leads', e.dataTransfer.getData('text/plain'));
        if (lead) setStage(ctx, lead, s.id);
      },
    },
    h('header', null, stageBadge(ui, s), h('span', { class: 'crm-card-sub' }, String(rows.length)), h('span', { class: 'grow' }), h('span', { class: 'num crm-card-sub' }, ui.fmtMoney(total, { whole: true }))),
    rows.length ? rows.map((l) => card(ctx, l, today, stages)) : h('div', { class: 'crm-col-empty' }, 'Drop leads here'));
    return col;
  }));
}

function funnel(ctx, leads, stages) {
  const { ui } = ctx;
  const { h } = ui;
  if (!leads.length) return ui.empty({ icon: 'funnel', title: 'No leads yet', text: 'The funnel fills in as leads move through stages.' });
  // Open stages plus Won, in the company's order. A lead has "reached" every stage up to its
  // current one; lost leads (and leads on a removed stage) count only at the top.
  const order = funnelOrder(stages);
  const reached = reachedCounts(leads, order);
  const top = reached[0] || 1;
  const won = leads.filter((l) => l.stage === 'won').length;
  const lost = leads.filter((l) => l.stage === 'lost').length;
  const closed = won + lost;
  const wonIdx = order.findIndex((s) => s.kind === 'won');
  const quoteIdx = wonIdx > 0 ? wonIdx - 1 : -1; // the last open stage before Won, whatever it is called
  const quoteStage = quoteIdx >= 0 ? order[quoteIdx] : null;

  const steps = h('div', { class: 'crm-funnel' }, order.map((st, i) => {
    const pct = (reached[i] / top) * 100;
    const conv = i > 0 && reached[i - 1] ? Math.round((reached[i] / reached[i - 1]) * 100) : null;
    return h('div', { class: 'crm-funnel-row' },
      h('div', { class: 'crm-funnel-label' }, st.label),
      h('div', { class: 'crm-funnel-track' }, h('div', { class: ['crm-funnel-bar', st.kind === 'won' ? 'won' : null], style: { width: `${Math.max(pct, 2)}%` } },
        h('span', { class: 'num' }, String(reached[i])))),
      h('div', { class: 'crm-funnel-conv num' }, conv == null ? '' : `${conv}%`));
  }));

  const bySource = {};
  for (const l of leads) {
    const k = l.source || 'Unknown';
    bySource[k] ??= { value: 0, count: 0, won: 0 };
    bySource[k].value += Number(l.valueCents) || 0;
    bySource[k].count++;
    if (l.stage === 'won') bySource[k].won++;
  }
  const sources = Object.entries(bySource).sort((a, b) => b[1].value - a[1].value);
  const maxVal = Math.max(1, ...sources.map(([, v]) => v.value));
  const srcEl = h('div', { class: 'crm-sources' }, sources.map(([name, v]) => h('div', { class: 'crm-funnel-row' },
    h('div', { class: 'crm-funnel-label' }, name),
    h('div', { class: 'crm-funnel-track' }, h('div', { class: 'crm-funnel-bar source', style: { width: `${Math.max((v.value / maxVal) * 100, 2)}%` } })),
    h('div', { class: 'crm-funnel-conv num' }, ui.fmtMoney(v.value, { whole: true }), h('span', { class: 'crm-card-sub' }, ` · ${v.count} lead${v.count > 1 ? 's' : ''}${v.won ? `, ${v.won} won` : ''}`)))));

  return h('div', { class: 'crm-funnel-view' },
    ui.listGroup({ header: 'Conversion' },
      ui.listRow({ icon: 'check', tone: 'green', title: 'Win rate', subtitle: `${won} won · ${lost} lost`, value: closed ? `${Math.round((won / closed) * 100)}%` : '—' }),
      ui.listRow({ icon: 'file-text', tone: 'blue', title: quoteStage ? `Lead → ${quoteStage.label.toLowerCase()}` : 'Lead → quote',
        subtitle: quoteStage ? `${reached[quoteIdx]} of ${reached[0]} reached ${quoteStage.label.toLowerCase()}` : null,
        value: quoteStage && top ? `${Math.round((reached[quoteIdx] / top) * 100)}%` : '—' }),
      ui.listRow({ icon: 'dollar', tone: 'amber', title: 'Average lead value', value: ui.fmtMoney(leads.reduce((s, l) => s + (Number(l.valueCents) || 0), 0) / leads.length, { whole: true }) })),
    h('div', { class: 'crm-funnel-grid' },
      ui.listGroup({ header: 'Conversion by stage', footer: 'Bar: leads that reached the stage. Right: % carried over from the stage above.' }, h('div', { class: 'crm-chart' }, steps)),
      ui.listGroup({ header: 'Pipeline value by source' }, h('div', { class: 'crm-chart' }, srcEl))));
}

/**
 * The list view: follow-ups due on top, then one inset group per open stage (count and value in the
 * header), won and lost behind a row. Tap a lead to open it; swipe to move it, call or email.
 */
function list(ctx, leads, today, stages, { searching, showClosed, onToggleClosed }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const row = (l, { withStage } = {}) => {
    const due = leadDue(l, today);
    const st = stageById(stages, l.stage) || { id: l.stage, label: stageLabel(store, l.stage), kind: 'open' };
    const phone = String(l.phone || '').replace(/[^0-9+]/g, '');
    return ui.listRow({
      leading: h('span', { class: ['ios-dot', `crm-stage-${st.kind}`], 'aria-hidden': 'true' }),
      title: l.title,
      subtitle: [clientName(store, l), l.source, !due && OPEN(l) && l.nextActionAt ? `Next ${ui.fmtDate(l.nextActionAt, { month: 'short', day: 'numeric' })}` : null].filter(Boolean).join(' · '),
      badge: due ? ui.badge(due === 'overdue' ? 'Overdue' : 'Today', due === 'overdue' ? 'danger' : 'warning') : withStage ? stageBadge(ui, st) : null,
      value: ui.fmtMoney(l.valueCents, { whole: true }),
      onClick: () => openLeadSheet(ctx, store.get('leads', l.id)), dataset: { lead: l.id },
      swipe: [
        { label: 'Stage', icon: 'funnel', tone: 'info', onClick: () => stageSheet(ctx, store.get('leads', l.id)) },
        phone ? { label: 'Call', icon: 'phone', tone: 'success', onClick: () => { location.href = 'tel:' + phone; } } : null,
        l.email ? { label: 'Email', icon: 'mail', tone: 'neutral', onClick: () => { location.href = 'mailto:' + l.email; } } : null,
      ],
    });
  };
  const byDate = (a, b) => String(a.nextActionAt || '9').localeCompare(String(b.nextActionAt || '9'));
  const total = (rows) => ui.fmtMoney(rows.reduce((s, l) => s + (Number(l.valueCents) || 0), 0), { whole: true });
  const out = [];
  const due = leads.filter((l) => leadDue(l, today)).sort(byDate);
  if (due.length) out.push(ui.listGroup({ header: `Follow up now · ${due.length}`, className: 'crm-due-group' }, due.map((l) => row(l, { withStage: true }))));
  const dueIds = new Set(due.map((l) => l.id));
  for (const st of stages.filter((s) => s.kind !== 'won' && s.kind !== 'lost')) {
    const rows = leads.filter((l) => l.stage === st.id && !dueIds.has(l.id)).sort(byDate);
    if (rows.length) out.push(ui.listGroup({ header: `${st.label} · ${rows.length} · ${total(rows)}` }, rows.map((l) => row(l))));
  }
  // Leads on a stage that was removed from the pipeline still show (under their old id).
  const known = new Set(stages.map((s) => s.id));
  const orphans = leads.filter((l) => !known.has(l.stage) && !dueIds.has(l.id));
  if (orphans.length) out.push(ui.listGroup({ header: `Other · ${orphans.length}` }, orphans.map((l) => row(l, { withStage: true }))));
  const closed = leads.filter((l) => known.has(l.stage) && !OPEN(l));
  if (closed.length) {
    if (showClosed || searching) {
      for (const st of stages.filter((s) => s.kind === 'won' || s.kind === 'lost')) {
        const rows = closed.filter((l) => l.stage === st.id);
        if (rows.length) out.push(ui.listGroup({ header: `${st.label} · ${rows.length} · ${total(rows)}` }, rows.map((l) => row(l))));
      }
    }
    if (!searching) out.push(ui.listGroup({ className: 'crm-closed-toggle' }, ui.listRow({ icon: showClosed ? 'chevron-up' : 'chevron-down', tone: 'gray',
      title: showClosed ? 'Hide won and lost leads' : `Show ${closed.length} won and lost lead${closed.length === 1 ? '' : 's'}`, chevron: false, onClick: onToggleClosed })));
  }
  if (!out.length) return ui.empty({ icon: 'funnel', title: 'No leads match', text: 'Try a name, a phone number or a source.' });
  out.push(h('p', { class: 'ios-group-footer crm-hint' }, 'Tip: swipe a lead left to move it to another stage or call.'));
  return h('div', { class: 'crm-list' }, out);
}

const wide = () => { try { return matchMedia('(min-width: 1024px)').matches; } catch { return false; } };

export default {
  id: 'leads',
  title: 'Leads & funnels',
  icon: 'funnel',
  group: 'sales',
  perm: 'leads',
  render(root, ctx) {
    const { store, ui } = ctx;
    const { h } = ui;
    const VIEWS = ['list', 'board', 'funnel'];
    let view = VIEWS.includes(ctx.query.view) ? ctx.query.view : wide() ? 'board' : 'list', q = '', showClosed = false;
    const statusEl = h('div');
    const body = h('div', { class: 'crm-leads-body' });
    const add = () => openLeadSheet(ctx);

    const draw = () => {
      const today = ui.today();
      const stages = stagesOf(store);
      const all = store.list('leads');
      const term = q.trim().toLowerCase();
      const leads = term ? all.filter((l) => [l.title, l.contactName, l.source, l.email, l.phone, clientName(store, l)].join(' ').toLowerCase().includes(term)) : all;
      const open = all.filter(OPEN);
      const due = open.filter((l) => leadDue(l, today));
      const overdue = due.filter((l) => leadDue(l, today) === 'overdue').length;
      const sum = (rows) => ui.fmtMoney(rows.reduce((s, l) => s + (Number(l.valueCents) || 0), 0), { whole: true });
      ui.clear(statusEl).append(ui.statusCard({
        tone: due.length ? 'warning' : 'success', icon: due.length ? 'alert' : 'check', eyebrow: 'Follow-ups', label: 'Lead follow-ups',
        title: due.length ? `${due.length} follow-up${due.length === 1 ? '' : 's'} due${overdue ? `, ${overdue} overdue` : ''}` : 'All caught up',
        meta: `${sum(open)} open pipeline · ${open.length} open lead${open.length === 1 ? '' : 's'} · ${sum(all.filter((l) => l.stage === 'won'))} won`,
        dataset: { leadsDue: String(due.length) },
      }));
      ui.clear(body);
      if (!all.length) body.append(ui.empty({ icon: 'funnel', title: 'No leads yet', text: 'Every enquiry starts here. Add one and move it through the pipeline.', action: ui.button('Add lead', { variant: 'primary', icon: 'plus', onClick: add }) }));
      else if (view === 'funnel') body.append(funnel(ctx, leads, stages));
      else if (view === 'board') body.append(h('div', { class: 'crm-board-wrap' }, kanban(ctx, leads, today, stages)));
      else body.append(list(ctx, leads, today, stages, { searching: Boolean(term), showClosed, onToggleClosed: () => { showClosed = !showClosed; draw(); } }));
    };
    const seg = ui.segmented([{ id: 'list', label: 'List' }, { id: 'board', label: 'Board' }, { id: 'funnel', label: 'Funnel' }], view,
      (v) => { view = v; root.querySelector('.crm-leads-page')?.classList.toggle('is-reading', v !== 'board'); draw(); }, { label: 'Leads view', className: 'crm-seg' });
    root.append(ui.page({
      title: 'Leads',
      subtitle: 'Every enquiry from first call to won job',
      className: ['crm-page', 'crm-leads-page', view === 'board' ? null : 'is-reading'].filter(Boolean).join(' '),
      trailing: [ui.navButton({ text: 'Sequences', label: 'Follow-up sequences', href: '#/sequences' })],
      search: ui.searchField({ placeholder: 'Leads, contacts, sources', label: 'Search leads', onInput: (v) => { q = v; draw(); } }),
    }, statusEl, seg, body, ui.actionBar({ label: 'Add lead', icon: 'plus', onClick: add })));
    draw();
    if (ctx.query.new) openLeadSheet(ctx, null, { prefill: { clientId: ctx.query.clientId || null } });
    // A follow-up tapped on Today opens its lead.
    const asked = ctx.query.lead ? store.get('leads', ctx.query.lead) : null;
    if (asked) openLeadSheet(ctx, asked);
    return store.on('*', (e) => { if (['leads', 'clients', 'enrolments', 'settings'].includes(e.coll)) draw(); });
  },
};
