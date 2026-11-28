// Training (certifications with expiry alerts, using the shared `certifications` records)
// and site orientations for new workers on a job.
// Flow (docs/ux/flow-guide.md): expiring records as a status card, one row per worker (their
// training opens in a sheet), orientations as rows, "Add training record" in the action bar.
import { TRAINING, trainingMatrix, expiringTraining, ORIENTATION_TOPICS } from '../../lib/safety.js';
import { signaturePad, signatureOf } from '../../lib/safety-capture.js';
import { me, jobOptions, jobLabel, nameOf, employeeOptions, signatureView } from './common.js';
import { group, sheetFoot, dayLabel } from '../fielddocs/kit.js';

const CELL_TONE = { valid: 'success', expiring: 'warning', expired: 'danger', missing: 'neutral' };
const RANK = { expired: 3, expiring: 2, missing: 1, valid: 0 };

export function trainingTab(el, ctx) {
  const { store, ui, auth } = ctx;
  const t = ui.today();
  const province = store.settings().company?.province;
  const canCert = auth.can('compliance') || auth.can('employees');
  const certs = store.list('certifications');
  const matrix = trainingMatrix(store.list('employees'), certs, t, province);
  const kinds = matrix[0]?.kinds || TRAINING.filter((k) => !k.provinces || k.provinces.includes(province));
  const soon = expiringTraining(certs.filter((c) => c.employeeId), t, 30);

  if (soon.length) {
    el.append(ui.statusCard({ tone: soon.some((c) => c.daysLeft < 0) ? 'danger' : 'warning', icon: 'alert', eyebrow: 'Training',
      title: `${soon.length} record${soon.length === 1 ? '' : 's'} expired or expiring within 30 days`, meta: 'Renew them before the worker is back on site.' }));
    el.append(ui.listGroup({ header: 'Expiring', className: 'fd-list sf-alert' }, soon.map((c) => ui.listRow({
      icon: 'id-card', tone: c.daysLeft < 0 ? 'red' : 'orange', title: `${nameOf(store, c.employeeId)}: ${c.name}`, subtitle: c.issuer || null,
      badge: ui.badge(c.daysLeft < 0 ? `expired ${ui.fmtDate(c.expiry)}` : `${c.daysLeft}d · ${ui.fmtDate(c.expiry)}`, c.daysLeft < 0 ? 'danger' : 'warning'),
      onClick: canCert ? () => addCert(ctx, { employeeId: c.employeeId }) : null }))));
  }
  // The matrix, one row per worker: the worst state on the right, the full list in a sheet.
  el.append(ui.listGroup({ header: 'Training by worker', className: 'fd-list sf-matrix', footer: 'Matched by the certificate name (for example "WHMIS 2015", "Working at Heights", "CSA Z462 arc flash"). Records are shared with Compliance and Employees.' },
    matrix.length ? matrix.map((r) => {
      const states = kinds.map((k) => r.cells[k.id]?.state || 'missing');
      const count = (s) => states.filter((x) => x === s).length;
      const worst = states.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'valid');
      return ui.listRow({
        icon: 'user', tone: worst === 'expired' ? 'red' : worst === 'expiring' ? 'orange' : count('valid') === states.length ? 'green' : 'gray',
        title: r.employee.name, subtitle: [`${count('valid')} of ${states.length} valid`, count('expiring') ? `${count('expiring')} expiring` : null, count('expired') ? `${count('expired')} expired` : null].filter(Boolean).join(' · '),
        badge: worst === 'expired' || worst === 'expiring' ? ui.badge(worst, CELL_TONE[worst]) : null,
        onClick: () => workerSheet(ctx, r, kinds, canCert), dataset: { worker: r.employee.id },
      });
    }) : ui.listRow({ icon: 'user', tone: 'gray', title: 'Add employees first' })));
  orientations(el, ctx);
  if (canCert && !ctx.readOnly) el.append(ui.actionBar({ label: 'Add training record', icon: 'plus', onClick: () => addCert(ctx), dataset: { primary: 'add-cert' } }));
}

/** One worker's training: every kind with its state; tap one to record it. */
function workerSheet(ctx, r, kinds, canCert) {
  const { ui } = ctx;
  const s = ui.openSheet({
    title: r.employee.name, subtitle: 'Training', detent: 'large',
    body: ui.listGroup({ className: 'fd-list' }, kinds.map((k) => {
      const c = r.cells[k.id] || { state: 'missing' };
      return ui.listRow({
        icon: 'id-card', tone: c.state === 'valid' ? 'green' : c.state === 'expired' ? 'red' : c.state === 'expiring' ? 'orange' : 'gray',
        title: k.label, subtitle: c.cert ? [c.cert.issuer, c.cert.number].filter(Boolean).join(' · ') || null : null,
        badge: ui.badge(c.state === 'valid' && c.cert?.expiry ? `to ${ui.fmtDate(c.cert.expiry)}` : c.state, CELL_TONE[c.state]),
        onClick: canCert ? () => { s.close(); addCert(ctx, { employeeId: r.employee.id, name: k.label }); } : null,
      });
    })),
    actions: canCert ? sheetFoot(ui, () => s, ui.button('Add record', { variant: 'primary', icon: 'plus', onClick: () => { s.close(); addCert(ctx, { employeeId: r.employee.id }); } })) : [ui.button('Close', { onClick: () => s.close() })],
  });
}

function addCert(ctx, preset = {}) {
  const { store, ui } = ctx;
  const known = TRAINING.map((k) => k.label);
  ui.formSheet({
    title: 'Add training record',
    submitLabel: 'Add record',
    fields: [
      { label: 'Worker', name: 'employeeId', type: 'select', value: preset.employeeId || '', options: employeeOptions(ctx, '— pick —'), required: true },
      { label: 'Training', name: 'name', type: 'select', value: preset.name && known.includes(preset.name) ? preset.name : 'WHMIS 2015', options: [...known, 'Other'] },
      { label: 'Other name', name: 'other', placeholder: 'Only for "Other"' },
      { label: 'Provider / issuer', name: 'issuer' },
      { label: 'Certificate no.', name: 'number' },
      { label: 'Expires', name: 'expiry', type: 'date', hint: 'Ontario Working at Heights: 3 years from completion' },
    ],
    onSubmit(v) {
      if (!v.employeeId) { ui.toast('Pick a worker', 'error'); return false; }
      const name = v.name === 'Other' ? v.other.trim() : v.name;
      if (!name) { ui.toast('Name the training', 'error'); return false; }
      store.add('certifications', { employeeId: v.employeeId, name, issuer: v.issuer, number: v.number, expiry: v.expiry || null });
      ui.toast('Training recorded', 'success');
    },
  });
}

function orientations(el, ctx) {
  const { store, ui, auth } = ctx;
  const rows = store.list('siteOrientations').sort((a, b) => String(b.date).localeCompare(String(a.date)));
  el.append(ui.listGroup({ header: 'Site orientations', className: 'fd-list', footer: rows.length ? null : 'Orient every new worker to each site: emergency plan, hazards, PPE rules, reporting.' },
    rows.map((o) => ui.listRow({
      icon: 'map-pin', tone: 'teal', title: o.workerName || nameOf(store, o.employeeId),
      subtitle: [dayLabel(ui, o.date), jobLabel(store.get('jobs', o.jobId)), `by ${nameOf(store, o.by)}`].filter(Boolean).join(' · '),
      value: `${(o.topics || []).filter((x) => x.done).length}/${ORIENTATION_TOPICS.length}`,
      onClick: () => showOrientation(ctx, o), dataset: { orientation: o.id },
    })),
    auth.isManager() && !ctx.readOnly ? ui.listRow({ icon: 'plus', tone: 'blue', title: 'New orientation', chevron: false, onClick: () => newOrientation(ctx) }) : null,
    !rows.length && !auth.isManager() ? ui.listRow({ icon: 'map-pin', tone: 'gray', title: 'No orientations yet' }) : null));
}

function newOrientation(ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const person = me(ctx);
  const done = new Set();
  const form = h('form', { class: 'stack', onSubmit: (e) => e.preventDefault() }, ui.formGrid([
    { label: 'Job', name: 'jobId', type: 'select', options: jobOptions(ctx), required: true },
    { label: 'Worker', name: 'employeeId', type: 'select', options: employeeOptions(ctx, 'New worker or subcontractor') },
    { label: 'Name (if not an employee)', name: 'workerName' },
    { label: 'Company', name: 'company' },
  ]));
  const list = h('div', { class: 'sf-flags' }, ORIENTATION_TOPICS.map(([id, label]) => h('label', { class: 'field check' }, h('input', { type: 'checkbox', onChange: (e) => { if (e.target.checked) done.add(id); else done.delete(id); } }), h('span', null, label))));
  const pad = signaturePad({ label: 'Worker signature' });
  const s = ui.openSheet({
    title: 'Site orientation', wide: true, detent: 'large',
    body: h('div', { class: 'stack fd-sheet' }, group(ui, {}, form), group(ui, { header: 'Covered' }, list), group(ui, { header: 'Worker signature' }, pad.el)),
    actions: sheetFoot(ui, () => s, ui.button('Save', { variant: 'primary', icon: 'check', onClick: () => {
      const v = ui.readForm(form);
      if (!v.jobId) { ui.toast('Pick the job', 'error'); return; }
      const name = v.employeeId ? nameOf(store, v.employeeId) : v.workerName.trim();
      if (!name) { ui.toast('Pick or name the worker', 'error'); return; }
      const sig = signatureOf(pad, { name, employeeId: v.employeeId || null });
      if (!sig) { ui.toast('The worker signs first', 'error'); return; }
      store.add('siteOrientations', { jobId: v.jobId, employeeId: v.employeeId || null, workerName: v.employeeId ? '' : name, company: v.company, date: ui.today(), by: person.id,
        topics: ORIENTATION_TOPICS.map(([id]) => ({ id, done: done.has(id) })), signature: sig, notes: '' });
      ui.toast('Orientation recorded', 'success'); s.close();
    } })),
  });
}

function showOrientation(ctx, o) {
  const { store, ui } = ctx;
  const { h } = ui;
  const s = ui.openSheet({
    title: `Orientation: ${o.workerName || nameOf(store, o.employeeId)}`,
    subtitle: [ui.fmtDate(o.date), jobLabel(store.get('jobs', o.jobId)), o.company].filter(Boolean).join(' · '),
    body: h('div', { class: 'stack fd-sheet' },
      ui.listGroup({ className: 'fd-list' }, ORIENTATION_TOPICS.map(([id, label]) => {
        const ok = (o.topics || []).find((x) => x.id === id)?.done;
        return ui.listRow({ icon: ok ? 'check' : 'x', tone: ok ? 'green' : 'gray', title: label });
      })),
      group(ui, { header: 'Signature' }, signatureView(ui, o.signature))),
    actions: [ui.button('Close', { onClick: () => s.close() })],
  });
}
