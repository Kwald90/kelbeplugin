// Sequences (S14): automated follow-up steps for leads, enrolments, and the outbox.
// Sending providers aren't connected yet, so due steps land in the outbox for
// someone to send by hand (mailto:/sms: links) and mark as sent.
// Apple-style flow (docs/ux/flow-guide.md): a segmented list (Sequences · Enrolled · Outbox) of inset
// grouped rows, details in sheets; the editor is inset groups with Save in the action bar.
import { openLeadSheet } from './leads.js';
import { controlRow, switchRow } from './clients.js';

const CHANNELS = [
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'Text (SMS)' },
  { value: 'task', label: 'Task' },
];
const CHANNEL_ICON = { email: 'mail', sms: 'phone', task: 'check' };
const DAY = 86400000;

function mergeFields(text, lead, store) {
  const client = lead.clientId ? store.get('clients', lead.clientId) : null;
  const name = (lead.contactName || client?.name || 'there').split(/\s+/)[0];
  const company = store.settings().company?.name || '';
  return String(text || '').replace(/\{\{\s*name\s*\}\}/gi, name).replace(/\{\{\s*fullname\s*\}\}/gi, lead.contactName || client?.name || '')
    .replace(/\{\{\s*company\s*\}\}/gi, company).replace(/\{\{\s*job\s*\}\}/gi, lead.title || '');
}

/** When step i of an enrolment is due. */
export function stepDueAt(enrolment, step) {
  return new Date(new Date(enrolment.startedAt).getTime() + (Number(step?.dayOffset) || 0) * DAY);
}

/**
 * Queue every due step of every active enrolment into the outbox.
 * Stops enrolments whose lead is won, lost or deleted. Paused (inactive)
 * sequences are skipped without advancing. Returns the number of messages queued.
 */
export function processSequences(store, now = new Date()) {
  let queued = 0;
  for (const e of store.list('enrolments', (x) => x.status === 'active')) {
    const lead = store.get('leads', e.leadId);
    const seq = store.get('sequences', e.sequenceId);
    if (!lead || !seq || lead.stage === 'won' || lead.stage === 'lost') {
      store.update('enrolments', e.id, { status: 'stopped' }, { summary: `Sequence stopped: ${lead ? `lead ${lead.stage}` : 'lead removed'}` });
      continue;
    }
    if (!seq.active) continue;
    const steps = seq.steps || [];
    const client = lead.clientId ? store.get('clients', lead.clientId) : null;
    let i = e.stepIndex || 0;
    while (i < steps.length && stepDueAt(e, steps[i]) <= now) {
      const step = steps[i];
      const to = step.channel === 'email' ? (lead.email || client?.email || '')
        : step.channel === 'sms' ? (lead.phone || client?.phone || '') : '';
      store.add('outbox', {
        channel: step.channel, to, subject: mergeFields(step.subject, lead, store), body: mergeFields(step.body, lead, store),
        relatedId: lead.id, status: 'queued', dueAt: stepDueAt(e, step).toISOString(),
      });
      queued++;
      i++;
    }
    if (i !== (e.stepIndex || 0)) {
      store.update('enrolments', e.id, { stepIndex: i, status: i >= steps.length ? 'done' : 'active' });
    } else if (i >= steps.length) {
      store.update('enrolments', e.id, { status: 'done' });
    }
  }
  return queued;
}

function nextDue(store, e) {
  if (e.status !== 'active') return null;
  const seq = store.get('sequences', e.sequenceId);
  const step = seq?.steps?.[e.stepIndex];
  return step ? stepDueAt(e, step) : null;
}

function newSequence({ store, nav, ui }) {
  const s = store.add('sequences', {
    name: 'New sequence', active: false,
    steps: [{ dayOffset: 0, channel: 'email', subject: 'Thanks for getting in touch', body: 'Hi {{name}}, ' }],
  });
  ui.toast('Sequence created. It stays paused until you turn it on.');
  nav('#/sequences/' + s.id);
}

const CHANNEL_TILE = { email: 'blue', sms: 'green', task: 'orange' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One enrolment as a row: tap for its details (stop it, open the lead); swipe to stop. */
function enrolmentRow(ctx, e, { showSequence = true } = {}) {
  const { store, ui } = ctx;
  const lead = store.get('leads', e.leadId);
  const seq = store.get('sequences', e.sequenceId);
  const n = seq?.steps?.length || 0;
  const next = nextDue(store, e);
  return ui.listRow({
    icon: 'user', tone: e.status === 'active' ? 'green' : 'gray',
    title: lead ? lead.title : 'Deleted lead',
    subtitle: [lead?.contactName, showSequence ? seq?.name || 'Deleted sequence' : null, `${Math.min(e.stepIndex, n)} of ${n} sent`, next ? `next ${ui.fmtDate(next, { month: 'short', day: 'numeric' })}` : null].filter(Boolean).join(' · '),
    badge: ui.statusBadge(e.status), dataset: { enrolment: e.id },
    onClick: () => enrolmentSheet(ctx, e),
    swipe: e.status === 'active' ? [{ label: 'Stop', icon: 'stop', tone: 'danger', onClick: () => stopEnrolment(ctx, e) }] : [],
  });
}

function stopEnrolment({ store, ui }, e) {
  store.update('enrolments', e.id, { status: 'stopped' });
  ui.toast('Enrolment stopped');
}

function enrolmentSheet(ctx, e) {
  const { store, ui, nav } = ctx;
  const lead = store.get('leads', e.leadId);
  const seq = store.get('sequences', e.sequenceId);
  const n = seq?.steps?.length || 0;
  const next = nextDue(store, e);
  const s = ui.openSheet({
    title: lead ? lead.title : 'Deleted lead', subtitle: seq?.name || 'Deleted sequence',
    body: ui.h('div', { class: 'crm-sheet' },
      ui.listGroup({ className: 'crm-facts' },
        ui.listRow({ title: 'Status', value: e.status }),
        ui.listRow({ title: 'Sent', value: `${Math.min(e.stepIndex, n)} of ${n}` }),
        ui.listRow({ title: 'Started', value: e.startedAt ? ui.fmtDate(e.startedAt) : '—' }),
        ui.listRow({ title: 'Next due', value: next ? ui.fmtDateTime(next) : '—' })),
      ui.listGroup({},
        lead ? ui.listRow({ icon: 'funnel', tone: 'purple', title: 'Open lead', onClick: () => { s.close(); openLeadSheet(ctx, store.get('leads', lead.id)); } }) : null,
        seq ? ui.listRow({ icon: 'send', tone: 'blue', title: 'Open sequence', onClick: () => { s.close(); nav('#/sequences/' + seq.id); } }) : null),
      e.status === 'active' ? ui.listGroup({ className: 'crm-danger' }, ui.listRow({ title: 'Stop this sequence for the lead', danger: true, onClick: () => { s.close(); stopEnrolment(ctx, e); } })) : null),
  });
}

function sequencesTab(ctx) {
  const { store, ui } = ctx;
  const seqs = store.list('sequences').sort((a, b) => a.name.localeCompare(b.name));
  if (!seqs.length) return [ui.empty({ icon: 'send', title: 'No sequences yet', text: 'A sequence sends a lead a set of follow-ups on a schedule so nobody falls through the cracks.' })];
  return [ui.listGroup({ header: plural(seqs.length, 'sequence'), footer: 'Swipe a sequence to pause it or turn it on. Paused sequences send nothing.' }, seqs.map((s) => {
    const active = store.count('enrolments', (e) => e.sequenceId === s.id && e.status === 'active');
    const steps = s.steps || [];
    const lastDay = Math.max(0, ...steps.map((st) => Number(st.dayOffset) || 0));
    return ui.listRow({
      icon: 'send', tone: s.active ? 'green' : 'gray', title: s.name,
      subtitle: `${plural(steps.length, 'step')} over ${plural(lastDay, 'day')} · ${active} active`,
      badge: ui.badge(s.active ? 'On' : 'Paused', s.active ? 'success' : 'neutral'),
      href: '#/sequences/' + s.id, dataset: { sequence: s.id },
      swipe: [{ label: s.active ? 'Pause' : 'Turn on', icon: s.active ? 'stop' : 'play', tone: s.active ? 'neutral' : 'success', onClick: () => {
        store.update('sequences', s.id, { active: !s.active });
        const n = !s.active ? processSequences(store) : 0;
        ui.toast(s.active ? `${s.name} paused` : `${s.name} is on${n ? ` · ${n} queued` : ''}`, 'success');
      } }],
    });
  }))];
}

function enrolmentsTab(ctx) {
  const { store, ui } = ctx;
  const rows = store.list('enrolments');
  if (!rows.length) return [ui.empty({ icon: 'users', title: 'Nobody enrolled', text: 'Enrol a lead from its sheet on the Leads screen, or from a sequence.' })];
  const active = rows.filter((e) => e.status === 'active').sort((a, b) => (nextDue(store, a)?.getTime() || Infinity) - (nextDue(store, b)?.getTime() || Infinity));
  const rest = rows.filter((e) => e.status !== 'active');
  return [
    active.length ? ui.listGroup({ header: `Active · ${active.length}` }, active.map((e) => enrolmentRow(ctx, e))) : null,
    rest.length ? ui.listGroup({ header: `Finished or stopped · ${rest.length}` }, rest.map((e) => enrolmentRow(ctx, e))) : null,
  ];
}

const outboxHref = (o) => (o.channel === 'email' && o.to ? `mailto:${encodeURIComponent(o.to)}?subject=${encodeURIComponent(o.subject || '')}&body=${encodeURIComponent(o.body || '')}`
  : o.channel === 'sms' && o.to ? `sms:${o.to.replace(/[^0-9+]/g, '')}&body=${encodeURIComponent(o.body || '')}` : null);

async function copyMessage(ui, o) {
  try { await navigator.clipboard.writeText([o.subject, o.body].filter(Boolean).join('\n\n')); ui.toast('Copied', 'success'); } catch { ui.toast('Copy blocked by the browser', 'error'); }
}
function markSent({ store, ui }, o) { store.update('outbox', o.id, { status: 'sent' }); ui.toast('Marked sent', 'success'); }

/** A message in full, with the ways to send it: open in Mail or Messages, copy, mark sent. */
function messageSheet(ctx, o) {
  const { store, ui } = ctx;
  const { h } = ui;
  const lead = store.get('leads', o.relatedId);
  const href = outboxHref(o);
  const s = ui.openSheet({
    title: o.subject || (o.channel === 'sms' ? 'Text message' : 'Task'),
    subtitle: [o.channel === 'sms' ? 'Text' : o.channel === 'task' ? 'Task' : 'Email', o.to || (o.channel === 'task' ? 'for the office' : 'no address on file')].join(' · '),
    body: h('div', { class: 'crm-sheet' },
      ui.listGroup({ header: 'Message' }, h('div', { class: 'crm-message-body' }, o.body || '')),
      ui.listGroup({ className: 'crm-facts' },
        lead ? ui.listRow({ title: 'Lead', value: lead.title }) : null,
        ui.listRow({ title: 'Due', value: ui.fmtDateTime(o.dueAt) }),
        ui.listRow({ title: 'Status', value: o.status })),
      ui.listGroup({},
        href ? ui.listRow({ icon: 'send', tone: 'blue', title: o.channel === 'email' ? 'Open in Mail' : 'Open in Messages', href }) : null,
        ui.listRow({ icon: 'copy', tone: 'gray', title: 'Copy message', onClick: () => copyMessage(ui, o) }))),
    actions: o.status === 'queued' ? [h('span', { class: 'grow' }), ui.button('Close', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Mark sent', { variant: 'primary', icon: 'check', onClick: () => { markSent(ctx, o); s.close(); } })] : [],
  });
}

function outboxTab(ctx, showSent, onShowSent) {
  const { store, ui } = ctx;
  const { h } = ui;
  const rows = store.list('outbox', (o) => showSent || o.status === 'queued').sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
  const note = 'Email and text providers aren’t connected yet. Due messages wait here: open each one in your mail or messages app, send it, then mark it sent.';
  const filter = ui.segmented([{ id: 'waiting', label: 'Waiting' }, { id: 'all', label: 'All messages' }], showSent ? 'all' : 'waiting', (id) => onShowSent(id === 'all'), { label: 'Which messages', className: 'crm-seg crm-seg-sub' });
  if (!rows.length) return [filter, ui.empty({ icon: 'send', title: showSent ? 'Outbox is empty' : 'Nothing waiting to send', text: 'Due sequence steps show up here.' }), h('p', { class: 'ios-group-footer' }, note)];
  return [filter, ui.listGroup({ header: plural(rows.length, 'message'), footer: note, className: 'crm-outbox' }, rows.map((o) => {
    const lead = store.get('leads', o.relatedId);
    const href = outboxHref(o);
    return ui.listRow({
      icon: CHANNEL_ICON[o.channel] || 'send', tone: CHANNEL_TILE[o.channel] || 'gray',
      title: o.subject || (o.channel === 'sms' ? 'Text message' : 'Task'),
      subtitle: [o.to || (o.channel === 'task' ? 'for the office' : 'no address on file'), lead ? lead.title : null, `due ${ui.fmtDate(o.dueAt, { month: 'short', day: 'numeric' })}`].filter(Boolean).join(' · '),
      badge: o.status === 'sent' ? ui.statusBadge('sent') : null, dataset: { outbox: o.id },
      onClick: () => messageSheet(ctx, o),
      swipe: [
        o.status === 'queued' ? { label: 'Sent', icon: 'check', tone: 'success', onClick: () => markSent(ctx, o) } : null,
        href ? { label: o.channel === 'email' ? 'Email' : 'Text', icon: 'send', tone: 'info', onClick: () => { location.href = href; } } : null,
        { label: 'Copy', icon: 'copy', tone: 'neutral', onClick: () => copyMessage(ui, o) },
      ],
    });
  }))];
}

function listView(root, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const TABS = ['sequences', 'enrolments', 'outbox'];
  let tab = TABS.includes(ctx.query.tab) ? ctx.query.tab : 'sequences', showSent = false;
  const segHost = h('div');
  const body = h('div', { class: 'crm-list' });
  const draw = () => {
    const queued = store.count('outbox', (o) => o.status === 'queued');
    const activeEnrols = store.count('enrolments', (e) => e.status === 'active');
    ui.clear(segHost).append(ui.segmented([
      { id: 'sequences', label: 'Sequences' },
      { id: 'enrolments', label: 'Enrolled', count: activeEnrols },
      { id: 'outbox', label: 'Outbox', count: queued },
    ], tab, (t) => { tab = t; history.replaceState(null, '', `#/sequences?tab=${t}`); draw(); }, { label: 'Sequences view', className: 'crm-seg' }));
    ui.clear(body);
    if (tab === 'sequences') body.append(...sequencesTab(ctx).filter(Boolean));
    else if (tab === 'enrolments') body.append(...enrolmentsTab(ctx).filter(Boolean));
    else body.append(...outboxTab(ctx, showSent, (v) => { showSent = v; draw(); }));
  };
  const n = processSequences(store);
  root.append(ui.page({
    title: 'Sequences',
    subtitle: 'Follow-ups that run themselves',
    className: 'is-reading crm-page',
    trailing: [ui.navButton({ text: 'Run now', label: 'Queue every due step now', onClick: () => { const k = processSequences(store); ui.toast(k ? `${k} message${k > 1 ? 's' : ''} queued` : 'Nothing due yet'); } })],
  }, segHost, body, ui.actionBar({ label: 'New sequence', icon: 'plus', onClick: () => newSequence(ctx) })));
  draw();
  if (n) ui.toast(`${n} follow-up${n > 1 ? 's' : ''} queued in the outbox`);
  return store.on('*', (e) => { if (['sequences', 'enrolments', 'outbox', 'leads'].includes(e.coll)) draw(); });
}

function editorView(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const seq = store.get('sequences', id);
  if (!seq) {
    root.append(ui.page({ title: 'Sequence not found', back: { href: '#/sequences', label: 'Sequences' } }, ui.empty({ icon: 'send', title: 'This sequence no longer exists', action: ui.button('All sequences', { href: '#/sequences' }) })));
    return;
  }
  const draft = { name: seq.name, active: !!seq.active, steps: (seq.steps || []).map((s) => ({ ...s })) };
  let dirty = false;
  const markDirty = () => { dirty = true; saveBtn.disabled = false; };

  const UP = '<path d="M12 19V5M6 11l6-6 6 6"/>';
  const DOWN = '<path d="M12 5v14M6 13l6 6 6-6"/>';
  const stepsEl = h('div', { class: 'crm-steps' });
  const drawSteps = () => {
    ui.clear(stepsEl);
    if (!draft.steps.length) stepsEl.append(ui.listGroup({}, ui.listRow({ title: 'No steps yet', subtitle: 'Add one below.' })));
    draft.steps.forEach((st, i) => {
      const set = (k) => (e) => { st[k] = k === 'dayOffset' ? Math.max(0, Number(e.target.value) || 0) : e.target.value; markDirty(); if (k === 'channel') drawSteps(); };
      const chan = CHANNELS.find((c) => c.value === st.channel)?.label || 'Email';
      stepsEl.append(ui.listGroup({ className: 'crm-step', label: `Step ${i + 1}`,
        header: `Step ${i + 1} · Day ${st.dayOffset ?? 0} · ${chan}`,
        action: h('span', { class: 'crm-step-tools' },
          ui.button('', { variant: 'ghost', icon: UP, title: 'Move up', disabled: i === 0, onClick: () => { [draft.steps[i - 1], draft.steps[i]] = [draft.steps[i], draft.steps[i - 1]]; markDirty(); drawSteps(); } }),
          ui.button('', { variant: 'ghost', icon: DOWN, title: 'Move down', disabled: i === draft.steps.length - 1, onClick: () => { [draft.steps[i + 1], draft.steps[i]] = [draft.steps[i], draft.steps[i + 1]]; markDirty(); drawSteps(); } }),
          ui.button('', { variant: 'ghost danger', icon: 'trash', title: 'Remove step', onClick: () => { draft.steps.splice(i, 1); markDirty(); drawSteps(); } })) },
      h('div', { class: 'crm-inset form-grid' },
        h('label', { class: 'field' }, h('span', null, 'Day'), h('input', { type: 'number', min: 0, step: 1, value: st.dayOffset ?? 0, onInput: set('dayOffset'), onChange: () => drawSteps() }), h('span', { class: 'hint' }, 'Days after enrolment')),
        h('label', { class: 'field' }, h('span', null, 'Channel'), h('select', { onChange: set('channel') }, CHANNELS.map((c) => h('option', { value: c.value, selected: c.value === st.channel }, c.label)))),
        st.channel !== 'sms' ? h('label', { class: 'field span-2' }, h('span', null, st.channel === 'task' ? 'Task' : 'Subject'), h('input', { value: st.subject || '', onInput: set('subject') })) : null,
        h('label', { class: 'field span-2' }, h('span', null, st.channel === 'task' ? 'Details' : 'Message'), h('textarea', { rows: 3, onInput: set('body') }, st.body || '')))));
    });
  };

  const bar = ui.actionBar({ label: 'Save', icon: 'save', onClick: () => save(), disabled: true, dataset: { primary: 'save-sequence' } });
  const saveBtn = bar.querySelector('.btn.xl') || bar.querySelector('.btn');
  function save() {
    const steps = draft.steps.map((s) => ({ dayOffset: Number(s.dayOffset) || 0, channel: s.channel || 'email', subject: s.subject || '', body: s.body || '' }))
      .sort((a, b) => a.dayOffset - b.dayOffset);
    draft.steps = steps;
    store.update('sequences', id, { name: draft.name.trim() || 'Untitled sequence', active: draft.active, steps });
    dirty = false; saveBtn.disabled = true;
    drawSteps();
    const n = draft.active ? processSequences(store) : 0;
    ui.toast(n ? `Saved · ${n} message${n > 1 ? 's' : ''} queued` : 'Sequence saved', 'success');
  }

  const enrolEl = h('div');
  const drawEnrols = () => {
    ui.clear(enrolEl);
    const enrolled = new Set(store.list('enrolments', (e) => e.sequenceId === id && e.status === 'active').map((e) => e.leadId));
    const candidates = store.list('leads', (l) => l.stage !== 'won' && l.stage !== 'lost' && !enrolled.has(l.id)).sort((a, b) => a.title.localeCompare(b.title));
    const pick = h('select', { class: 'input', 'aria-label': 'Lead to enrol' }, h('option', { value: '' }, candidates.length ? 'Choose an open lead…' : 'No open leads to enrol'), candidates.map((l) => h('option', { value: l.id }, l.title)));
    const rows = store.list('enrolments', (e) => e.sequenceId === id);
    enrolEl.append(ui.listGroup({ header: 'Enrolled leads', footer: rows.length ? 'Tap a lead to stop its sequence.' : 'Nobody enrolled yet.' },
      controlRow(ui, pick, ui.button('Enrol lead', { icon: 'plus', onClick: () => {
        if (!pick.value) return ui.toast('Pick a lead first', 'error');
        if (dirty) save();
        store.add('enrolments', { sequenceId: id, leadId: pick.value, startedAt: new Date().toISOString(), stepIndex: 0, status: 'active' });
        const n = processSequences(store);
        ui.toast(store.get('sequences', id)?.active ? `Enrolled${n ? ` · ${n} queued` : ''}` : 'Enrolled. Turn the sequence on to start sending.', 'success');
      } })),
      rows.map((e) => enrolmentRow(ctx, e, { showSequence: false }))));
  };

  const activeInput = h('input', { type: 'checkbox', checked: draft.active, 'aria-label': 'Active', onChange: (e) => { draft.active = e.target.checked; markDirty(); } });
  const header = ui.listGroup({ footer: 'Merge fields: {{name}} first name, {{fullname}}, {{company}} your company, {{job}} the lead title.' },
    controlRow(ui, h('label', { class: 'field crm-grow' }, h('span', null, 'Name'), h('input', { value: draft.name, onInput: (e) => { draft.name = e.target.value; markDirty(); } }))),
    switchRow(ui, { title: 'Active', subtitle: 'Sends due steps', input: activeInput }));

  root.append(ui.page({
    title: seq.name,
    subtitle: 'Sequence',
    back: { href: '#/sequences', label: 'Sequences' },
    className: 'is-reading crm-page crm-seq-editor',
  }, header,
  stepsEl,
  ui.listGroup({}, ui.listRow({ icon: 'plus', tone: 'amber', title: 'Add step', dataset: { addStep: '1' }, onClick: () => {
    const last = draft.steps[draft.steps.length - 1];
    draft.steps.push({ dayOffset: (Number(last?.dayOffset) || 0) + 2, channel: 'email', subject: '', body: 'Hi {{name}}, ' });
    markDirty(); drawSteps();
  } })),
  enrolEl,
  ui.listGroup({ className: 'crm-danger' }, ui.listRow({ title: 'Delete sequence', danger: true, onClick: async () => {
    if (!(await ui.confirmDialog(`Delete "${seq.name}"? Active enrolments will stop.`, { okLabel: 'Delete' }))) return;
    for (const e of store.list('enrolments', (x) => x.sequenceId === id && x.status === 'active')) store.update('enrolments', e.id, { status: 'stopped' });
    store.remove('sequences', id); dirty = false; ui.toast('Sequence deleted'); nav('#/sequences');
  } })),
  bar));
  drawSteps();
  drawEnrols();
  const off = store.on('*', (e) => { if (['enrolments', 'leads'].includes(e.coll)) drawEnrols(); });
  const warn = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', warn);
  return () => {
    off(); removeEventListener('beforeunload', warn);
    if (dirty && store.get('sequences', id)) { save(); }
  };
}

export default {
  id: 'sequences',
  title: 'Sequences',
  icon: 'send',
  group: 'sales',
  perm: 'sequences',
  render(root, ctx) {
    return ctx.params[0] ? editorView(root, ctx, ctx.params[0]) : listView(root, ctx);
  },
};
