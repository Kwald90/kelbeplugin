// Equipment and site inspections: checklist templates, pass/fail with photos, failed items
// raise corrective actions, recurring due dates.
// Flow (docs/ux/flow-guide.md): recurring inspections as rows with their due state (swipe or open to
// inspect again), recent ones below, "New inspection" in the action bar; an inspection is a pushed
// screen with its result as a status card, the checklist as big Pass / Fail / N/A rows and
// "Complete inspection" at the bottom.
import { TEMPLATES, templateById, newInspection, inspectionResult, inspectionSchedule, nextDueDate, failedItems } from '../../lib/safety-inspections.js';
import { signaturePad, signatureOf, photoStrip } from '../../lib/safety-capture.js';
import { me, jobOptions, jobLabel, nameOf, seg, signatureView, focusOf, listJob, listNote } from './common.js';
import { group, dayLabel } from '../fielddocs/kit.js';

const RESULT_TONE = { pass: 'success', fail: 'danger', 'in-progress': 'warning' };
const RESULT_TILE = { pass: 'green', fail: 'red', 'in-progress': 'amber' };
const STATE_TONE = { overdue: 'danger', due: 'warning', ok: 'success' };
const STATE_TILE = { overdue: 'red', due: 'orange', ok: 'green' };

export function inspectionsList(el, ctx) {
  const { store, ui } = ctx;
  const t = ui.today();
  const job = listJob(ctx);
  const all = store.list('safetyInspections', (i) => !job || i.jobId === job);
  const sched = inspectionSchedule(all, t);
  const again = (s) => startInspection(ctx, { templateId: s.templateId, assetTag: s.assetTag, jobId: s.jobId });
  el.append(listNote(ctx));
  el.append(ui.listGroup({ header: 'Recurring', className: 'prominent fd-list sf-recurring', footer: sched.length ? 'Swipe a row to inspect it again, or open the last inspection.' : null },
    sched.length ? sched.map((s) => ui.listRow({
      icon: 'check', tone: STATE_TILE[s.state] || 'gray',
      title: `${templateById(s.templateId)?.title || s.templateId}${s.assetTag ? ` · ${s.assetTag}` : ''}`,
      subtitle: [jobLabel(store.get('jobs', s.jobId)), `last ${dayLabel(ui, s.lastDate)} · ${s.lastResult}`].filter(Boolean).join(' · '),
      badge: ui.badge(`${s.state === 'overdue' ? 'overdue · ' : 'due '}${ui.fmtDate(s.nextDue)}`, STATE_TONE[s.state]),
      onClick: () => ctx.nav(`safety/inspections/${s.inspection.id}`), dataset: { recurring: s.inspection.id },
      swipe: ctx.readOnly ? [] : [{ label: 'Inspect', icon: 'check', tone: 'accent', onClick: () => again(s) }],
    })) : ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Nothing recurring yet', subtitle: 'Completed inspections with a frequency show up here with their next due date.', multiline: true })));
  const recent = all.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 60);
  el.append(recent.length ? ui.listGroup({ header: 'Recent', className: 'fd-list' }, recent.map((i) => ui.listRow({
    icon: 'check', tone: RESULT_TILE[i.result] || 'gray', title: `${i.title}${i.assetTag ? ` · ${i.assetTag}` : ''}`,
    subtitle: [dayLabel(ui, i.date), nameOf(store, i.inspectorId, ''), jobLabel(store.get('jobs', i.jobId))].filter(Boolean).join(' · '),
    badge: failedItems(i).length ? ui.badge(`${failedItems(i).length} failed`, 'danger') : ui.badge(i.result || 'in-progress', RESULT_TONE[i.result] || 'neutral'),
    href: `#/safety/inspections/${i.id}`, dataset: { inspection: i.id },
  })))
    : ui.empty({ icon: 'check', title: 'No inspections yet', text: 'Ladders, lifts, cords, temporary power, PPE, first-aid kits, extinguishers and the site.' }));
  if (!ctx.readOnly) el.append(ui.actionBar({ label: 'New inspection', icon: 'plus', onClick: () => startInspection(ctx), dataset: { primary: 'new-inspection' } }));
}

export function startInspection(ctx, preset = {}) {
  const { store, ui, nav } = ctx;
  const person = me(ctx);
  if (!person.id) { ui.toast('Link your account to an employee record first', 'error'); return; }
  ui.formSheet({
    title: 'New inspection',
    submitLabel: 'Start',
    fields: [
      { label: 'What', name: 'templateId', type: 'select', value: preset.templateId || 'ladder', options: TEMPLATES.map((t) => ({ value: t.id, label: t.title })), span: true },
      { label: 'Equipment no. / area', name: 'assetTag', value: preset.assetTag || '', placeholder: 'e.g. L-03, 8 ft fibreglass' },
      { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: preset.jobId || ctx.query?.jobId || focusOf(ctx), options: jobOptions(ctx) },
    ],
    onSubmit(v) {
      const t = templateById(v.templateId);
      const rec = store.add('safetyInspections', newInspection(t, { jobId: v.jobId || null, assetTag: v.assetTag.trim(), date: ui.today(), inspectorId: person.id }));
      setTimeout(() => nav(`safety/inspections/${rec.id}`), 0);
    },
  });
}

/** #/safety/inspections/<id> */
export function inspectionView(root, ctx, id) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  const back = { href: '#/safety?tab=inspections', label: 'Safety' };
  const rec = store.get('safetyInspections', id);
  if (!rec) { root.append(ui.page({ title: 'Inspection', back, className: 'is-reading fd-pushed' }, ui.empty({ icon: 'check', title: 'Not found', action: ui.button('Safety', { href: '#/safety?tab=inspections' }) }))); return; }
  const person = me(ctx);
  const canEdit = (auth.isManager() || rec.inspectorId === person.id) && !rec.completedAt;
  const d = structuredClone(rec);
  const job = d.jobId && store.get('jobs', d.jobId);
  // The result on top, updated as items are checked.
  const cardHost = h('div');
  const drawSummary = () => {
    const res = rec.completedAt ? rec.result || inspectionResult(d.items) : inspectionResult(d.items);
    const f = d.items.filter((i) => i.result === 'fail').length, open = d.items.filter((i) => i.result === 'open').length;
    ui.clear(cardHost).append(ui.statusCard({
      tone: res === 'fail' ? 'danger' : res === 'pass' ? 'success' : 'warning', icon: 'check', eyebrow: rec.completedAt ? `Completed ${ui.fmtDate(rec.completedAt)}` : 'In progress',
      title: res === 'fail' ? `${f} item${f === 1 ? '' : 's'} failed` : res === 'pass' ? 'Passed' : `${d.items.length - open} of ${d.items.length} checked`,
      meta: [`${d.items.length - open} of ${d.items.length} checked`, f ? `${f} failed: tag it out of service` : null, d.nextDue ? `next due ${ui.fmtDate(d.nextDue)}` : null].filter(Boolean).join(' · '),
      dataset: { inspectionResult: res },
    }));
  };
  const items = h('div', { class: 'sf-items' }, d.items.map((it) => {
    it.photos ||= [];
    const extra = h('div', { class: 'sf-item-extra', hidden: it.result !== 'fail' && !it.note && !it.photos.length });
    const note = h('input', { class: 'input', placeholder: 'What is wrong', 'aria-label': `Note: ${it.text}`, value: it.note || '', disabled: !canEdit, onInput: (e) => { it.note = e.target.value; } });
    extra.append(note, photoStrip({ photos: it.photos, max: 3, readOnly: !canEdit, label: 'Photo', toast: ui.toast }));
    const row = h('div', { class: ['sf-item', `is-${it.result}`] },
      h('div', { class: 'sf-item-text' }, h('div', null, it.text), it.ref ? h('div', { class: 'meta muted mono' }, it.ref) : null),
      canEdit ? seg(ui, [['pass', 'Pass'], ['fail', 'Fail'], ['na', 'N/A']], it.result, (v) => {
        it.result = v; row.className = `sf-item is-${v}`; extra.hidden = v !== 'fail' && !it.note && !it.photos.length; drawSummary();
      }, { label: it.text }) : ui.badge(it.result, it.result === 'pass' ? 'success' : it.result === 'fail' ? 'danger' : 'neutral'),
      extra);
    return row;
  }));
  drawSummary();
  const freq = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 0, step: 1, value: d.frequencyDays ?? '', disabled: !canEdit, 'aria-label': 'Inspect again every (days)' });
  const pad = canEdit ? signaturePad({ label: `Inspector: ${person.name}` }) : null;

  function save(complete) {
    const patch = { items: d.items, frequencyDays: freq.value === '' ? null : Math.max(0, Math.round(Number(freq.value))), result: inspectionResult(d.items) };
    if (complete) {
      if (d.items.some((i) => i.result === 'open')) { ui.toast('Check every item first', 'error'); return; }
      const sig = signatureOf(pad, { name: person.name, employeeId: person.id });
      if (!sig) { ui.toast('Sign in the box first', 'error'); return; }
      patch.signature = sig;
      patch.completedAt = new Date().toISOString();
      patch.nextDue = nextDueDate({ ...d, ...patch });
    }
    store.update('safetyInspections', id, patch, { summary: `${d.title}${complete ? ` ${patch.result}` : ''}` });
    if (complete) {
      // Every failed item becomes a corrective action (workers raise it, a manager assigns it).
      const failed = d.items.filter((i) => i.result === 'fail');
      for (const it of failed) {
        store.add('correctiveActions', {
          title: `${d.title}${d.assetTag ? ` ${d.assetTag}` : ''}: ${it.text}`, description: it.note || '', priority: 'high',
          sourceType: 'inspection', sourceId: id, sourceItemId: it.id, jobId: d.jobId || null,
          ownerId: null, dueDate: auth.isManager() ? ui.today(1) : null,
          status: 'open', evidence: [], createdBy: person.id,
        });
      }
      ui.toast(failed.length ? `Failed: ${failed.length} corrective action${failed.length === 1 ? '' : 's'} raised. Tag the equipment out of service.` : 'Inspection passed', failed.length ? 'error' : 'success', 4500);
      nav('safety?tab=inspections');
    } else ui.toast('Saved', 'success');
  }

  const actions = store.list('correctiveActions', (a) => a.sourceType === 'inspection' && a.sourceId === id);
  root.append(ui.page({
    title: `${d.title}${d.assetTag ? ` · ${d.assetTag}` : ''}`,
    subtitle: [ui.fmtDate(d.date), nameOf(store, d.inspectorId, ''), jobLabel(job)].filter(Boolean).join(' · '),
    back, className: 'is-reading fd-pushed sf-inspection',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print', onClick: () => print() })],
  },
  cardHost,
  group(ui, { header: 'Checklist', footer: canEdit ? 'A failed item asks what is wrong and takes up to three photos.' : null }, items),
  group(ui, {}, h('label', { class: 'field sf-freq' }, h('span', null, 'Inspect again every (days)'), freq)),
  !canEdit && !rec.completedAt ? h('p', { class: 'fd-hint' }, 'In progress. Only the inspector or a manager can change it.') : null,
  rec.completedAt ? group(ui, { header: 'Signed' }, signatureView(ui, rec.signature, 'Inspected')) : null,
  actions.length ? ui.listGroup({ header: 'Corrective actions', className: 'fd-list' }, actions.map((a) => ui.listRow({ icon: 'wrench', tone: 'orange', title: a.title, value: a.status }))) : null,
  rec.completedAt && !ctx.readOnly ? ui.listGroup({}, ui.listRow({ icon: 'check', tone: 'blue', title: 'Inspect again', subtitle: 'Start a new inspection of the same equipment', onClick: () => startInspection(ctx, { templateId: rec.templateId, assetTag: rec.assetTag, jobId: rec.jobId }) })) : null,
  canEdit ? group(ui, { header: 'Sign' }, pad.el) : null,
  canEdit ? ui.actionBar({ label: 'Complete inspection', icon: 'check', onClick: () => save(true), dataset: { primary: 'complete-inspection' } }, { label: 'Save', variant: 'ghost', onClick: () => save(false) }) : null));
}
