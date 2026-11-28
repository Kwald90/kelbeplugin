// Fire-alarm verification (#/faverification): the CAN/ULC S537 verification a tech records for a
// building — panel/system info, a device list with per-device checks, the standby-battery check, an
// overall result and a printable verification certificate. A documentation / checklist tool: it
// records what the tech observed, it does not compute S537 pass/fail thresholds.
//   #/faverification          the list
//   #/faverification/:id       one verification (devices as rows, each opens in a sheet; certificate)
// Pure logic: js/lib/faverification.js.
// Flow (docs/ux/flow-guide.md): list with the job row and search; the verification is a pushed screen
// with the result as a status card, the building first, panel and verifier behind a disclosure, the
// battery checks as big Pass / Fail / N/A buttons and "Add device" in the action bar.
import {
  newVerification, newDevice, deviceResult, summarizeDevices, resultFrom, resultLabel,
  DEVICE_TYPES, DEVICE_CHECKS, deviceTypeLabel, CHECK_LABEL, MAX_DEVICES,
} from '../lib/faverification.js';
import { jobFocus, onJobFocus, focusFilter } from '../lib/job-focus.js';
import { jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, monthLabel, groupBy, matches, loadKitCss } from './fielddocs/kit.js';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/faverification.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/faverification.css';
  document.head.append(link);
}

export default {
  id: 'faverification',
  title: 'Fire-alarm verification',
  icon: 'shield',
  group: 'field',
  perm: 'jobs',
  render(root, ctx) {
    loadCss(); loadKitCss();
    const [sub] = ctx.params;
    if (sub === 'new') {
      // A new verification starts on the job in the link, else the "Working on" job.
      const job = ctx.store.get('jobs', ctx.query.jobId || jobFocus(ctx.store, ctx.auth)) || null;
      const r = ctx.store.add('faVerifications', { ...newVerification({ job, by: ctx.store.actorId, date: ctx.ui.today() }), building: job?.title || '', address: job?.address || '', verifierName: ctx.auth.who?.().name || '' });
      ctx.nav(`#/faverification/${r.id}`); return;
    }
    if (sub) return detail(root, ctx, sub);
    return listView(root, ctx);
  },
};

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : '—');
const resultTone = { pass: 'success', fail: 'danger', incomplete: 'warning' };
const resultTile = { pass: 'green', fail: 'red', incomplete: 'orange' };
const deviceTone = { pass: 'success', fail: 'danger', pending: 'neutral' };
const deviceTile = { pass: 'green', fail: 'red', pending: 'gray' };
const STAGES = [{ value: 'initial', label: 'Initial verification' }, { value: 'reverification', label: 'Reverification' }, { value: 'annual', label: 'Annual / periodic' }];
const PFN = [['pass', 'Pass', 'success'], ['fail', 'Fail', 'danger'], ['na', 'N/A', 'neutral']];

function listView(root, ctx) {
  const { store, ui, auth, query } = ctx;
  const { h } = ui;
  // Opens on the "Working on" job (lib/job-focus.js); the job row changes it until the focus changes.
  let jobId = query.jobId || jobFocus(store, auth);
  let q = '';
  const body = h('div', { class: 'fa-list' });
  const draw = () => {
    ui.clear(body);
    const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
    const needle = q.trim().toLowerCase();
    const all = store.list('faVerifications');
    const rows = all.filter(focusFilter(jobId)).filter((r) => matches(needle, r.building, r.address, r.panelMake, r.panelModel, r.verifierName, jobLabel(jobs.get(r.jobId))))
      .sort((a, b) => String(b.date || b.createdAt).localeCompare(String(a.date || a.createdAt)));
    body.append(jobScope(ctx, { jobId, allowNone: false, onPick: (id) => { jobId = id; draw(); } }));
    if (!rows.length) {
      body.append(ui.empty({ icon: 'shield', title: needle ? 'No verifications match' : all.length ? 'None for this job' : 'No verifications yet',
        text: needle ? 'Try a building, a street or the panel make.' : 'Record a CAN/ULC S537 fire-alarm verification: every device, what the tech observed, the standby-battery check and a printable certificate for the AHJ and the owner.',
        action: needle || ctx.readOnly ? null : ui.button('New verification', { variant: 'primary', icon: 'plus', href: newHref() }) }));
      return;
    }
    for (const [month, list] of groupBy(rows, (r) => monthLabel(r.date || r.createdAt))) {
      body.append(ui.listGroup({ header: `${month} · ${list.length}`, className: 'fd-list' }, list.map((r) => {
        const s = summarizeDevices(r.devices || []);
        const res = r.overallResult || resultFrom(r);
        return ui.listRow({
          icon: 'shield-check', tone: resultTile[res] || 'gray',
          title: (r.building || '').trim() || 'Fire-alarm verification',
          subtitle: [dayLabel(ui, r.date || r.createdAt), jobs.get(r.jobId)?.number, `${s.total} device${s.total === 1 ? '' : 's'}`, s.fail ? `${s.fail} failed` : null].filter(Boolean).join(' · '),
          badge: ui.badge(resultLabel(res), resultTone[res] || 'neutral'),
          href: `#/faverification/${r.id}`, dataset: { verification: r.id },
        });
      })));
    }
  };
  const newHref = () => `#/faverification/new${jobId ? `?jobId=${jobId}` : ''}`;
  root.append(ui.page({
    title: 'Fire-alarm verification', subtitle: 'CAN/ULC S537 records and certificates', className: 'is-reading fa-page',
    search: ui.searchField({ placeholder: 'Building, street, panel', label: 'Search verifications', onInput: (v) => { q = v; draw(); } }),
  }, body,
  ctx.readOnly ? null : ui.actionBar({ label: 'New verification', icon: 'plus', onClick: () => ctx.nav(newHref()), dataset: { primary: 'new-verification' } })));
  draw();
  const offStore = store.on('faVerifications', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  const offFocus = onJobFocus((id) => { jobId = id; draw(); });
  return () => { offStore(); offFocus(); };
}

function detail(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const r = store.get('faVerifications', id);
  if (!r) { ui.toast('That verification is gone.', 'error'); nav('#/faverification'); return; }
  r.devices = r.devices || [];
  r.battery = r.battery || {};
  const jobs = store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || ''));
  const save = (patch) => store.update('faVerifications', id, patch);
  const collect = () => ({
    jobId: r.jobId, clientId: r.clientId, building: r.building, address: r.address, stage: r.stage,
    panelMake: r.panelMake, panelModel: r.panelModel, panelType: r.panelType, zones: r.zones,
    date: r.date, verifierName: r.verifierName, verifierCert: r.verifierCert,
    overallResult: r.overallResult, notes: r.notes,
  });

  // Every field saves as you type (a short debounce), as before.
  const fieldEl = (f, onVal, delay = 400, saveFn = () => save(collect())) => {
    const el = ui.field(f);
    const c = el.querySelector('[name]');
    c.addEventListener(c.tagName === 'SELECT' ? 'change' : 'input', () => { onVal(ui.readForm(el)[f.name]); clearTimeout(el._t); el._t = setTimeout(saveFn, delay); });
    return el;
  };

  // ---- the result: a status card on top ----
  const cardHost = h('div');
  const drawCard = () => {
    const sug = resultFrom(r);
    const res = r.overallResult || sug;
    const s = summarizeDevices(r.devices);
    ui.clear(cardHost).append(ui.statusCard({
      tone: res === 'pass' ? 'success' : res === 'fail' ? 'danger' : 'warning', icon: 'shield-check',
      eyebrow: `CAN/ULC S537 · ${STAGES.find((x) => x.value === (r.stage || 'initial'))?.label || 'Verification'}`,
      title: resultLabel(res),
      meta: `${s.total} device${s.total === 1 ? '' : 's'} · ${s.pass} pass · ${s.fail} fail · ${s.pending} pending${r.overallResult && r.overallResult !== sug ? ` · checks suggest ${resultLabel(sug).toLowerCase()}` : ''}`,
      dataset: { faResult: res },
    }));
  };

  const building = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Building', name: 'building', value: r.building, placeholder: 'Building name' }, (v) => { r.building = v; }),
    fieldEl({ label: 'Date', name: 'date', type: 'date', value: r.date }, (v) => { r.date = v; }, 0),
    fieldEl({ label: 'Address', name: 'address', value: r.address, placeholder: 'Street address', span: true }, (v) => { r.address = v; }));
  const panel = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Verification stage', name: 'stage', type: 'select', value: r.stage || 'initial', options: STAGES }, (v) => { r.stage = v; drawCard(); }, 0),
    fieldEl({ label: 'Job (optional)', name: 'jobId', type: 'select', rank: 'jobs', value: r.jobId || '', options: [{ value: '', label: '—' }, ...ui.recordOptions(jobs, (j) => `${j.number} - ${j.title}`)] }, (v) => { r.jobId = v || null; const j = v && store.get('jobs', v); if (j) { r.clientId = j.clientId || r.clientId; if (!r.building) r.building = j.title || ''; if (!r.address) r.address = j.address || ''; } }, 0),
    fieldEl({ label: 'Panel make', name: 'panelMake', value: r.panelMake, placeholder: 'e.g. Mircom' }, (v) => { r.panelMake = v; }),
    fieldEl({ label: 'Panel model', name: 'panelModel', value: r.panelModel, placeholder: 'e.g. FX-2000' }, (v) => { r.panelModel = v; }),
    fieldEl({ label: 'Panel type', name: 'panelType', type: 'select', value: r.panelType || '', options: [{ value: '', label: '—' }, { value: 'conventional', label: 'Conventional' }, { value: 'addressable', label: 'Addressable' }] }, (v) => { r.panelType = v; }, 0),
    fieldEl({ label: 'Zones / circuits', name: 'zones', type: 'number', value: r.zones ?? '', placeholder: 'Count' }, (v) => { r.zones = v === '' || v == null ? null : Number(v); }),
    fieldEl({ label: 'Verifier', name: 'verifierName', value: r.verifierName, placeholder: 'Who verified' }, (v) => { r.verifierName = v; }),
    fieldEl({ label: 'Verifier cert / licence', name: 'verifierCert', value: r.verifierCert, placeholder: 'Certification number' }, (v) => { r.verifierCert = v; }));
  const panelBox = more(ui, [r.panelMake, r.panelModel].filter(Boolean).join(' ') ? `Stage, job, panel, verifier · ${[r.panelMake, r.panelModel].filter(Boolean).join(' ')}` : 'Stage, job, panel and verifier', panel);
  if (!r.panelMake) panelBox.open = true;

  // ---- battery / standby: readings, then the two tests as big buttons ----
  const batSave = () => { save({ battery: r.battery }); drawCard(); };
  const batteryGrid = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Battery voltage (V)', name: 'voltageV', type: 'number', value: r.battery.voltageV ?? '' }, (v) => { r.battery.voltageV = v === '' || v == null ? null : Number(v); }, 400, batSave),
    fieldEl({ label: 'Alarm voltage (V)', name: 'alarmVoltageV', type: 'number', value: r.battery.alarmVoltageV ?? '' }, (v) => { r.battery.alarmVoltageV = v === '' || v == null ? null : Number(v); }, 400, batSave),
    fieldEl({ label: 'Battery rating (Ah)', name: 'batteryAh', type: 'number', value: r.battery.batteryAh ?? '' }, (v) => { r.battery.batteryAh = v === '' || v == null ? null : Number(v); }, 400, batSave));
  const batTest = (key, label) => h('div', { class: 'field' }, h('span', null, label),
    choice(ui, PFN, r.battery[key] || '', (v) => { r.battery[key] = v; batSave(); }, { label, clearable: true }));
  const batNotes = fieldEl({ label: 'Battery notes', name: 'notes', value: r.battery.notes, span: true }, (v) => { r.battery.notes = v; }, 400, batSave);

  // ---- overall result and notes ----
  const resultPick = choice(ui, [['pass', resultLabel('pass'), 'success'], ['fail', resultLabel('fail'), 'danger'], ['incomplete', resultLabel('incomplete'), 'accent']], r.overallResult || 'incomplete',
    (v) => { r.overallResult = v || 'incomplete'; save(collect()); drawCard(); }, { label: 'Overall result' });
  const notes = fieldEl({ label: 'Notes', name: 'notes', type: 'textarea', value: r.notes, span: true }, (v) => { r.notes = v; }, 600);

  // ---- devices: one row each; a device opens in a sheet ----
  const devHost = h('div');
  function drawDevices() {
    const s = summarizeDevices(r.devices);
    ui.clear(devHost).append(ui.listGroup({ header: `Devices · ${s.total}`, className: 'fd-list fa-devices', footer: r.devices.length ? `${s.pass} pass · ${s.fail} fail · ${s.pending} pending. Tap a device to record what you observed.` : 'Add each device and record what you observed: installed, correct type and location, alarm at the panel, annunciation and audibility.' },
      r.devices.map((d, i) => {
        const res = deviceResult(d);
        return ui.listRow({
          icon: res === 'fail' ? 'alert' : res === 'pass' ? 'check' : 'more-circle', tone: deviceTile[res],
          title: `#${i + 1} ${deviceTypeLabel(d.type)}`,
          subtitle: [d.location, d.zone ? `zone ${d.zone}` : null, d.address].filter(Boolean).join(' · ') || 'No location yet',
          badge: ui.badge(res, deviceTone[res] || 'neutral'),
          onClick: () => editDevice(i), dataset: { device: String(i) },
        });
      }),
      !ctx.readOnly && r.devices.length < MAX_DEVICES ? ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add device', onClick: addDevice, chevron: false, dataset: { faAdd: '1' } }) : null));
  }
  function addDevice() {
    // The new device copies the last one's type and zone: devices are walked a zone at a time.
    const last = r.devices.at(-1);
    const d = newDevice(last?.type || 'smoke');
    if (last?.zone) d.zone = last.zone;
    editDevice(null, d);
  }
  function editDevice(index, fresh = null) {
    const isNew = index == null;
    const d = structuredClone(isNew ? fresh : r.devices[index]);
    d.checks = d.checks || {};
    const typeSel = h('select', { class: 'input', name: 'deviceType', 'aria-label': 'Device type' }, DEVICE_TYPES.map((t) => h('option', { value: t.id, selected: (d.type || 'smoke') === t.id }, t.label)));
    const inp = (name, label, value, placeholder, max) => {
      const el = h('input', { class: 'input', name, value: value || '', placeholder, 'aria-label': label });
      el.addEventListener('input', () => { d[name] = el.value.slice(0, max); });
      return h('label', { class: 'field' }, h('span', null, label), el);
    };
    const resBadge = h('span');
    const drawRes = () => { const res = deviceResult(d); ui.clear(resBadge).append(ui.badge(res, deviceTone[res] || 'neutral')); };
    const pickers = DEVICE_CHECKS.map((c) => {
      const p = choice(ui, PFN, d.checks[c.id] || '', (v) => { d.checks[c.id] = v; drawRes(); }, { label: c.label, clearable: true });
      return [c.id, p, h('div', { class: 'field fa-check' }, h('span', null, c.label), p)];
    });
    const allPass = ui.button('All pass', { size: 'sm', icon: 'check', onClick: () => { for (const [cid, p] of pickers) { d.checks[cid] = 'pass'; p.set('pass'); } drawRes(); ui.haptic('success'); } });
    const notesEl = h('input', { class: 'input', name: 'deviceNotes', value: d.notes || '', placeholder: 'Notes', 'aria-label': 'Device notes' });
    notesEl.addEventListener('input', () => { d.notes = notesEl.value.slice(0, 500); });
    typeSel.addEventListener('change', () => { d.type = typeSel.value; });
    drawRes();
    const commit = () => {
      if (isNew) r.devices.push(d); else r.devices[index] = d;
      save({ devices: r.devices }); drawDevices(); drawCard();
    };
    const remove = async () => {
      if (!(await ui.confirmDialog(`Remove device #${index + 1}?`, { okLabel: 'Remove' }))) return;
      r.devices.splice(index, 1); save({ devices: r.devices }); drawDevices(); drawCard(); sheet.close();
    };
    const body = h('div', { class: 'stack fd-sheet' },
      group(ui, {}, h('label', { class: 'field' }, h('span', null, 'Type'), typeSel), inp('location', 'Location', d.location, 'e.g. Corridor 2F north', 200),
        h('div', { class: 'form-grid fa-zone' }, inp('zone', 'Zone', d.zone, 'Zone', 60), inp('address', 'Address', d.address, 'Address', 60))),
      group(ui, { header: h('span', { class: 'fa-checks-head' }, 'Checks ', resBadge), className: 'fa-checks-group' }, h('div', { class: 'fd-actions' }, allPass), pickers.map((p) => p[2])),
      group(ui, {}, h('label', { class: 'field' }, h('span', null, 'Notes'), notesEl)),
      !isNew && !ctx.readOnly ? dangerRow(ui, 'Remove device', remove) : null,
      isNew && !ctx.readOnly && r.devices.length + 1 < MAX_DEVICES ? ui.listGroup({}, ui.listRow({ icon: 'plus', tone: 'blue', title: 'Save and add the next device', chevron: false, onClick: () => { commit(); sheet.close(); addDevice(); } })) : null);
    const sheet = ui.openSheet({
      title: isNew ? `Device #${r.devices.length + 1}` : `Device #${index + 1}`, subtitle: deviceTypeLabel(d.type), detent: 'large', body,
      initialFocus: isNew ? 'input[name=location]' : null,
      actions: sheetFoot(ui, () => sheet, ctx.readOnly ? null : ui.button(isNew ? 'Add device' : 'Save', { variant: 'primary', icon: 'check', onClick: () => { commit(); sheet.close(); ui.toast(isNew ? 'Device added' : 'Device saved', 'success'); } })).filter(Boolean),
    });
  }

  const remove = async () => { if (!(await ui.confirmDialog('Delete this verification?', { okLabel: 'Delete' }))) return; store.remove('faVerifications', id); ui.toast('Verification deleted'); nav('#/faverification'); };

  root.append(ui.page({
    title: (r.building || '').trim() || 'Fire-alarm verification',
    subtitle: [r.date ? ui.fmtDate(r.date) : null, r.jobId ? store.get('jobs', r.jobId)?.number : null, r.address].filter(Boolean).join(' · ') || null,
    back: { href: '#/faverification', label: 'Verifications' },
    className: 'is-reading fa-detail fd-pushed',
    trailing: [ui.navButton({ icon: 'printer', label: 'Print certificate', onClick: () => printCertificate(ctx, r) })],
  },
  cardHost,
  group(ui, { header: 'Building' }, building),
  devHost,
  group(ui, { header: 'Standby / battery', footer: 'Record what the standby-battery and alarm-load checks showed. CAN/ULC S537 and the panel’s listing govern the actual limits.' },
    batteryGrid, h('div', { class: 'form-grid' }, batTest('standbyOk', 'Standby test'), batTest('alarmOk', 'Alarm test')), batNotes),
  group(ui, { header: 'Overall result', footer: 'Set it when the verification is done. The status card shows what the checks suggest.' }, resultPick, notes),
  panelBox,
  ui.listGroup({}, ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print certificate', subtitle: 'For the AHJ and the owner', onClick: () => printCertificate(ctx, r) })),
  ctx.readOnly ? null : dangerRow(ui, 'Delete verification', remove),
  ctx.readOnly ? null : ui.actionBar({ label: 'Add device', icon: 'plus', onClick: addDevice, dataset: { primary: 'add-device' } })));
  drawCard();
  drawDevices();
}

// ---------- print: CAN/ULC S537 verification certificate ----------
function printCertificate(ctx, r) {
  const { store, ui } = ctx;
  const { h } = ui;
  const co = store.settings().company || {};
  const job = r.jobId ? store.get('jobs', r.jobId) : null;
  const client = r.clientId ? store.get('clients', r.clientId) : null;
  const sum = summarizeDevices(r.devices || []);
  const bat = r.battery || {};
  const okText = (v) => CHECK_LABEL[v || ''] || '—';
  const stageLabel = { initial: 'Initial verification', reverification: 'Reverification', annual: 'Annual / periodic' }[r.stage] || 'Verification';

  const node = h('div', { class: 'fa-print' }, h('article', { class: 'fa-doc' },
    h('header', { class: 'fa-doc-top' },
      h('div', null, h('div', { class: 'fa-doc-brand' }, co.name || 'Company'), h('div', { class: 'fa-doc-small' }, [co.address, co.phone, co.email].filter(Boolean).join(' · '))),
      h('div', { class: 'fa-doc-right' }, h('div', { class: 'fa-doc-kind' }, 'Fire-alarm verification'), h('div', { class: 'fa-doc-small' }, 'CAN/ULC S537'), h('div', null, ui.fmtDate(r.date || new Date())))),
    h('h1', null, 'Fire-alarm system verification certificate'),
    h('p', { class: 'fa-doc-small' }, [r.building || 'Building', r.address, client?.name, job ? jobLabel(job) : null, stageLabel].filter(Boolean).join(' · ')),
    h('table', { class: 'fa-kv' }, h('tbody', null,
      h('tr', null, h('th', null, 'Panel'), h('td', null, [r.panelMake, r.panelModel].filter(Boolean).join(' ') || '—'), h('th', null, 'Type'), h('td', null, r.panelType || '—')),
      h('tr', null, h('th', null, 'Zones / circuits'), h('td', null, r.zones ?? '—'), h('th', null, 'Result'), h('td', null, resultLabel(r.overallResult))),
      h('tr', null, h('th', null, 'Devices'), h('td', null, `${sum.total} (${sum.pass} pass · ${sum.fail} fail · ${sum.pending} pending)`), h('th', null, 'Verifier'), h('td', null, [r.verifierName, r.verifierCert].filter(Boolean).join(' · ') || '—')))),
    h('h2', null, 'Standby / battery check'),
    h('p', { class: 'fa-doc-small' }, [
      bat.voltageV != null ? `Standby battery: ${bat.voltageV} V` : null,
      bat.alarmVoltageV != null ? `Alarm: ${bat.alarmVoltageV} V` : null,
      bat.batteryAh != null ? `${bat.batteryAh} Ah` : null,
      `Standby test: ${okText(bat.standbyOk)}`, `Alarm test: ${okText(bat.alarmOk)}`,
      bat.notes || null,
    ].filter(Boolean).join(' · ') || '—'),
    h('h2', null, `Device verification (${sum.total})`),
    (r.devices || []).length ? h('table', null,
      h('thead', null, h('tr', null, ['#', 'Type', 'Location', 'Zone', 'Addr', ...DEVICE_CHECKS.map((c) => c.label), 'Result'].map((x) => h('th', null, x)))),
      h('tbody', null, (r.devices || []).map((d, i) => h('tr', null,
        h('td', null, i + 1),
        h('td', null, deviceTypeLabel(d.type)),
        h('td', null, d.location || '—'),
        h('td', null, d.zone || '—'),
        h('td', null, d.address || '—'),
        ...DEVICE_CHECKS.map((c) => h('td', { class: 'fa-c' }, okText(d.checks?.[c.id]))),
        h('td', null, deviceResult(d)))))) : h('p', null, 'No devices recorded.'),
    r.notes ? [h('h2', null, 'Notes'), h('p', null, r.notes)] : null,
    h('div', { class: 'fa-sign' },
      h('div', null, h('div', { class: 'fa-sign-line' }), h('div', { class: 'fa-doc-small' }, `Verified by: ${r.verifierName || ''}`)),
      h('div', null, h('div', { class: 'fa-sign-line' }), h('div', { class: 'fa-doc-small' }, `Date: ${r.date ? ui.fmtDate(r.date) : ''}`))),
    h('p', { class: 'fa-doc-foot' }, 'This record documents the verification performed to CAN/ULC S537. It records observed conditions; it is not a substitute for the full S537 report where one is required by the authority having jurisdiction.')));

  document.body.append(node);
  document.body.classList.add('fa-printing');
  const done = () => { node.remove(); document.body.classList.remove('fa-printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 800); }, 60);
}
