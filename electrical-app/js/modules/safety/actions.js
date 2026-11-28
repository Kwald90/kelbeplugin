// Corrective actions: assigned with an owner and due date (managers), closed with an
// evidence photo by the owner, verified by a manager.
import { actionState } from '../../lib/safety.js';
import { photoStrip } from '../../lib/safety-capture.js';
import { me, jobLabel, nameOf, employeeOptions, jobOptions, focusOf } from './common.js';
import { group, sheetFoot, dayLabel } from '../fielddocs/kit.js';

const STATE_TONE = { open: 'info', overdue: 'danger', done: 'warning', verified: 'success' };
const STATE_TILE = { open: 'blue', overdue: 'red', done: 'orange', verified: 'green' };
const STATE_LABEL = { open: 'open', overdue: 'overdue', done: 'done · to verify', verified: 'verified' };

export const actionBadge = (ui, a) => { const s = actionState(a, ui.today()); return ui.badge(STATE_LABEL[s], STATE_TONE[s]); };

/** New action from a source (incident, inspection item...). Workers raise it unassigned. */
export function newAction(ctx, src = {}, onSaved) {
  const { store, ui, auth } = ctx;
  const manager = auth.isManager();
  const person = me(ctx);
  ui.formSheet({
    title: 'New corrective action',
    submitLabel: 'Add action',
    fields: [
      { label: 'What needs to be fixed', name: 'title', value: src.title || '', required: true, span: true },
      { label: 'Details', name: 'description', type: 'textarea', rows: 2, value: src.description || '', span: true },
      manager ? { label: 'Owner', name: 'ownerId', type: 'select', value: src.ownerId || '', options: employeeOptions(ctx, '— unassigned —') } : null,
      manager ? { label: 'Due', name: 'dueDate', type: 'date', value: src.dueDate || ui.today(7) } : null,
      { label: 'Priority', name: 'priority', type: 'select', value: src.priority || 'medium', options: ['low', 'medium', 'high'] },
      src.jobId === undefined ? { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: focusOf(ctx), options: jobOptions(ctx) } : null,
    ].filter(Boolean),
    onSubmit(v) {
      const rec = store.add('correctiveActions', {
        title: v.title.trim(), description: v.description || '', priority: v.priority,
        sourceType: src.sourceType || 'other', sourceId: src.sourceId || null, sourceItemId: src.sourceItemId || null,
        jobId: v.jobId !== undefined ? (v.jobId || null) : (src.jobId || null),
        ownerId: manager ? (v.ownerId || null) : null, dueDate: manager ? (v.dueDate || null) : null,
        status: 'open', evidence: [], createdBy: person.id,
      });
      ui.toast(manager ? 'Action assigned' : 'Action raised: a manager will assign it', 'success');
      onSaved?.(rec);
    },
  });
}

/**
 * The action sheet: details, close with evidence (owner or manager), verify (manager). One primary in
 * the footer (Mark done, or Verify and close); the assignment, Reopen and Delete are in the sheet.
 */
export function openAction(ctx, id) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const a = store.get('correctiveActions', id);
  if (!a) return;
  const manager = auth.isManager();
  const person = me(ctx);
  const owner = person.id && a.ownerId === person.id;
  const evidence = structuredClone(a.evidence || []);
  const canClose = (owner || manager) && a.status !== 'verified';
  const note = h('textarea', { class: 'input', rows: 2, 'aria-label': 'What was done', placeholder: 'What was done', disabled: !canClose }, a.doneNote || '');
  const src = a.sourceType === 'incident' ? `#/safety/incidents/${a.sourceId}` : a.sourceType === 'inspection' ? `#/safety/inspections/${a.sourceId}` : null;
  let edit = null;
  if (manager) {
    edit = h('form', { class: 'stack', onSubmit: (e) => e.preventDefault() }, ui.formGrid([
      { label: 'Owner', name: 'ownerId', type: 'select', value: a.ownerId || '', options: employeeOptions(ctx, '— unassigned —') },
      { label: 'Due', name: 'dueDate', type: 'date', value: a.dueDate || '' },
      { label: 'Priority', name: 'priority', type: 'select', value: a.priority || 'medium', options: ['low', 'medium', 'high'] },
    ]));
  }
  const saveAssignment = () => { const v = ui.readForm(edit); store.update('correctiveActions', id, { ownerId: v.ownerId || null, dueDate: v.dueDate || null, priority: v.priority }); ui.toast('Saved', 'success'); s.close(); };
  const markDone = canClose && a.status !== 'done' ? ui.button('Mark done', { variant: 'primary', icon: 'check', onClick: () => {
    if (!evidence.length) { ui.toast('Add an evidence photo first', 'error'); return; }
    store.update('correctiveActions', id, { status: 'done', doneAt: new Date().toISOString(), doneBy: person.id, doneNote: note.value.trim(), evidence }, { summary: `Action done: ${a.title}` });
    ui.toast('Marked done', 'success'); s.close();
  } }) : null;
  const verify = manager && a.status === 'done' ? ui.button('Verify and close', { variant: 'primary', icon: 'check', onClick: () => {
    store.update('correctiveActions', id, { status: 'verified', verifiedAt: new Date().toISOString(), verifiedBy: person.id }); ui.toast('Verified', 'success'); s.close();
  } }) : null;
  const primary = markDone || verify || (manager && edit ? ui.button('Save', { variant: 'primary', onClick: saveAssignment }) : null);

  const s = ui.openSheet({
    title: a.title || 'Corrective action', wide: true, detent: 'large',
    subtitle: [a.ownerId ? `Owner: ${nameOf(store, a.ownerId)}` : 'Unassigned', a.dueDate ? `due ${ui.fmtDate(a.dueDate)}` : null, jobLabel(store.get('jobs', a.jobId))].filter(Boolean).join(' · '),
    body: h('div', { class: 'stack fd-sheet' },
      h('div', { class: 'fd-sheet-status' }, actionBadge(ui, a),
        a.doneAt ? h('span', null, `Done ${ui.fmtDateTime(a.doneAt)} by ${nameOf(store, a.doneBy)}`) : null,
        a.verifiedAt ? h('span', null, `Verified ${ui.fmtDateTime(a.verifiedAt)} by ${nameOf(store, a.verifiedBy)}`) : null),
      a.description ? group(ui, {}, h('p', { class: 'sf-pre sf-flat' }, a.description)) : null,
      src ? ui.listGroup({}, ui.listRow({ icon: 'link', tone: 'gray', title: a.sourceType === 'incident' ? 'Open the incident' : 'Open the inspection', href: src, onClick: () => s.close() })) : null,
      group(ui, { header: 'Evidence', footer: canClose && a.status !== 'done' ? 'A photo of the fix is needed to mark it done.' : null },
        photoStrip({ photos: evidence, max: 4, readOnly: !canClose, label: 'Evidence photo', toast: ui.toast }), note),
      edit ? group(ui, { header: 'Assignment' }, edit, primary !== null && (markDone || verify) ? h('div', { class: 'fd-actions' }, ui.button('Save assignment', { onClick: saveAssignment })) : null) : null,
      manager && a.status === 'done' ? ui.listGroup({}, ui.listRow({ icon: 'undo', tone: 'gray', title: 'Reopen', subtitle: 'Not fixed yet: send it back to the owner', onClick: () => { store.update('correctiveActions', id, { status: 'open', doneAt: null, doneBy: null }); s.close(); } })) : null,
      manager ? ui.listGroup({ className: 'fd-danger' }, ui.listRow({ title: 'Delete action', danger: true, onClick: async () => { if (await ui.confirmDialog('Delete this corrective action?', { okLabel: 'Delete' })) { store.remove('correctiveActions', id); s.close(); } } })) : null),
    actions: primary ? sheetFoot(ui, () => s, primary) : [ui.button('Close', { onClick: () => s.close() })],
  });
}

/** Rows for a list of actions (each opens the sheet), or one muted row saying there are none. */
export function actionList(ctx, rows, emptyText = 'No corrective actions.') {
  const { store, ui } = ctx;
  if (!rows.length) return [ui.listRow({ title: emptyText, icon: 'check', tone: 'gray' })];
  return rows.map((a) => {
    const st = actionState(a, ui.today());
    return ui.listRow({
      icon: 'wrench', tone: STATE_TILE[st] || 'gray', title: a.title || 'Action',
      subtitle: [a.ownerId ? nameOf(store, a.ownerId) : 'Unassigned', a.dueDate ? `due ${dayLabel(ui, a.dueDate)}` : null, a.priority].filter(Boolean).join(' · '),
      badge: actionBadge(ui, a), onClick: () => openAction(ctx, a.id), dataset: { action: a.id },
    });
  });
}

export function actionsTab(el, ctx) {
  const { store, ui, auth } = ctx;
  const person = me(ctx);
  const manager = auth.isManager();
  const order = (a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));
  const all = store.list('correctiveActions');
  const mine = all.filter((a) => a.ownerId && a.ownerId === person.id && a.status !== 'verified').sort(order);
  const open = all.filter((a) => a.status !== 'verified' && a.status !== 'done').sort(order);
  const toVerify = all.filter((a) => a.status === 'done');
  el.append(ui.listGroup({ header: 'Assigned to me', className: 'fd-list' }, actionList(ctx, mine, 'Nothing assigned to you.')));
  if (manager) {
    el.append(ui.listGroup({ header: `Open · ${open.length}`, className: 'fd-list' }, actionList(ctx, open)));
    el.append(ui.listGroup({ header: `Done, waiting for verification · ${toVerify.length}`, className: 'fd-list' }, actionList(ctx, toVerify, 'Nothing to verify.')));
  }
  if (!ctx.readOnly) el.append(ui.actionBar({ label: 'New action', icon: 'plus', onClick: () => newAction(ctx), dataset: { primary: 'new-action' } }));
}
