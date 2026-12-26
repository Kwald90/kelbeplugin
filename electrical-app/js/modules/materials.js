// Material requests (#/materials): anyone on the crew asks for material during the day ("need 50
// two-hole clamps", "3/4 EMT x 20 sticks") from the price book or as free text, with a quantity
// and a job. It works offline (an ordinary synced collection). The waiting requests go to the
// office once a day at the company's time (the server worker, services/materials.js) or straight
// away with "Send now", as one list grouped by job: in the bell, by email and on this page.
// The office marks them ordered or fulfilled, takes them from stock (a stock move onto the job),
// rolls them into a purchase list or a purchase order (modules/purchasing.js), and sees what is
// already in the vans. Crew never see prices.
// Release 1 (docs/releases/r1-get-paid.md 3.5, 6.6): requests for a warranty, callback or unbilled job
// are own use by default (the office can tag any request own use, with a reason), which feeds the RST
// self-assessment view; "Receive a delivery" records what arrived against purchase orders, with
// quantities only (the server's receiving route).
//
// Flow (docs/ux/flow-guide.md): asking is as quick as ordering a ride. The crew screen opens on one
// field ("What do you need?") under the title; the price book suggests as you type, and the quantity,
// job, note and urgent rows appear once there is something to ask for; "Add request" is the action
// bar. The office screen is a list: segments by stage, search, one inset group per job, a row per
// request (swipe to mark ordered or fulfilled, tap for its sheet), and the stage's one bulk action
// at the bottom (Create purchase order, Mark ordered, Mark fulfilled), the rest under "More".
import { STATUS_LABEL, requestSettings, nextSendAt, fmtSendAt, groupByJob, purchaseList, stockByLocation, stockHint, matchItems, requestName, qtyText } from '../lib/materials.js';
import { switchOn } from '../lib/modules.js';
import { ownUseJob, OWN_USE_REASONS, OWN_USE_REASON_LABEL } from '../lib/rst.js';
import { applyMove } from './inventory.js';
import { canPurchase, purchaseOrderSheet, requestOrders, receiveSheet, ensureStyles } from './purchasing.js';
import { uid } from '../store.js';
import { jobFocus, onJobFocus, rankJobs, focusFilter } from '../lib/job-focus.js';
import { focusNote } from '../lib/job-focus-ui.js';
import { noteUse, topUsed, usageScores } from '../lib/usage-rank.js';

const TABS = [
  { id: 'requested', label: 'Waiting' }, { id: 'sent', label: 'To order' },
  { id: 'ordered', label: 'Ordered' }, { id: 'done', label: 'Done' },
];
const ACTIVE_JOB = new Set(['scheduled', 'in-progress', 'on-hold']);
const statusOf = (r) => r.status || 'requested';
const inTab = (tab, r) => (tab === 'done' ? ['fulfilled', 'cancelled'].includes(statusOf(r)) : statusOf(r) === tab);
const STATUS_TONE = { requested: 'warning', sent: 'info', ordered: 'info', fulfilled: 'success', cancelled: 'neutral' };
const jobText = (j) => (j ? [j.number, j.title].filter(Boolean).join(' · ') : 'No job (shop)');

/** A form control drawn as an inset grouped row: tile, title (and subtitle), then the control. */
function formRow(ui, { icon, tone = 'gray', title, subtitle, control, tag = 'div', className }) {
  const { h } = ui;
  return h('div', { class: ['ios-row-wrap', className], role: 'listitem' },
    h(tag, { class: 'ios-row mr-form-row' },
      icon ? h('span', { class: ['ios-tile', `tone-${tone}`], 'aria-hidden': 'true' }, ui.icon(icon, 18)) : null,
      h('span', { class: 'ios-row-body' },
        title || subtitle ? h('span', { class: 'ios-row-text' }, title ? h('span', { class: 'ios-row-title' }, title) : null, subtitle ? h('span', { class: 'ios-row-sub' }, subtitle) : null) : null,
        control)));
}

export default {
  id: 'materials',
  title: 'Material requests',
  icon: 'truck',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    const { store, ui, auth, app } = ctx;
    const { h } = ui;
    ensureStyles();
    const me = auth.current();
    const manager = auth.isManager();
    // Office and managers with money permissions see costs; the crew never do.
    const money = auth.seesMoney?.() ?? (auth.can('invoices') || auth.can('estimates'));
    const stock = () => switchOn(store.settings(), 'inventory') && auth.can('inventory');
    // Purchase orders: office roles with Purchasing on and in the plan (never foremen or crew).
    const purchasing = () => canPurchase(ctx);
    let tab = ctx.query.batch ? 'sent' : 'requested';
    let batch = ctx.query.batch || null;
    const selected = new Set();
    let selecting = false;
    let lastBatch = null;
    let q = '';

    const items = () => new Map(store.list('items').map((i) => [i.id, i]));
    const jobs = () => store.list('jobs');
    const employees = () => new Map(store.list('employees').map((e) => [e.id, e]));
    const mine = (r) => r.employeeId && r.employeeId === me.id;

    // ---- the request composer (everyone) ---------------------------------------------------
    let picked = null; // a price-book item
    // "Working on" a job (lib/job-focus.js): requests default to it and the lists open on it.
    const focus = () => jobFocus(store, auth);
    let jobFilter = ctx.query.jobId || focus();
    const activeJobs = () => rankJobs(jobs().filter((j) => ACTIVE_JOB.has(j.status) || j.id === focus()).sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true })), { focus: focus() });
    const defaultJob = () => {
      if (ctx.query.jobId) return ctx.query.jobId;
      if (focus()) return focus();
      const clocked = store.list('timeEntries', (t) => t.employeeId === me.id && !t.clockOut)[0];
      if (clocked?.jobId) return clocked.jobId;
      const today = store.list('schedule', (s) => s.employeeId === me.id && s.date === ui.today())[0];
      if (today?.jobId) return today.jobId;
      return activeJobs().find((j) => (j.crewIds || []).includes(me.id))?.id || '';
    };
    const what = h('input', { type: 'search', class: 'search-field-input mr-what-input', name: 'what', placeholder: 'What do you need?', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'next', 'aria-label': 'What do you need' });
    const whatClear = h('button', { type: 'button', class: 'search-field-clear', 'aria-label': 'Clear', hidden: true, onClick: () => { what.value = ''; picked = null; onWhat(); what.focus(); } }, ui.icon('x', 14));
    const whatField = h('label', { class: 'search-field mr-what' }, ui.icon('search', 20), what, whatClear);
    const qty = h('input', { class: 'mr-qty-input num', name: 'qty', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: '1', 'aria-label': 'Quantity' });
    const unit = h('input', { class: 'mr-unit-input', name: 'unit', placeholder: 'ea', value: '', autocomplete: 'off', 'aria-label': 'Unit' });
    const step = (d) => { const n = Math.max(0, (Number(qty.value) || 0) + d); qty.value = String(Math.round(n * 100) / 100); ui.haptic('selection'); };
    const stepper = h('span', { class: 'mr-stepper' },
      h('button', { type: 'button', class: 'mr-step', 'aria-label': 'One less', onClick: () => step(-1) }, ui.icon('minus', 18)),
      qty,
      h('button', { type: 'button', class: 'mr-step', 'aria-label': 'One more', onClick: () => step(1) }, ui.icon('plus', 18)),
      unit);
    // The job: a row that opens a searchable picker; the select carries the value (and stays fillable).
    const jobSel = h('select', { class: 'mr-job-select', name: 'jobId', 'aria-label': 'Job', tabindex: '-1' });
    const jobValue = h('span', { class: 'ios-row-value mr-job-value' });
    const showJob = () => { jobValue.textContent = jobText(jobSel.value ? store.get('jobs', jobSel.value) : null); };
    jobSel.addEventListener('change', showJob);
    const pickJob = () => {
      const all = activeJobs();
      const cur = jobSel.value;
      const list = h('div');
      const paint = (text = '') => {
        const n = text.trim().toLowerCase();
        const rows = all.filter((j) => !n || `${jobText(j)} ${j.address || ''}`.toLowerCase().includes(n));
        ui.clear(list).append(ui.listGroup({},
          !n ? ui.listRow({ icon: 'home', tone: 'gray', title: 'No job (shop)', subtitle: 'Stock for the shop or a van', chevron: false, accessory: cur === '' ? ui.icon('check', 18) : null, onClick: () => done('') }) : null,
          rows.map((j) => ui.listRow({ icon: 'briefcase', tone: 'orange', title: jobText(j), subtitle: j.address || null, chevron: false, accessory: cur === j.id ? ui.icon('check', 18) : null, onClick: () => done(j.id) })),
          !rows.length ? ui.listRow({ title: 'No open job matches', subtitle: 'Try a job number, name or street' }) : null));
      };
      const done = (id) => { jobSel.value = id; showJob(); sheet.close(); };
      paint();
      const sheet = ui.openSheet({
        title: 'Which job?', detent: all.length > 6 ? 'large' : undefined,
        body: h('div', { class: 'stack' }, all.length > 6 ? ui.searchField({ placeholder: 'Find a job', onInput: paint }) : null, list),
        initialFocus: all.length > 6 ? 'input[type=search]' : null,
      });
    };
    const urgent = h('input', { type: 'checkbox', class: 'switch', name: 'urgent', 'aria-label': 'Urgent' });
    const note = h('input', { class: 'mr-note-input', name: 'note', placeholder: 'Note: brand, length, where to drop it', autocomplete: 'off', 'aria-label': 'Note' });
    const picks = h('div', { class: 'mr-picks', 'aria-label': 'From the price book' });
    const details = h('div', { class: 'mr-details', hidden: true },
      h('section', { class: 'ios-group', 'aria-label': 'Request details' },
        h('div', { class: 'ios-list', role: 'list' },
          formRow(ui, { icon: 'box', tone: 'teal', title: 'Qty', control: stepper, className: 'mr-qty-row' }),
          h('div', { class: 'ios-row-wrap', role: 'listitem' },
            h('button', { type: 'button', class: 'ios-row is-link mr-job-row', onClick: pickJob },
              h('span', { class: ['ios-tile', 'tone-orange'], 'aria-hidden': 'true' }, ui.icon('briefcase', 18)),
              h('span', { class: 'ios-row-body' }, h('span', { class: 'ios-row-text' }, h('span', { class: 'ios-row-title' }, 'Job')), jobValue,
                h('span', { class: 'ios-row-chev', 'aria-hidden': 'true' }, ui.icon('chevron-right', 18)))),
            jobSel),
          formRow(ui, { icon: 'pen', tone: 'gray', control: note, className: 'mr-note-row' }),
          formRow(ui, { icon: 'alert', tone: 'red', title: 'Urgent', subtitle: 'Flag it for the office', control: urgent, tag: 'label' }))));
    const fillJobs = () => {
      const keep = jobSel.value || defaultJob();
      const list = activeJobs();
      ui.clear(jobSel).append(h('option', { value: '' }, 'No job (shop)'), ...list.map((j) => h('option', { value: j.id, selected: j.id === keep }, jobText(j))));
      // A job that is no longer active stays picked rather than silently becoming "shop".
      if (keep && !list.some((j) => j.id === keep) && store.get('jobs', keep)) jobSel.append(h('option', { value: keep, selected: true }, jobText(store.get('jobs', keep))));
      showJob();
    };
    const drawPicks = () => {
      ui.clear(picks);
      const all = store.list('items');
      const typed = what.value.trim();
      // Nothing typed yet: the items this person asks for most, one tap away.
      const list = typed
        ? matchItems(what.value, all, 6, usageScores('materials.items'))
        : topUsed('materials.items', 6).map((id) => all.find((i) => i.id === id)).filter(Boolean);
      if (picked && !list.some((i) => i.id === picked.id)) list.unshift(picked);
      if (!list.length) return;
      picks.append(ui.listGroup({ header: typed ? 'From the price book' : 'You often ask for', className: 'mr-picks-group' }, list.map((it) => {
        const on = picked?.id === it.id;
        const row = ui.listRow({ icon: on ? 'check' : 'box', tone: on ? 'amber' : 'gray', title: it.name, subtitle: [it.sku, it.unit ? `per ${it.unit}` : null].filter(Boolean).join(' · ') || null, chevron: false,
          onClick: () => {
            picked = on ? null : it;
            if (picked) { what.value = it.name; if (!unit.value || unit.dataset.auto) { unit.value = it.unit || 'ea'; unit.dataset.auto = '1'; } ui.haptic('selection'); }
            onWhat(true);
          } });
        const btn = row.querySelector('.ios-row');
        btn.classList.add('mr-pick');
        btn.dataset.item = it.id;
        btn.setAttribute('aria-pressed', String(on));
        return row;
      })));
    };
    let addBtn = null;
    const onWhat = (keepPick = false) => {
      if (!keepPick && picked && what.value !== picked.name) picked = null;
      whatClear.hidden = !what.value;
      if (addBtn) addBtn.disabled = !what.value.trim();
      details.hidden = !what.value.trim() && !picked;
      drawPicks();
    };
    what.addEventListener('input', () => onWhat());
    what.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (what.value.trim()) qty.focus(); } });
    unit.addEventListener('input', () => { delete unit.dataset.auto; });
    let composerSheet = null;
    const add = () => {
      const text = what.value.trim();
      const n = Number(qty.value);
      if (!text) { ui.toast('Say what you need', 'error'); what.focus(); return; }
      if (!(n > 0)) { ui.toast('Enter how many', 'error'); qty.focus(); return; }
      if (auth.synced && !me.id && !manager) { ui.toast('Your account is not linked to an employee record. Ask the office.', 'error', 4000); return; }
      const job = jobSel.value ? store.get('jobs', jobSel.value) : null;
      const rec = store.add('materialRequests', {
        jobId: jobSel.value || null, itemId: picked?.id || null, description: picked ? picked.name : text, qty: n, unit: unit.value.trim() || picked?.unit || 'ea',
        note: note.value.trim(), urgent: urgent.checked, employeeId: me.id || null, status: 'requested',
        // Material for warranty, callback or unbilled work is the company's own use (RST self-assessed).
        ...(ownUseJob(job) ? { use: 'own-use', ownUseReason: ['warranty', 'callback'].includes(job.kind) ? 'warranty' : 'no-charge' } : {}),
      });
      if (picked) noteUse('materials.items', picked.id);
      const rs = requestSettings(store.settings());
      ui.toast(rec.urgent ? 'Added as urgent. Tap Send now if it can’t wait.' : `Added. It goes to the office at ${fmtSendAt(rs.sendAt)}.`, 'success', 3200);
      what.value = ''; qty.value = '1'; unit.value = ''; note.value = ''; urgent.checked = false; picked = null;
      onWhat();
      if (composerSheet) { composerSheet.close(); return; }
      what.focus({ preventScroll: true });
    };
    const composer = h('form', { class: 'mr-composer', onSubmit: (e) => { e.preventDefault(); add(); } },
      manager ? whatField : null, picks, details, h('button', { type: 'submit', hidden: true }));
    const openComposer = () => {
      if (composerSheet) return;
      composerSheet = ui.openSheet({
        title: 'Request material', detent: 'large', body: composer, initialFocus: 'input[name=what]',
        actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => composerSheet?.close() }), h('span', { class: 'grow' }), ui.button('Add request', { variant: 'primary', icon: 'plus', onClick: add })],
        onClose: () => { composerSheet = null; },
      });
    };

    // ---- send now --------------------------------------------------------------------------
    const sendNow = async (btn) => {
      const waiting = store.count('materialRequests', (r) => statusOf(r) === 'requested');
      if (!waiting) { ui.toast('Nothing is waiting to send'); return; }
      if (btn) btn.disabled = true;
      try {
        if (app?.sync && auth.synced) {
          await app.sync.syncNow();
          if (app.sync.status().waiting) throw new Error('Some requests have not reached the server yet. Check your connection and try again.');
          const r = await app.api.post('/api/v1/material-requests/send', {});
          await app.sync.syncNow().catch(() => {});
          ui.toast(r.count ? `Sent ${r.count} request${r.count === 1 ? '' : 's'} for ${r.jobs} job${r.jobs === 1 ? '' : 's'} to the office${r.emailed ? ' (and by email)' : ''}` : 'Nothing was waiting on the server', 'success', 4000);
          lastBatch = r.count ? { at: new Date().toISOString(), count: r.count } : lastBatch;
        } else {
          // The demo has no server: mark them sent on this device.
          const id = uid(), at = new Date().toISOString();
          for (const r of store.list('materialRequests', (x) => statusOf(x) === 'requested')) store.update('materialRequests', r.id, { status: 'sent', sentAt: at, batchId: id }, { silent: true });
          ui.toast(`Demo: ${waiting} request${waiting === 1 ? '' : 's'} marked sent. Signed in, the office gets them in the bell and by email.`, 'success', 4500);
        }
      } catch (e) {
        ui.toast(e.message || 'Could not send. Try again when you have a connection.', 'error', 4500);
      } finally { if (btn) btn.disabled = false; }
      draw();
    };

    // ---- office actions ---------------------------------------------------------------------
    const set = (r, patch, summary) => store.update('materialRequests', r.id, { ...patch, handledBy: me.id || null }, { summary });
    const markOrdered = (list) => { const at = new Date().toISOString(); for (const r of list) set(r, { status: 'ordered', orderedAt: at }, `ordered ${requestName(r, items())}`); ui.toast(`${list.length} marked ordered`, 'success'); };
    const markFulfilled = (list) => { const at = new Date().toISOString(); for (const r of list) set(r, { status: 'fulfilled', fulfilledAt: at }, `fulfilled ${requestName(r, items())}`); ui.toast(`${list.length} marked fulfilled`, 'success'); };
    const fromStock = (r) => {
      const it = store.get('items', r.itemId);
      const locs = store.list('locations').sort((a, b) => a.name.localeCompare(b.name));
      const where = stockByLocation(it, locs);
      if (!it || !locs.length) { ui.toast('Pick a price-book item and add a location first', 'error'); return; }
      ui.formSheet({
        title: `From stock: ${it.name}`, submitLabel: 'Take from stock',
        fields: [
          { label: 'From', name: 'fromLocationId', type: 'select', value: where[0]?.locationId || locs[0].id, options: locs.map((l) => ({ value: l.id, label: `${l.name} (${Number(it.stock?.[l.id]) || 0} ${it.unit || ''})` })), span: true },
          { label: 'Quantity', name: 'qty', type: 'number', step: 'any', min: '0', value: r.qty, required: true },
        ],
        onSubmit: (v) => {
          const res = applyMove(store, { type: 'use', itemId: it.id, fromLocationId: v.fromLocationId, qty: v.qty, jobId: r.jobId, date: ui.today(), note: `Material request: ${qtyText(r)} ${requestName(r, items())}`,
            use: r.use === 'own-use' ? 'own-use' : 'job', ownUseReason: r.use === 'own-use' ? r.ownUseReason || 'other' : null, costCodeId: r.costCodeId || null });
          if (res.error) { ui.toast(res.error, 'error'); return false; }
          set(r, { status: 'fulfilled', fulfilledAt: new Date().toISOString(), stockMoveId: res.move.id, fromLocationId: v.fromLocationId }, `from stock ${it.name}`);
          ui.toast(res.warning || `Taken from ${store.get('locations', v.fromLocationId)?.name} onto the job`, res.warning ? 'info' : 'success', 3500);
        },
      });
    };
    // Own use (3.5): material the company uses itself (warranty, no charge, shop, truck, tools) is not
    // resold, so its RST is self-assessed (Job costing → RST).
    const setUse = (r) => ui.formSheet({
      title: `Own use: ${requestName(r, items())}`, submitLabel: 'Save',
      fields: [{ label: 'Use', name: 'use', type: 'select', value: r.use === 'own-use' ? r.ownUseReason || 'other' : '', span: true,
        options: [{ value: '', label: 'Billed to the job (resale)' }, ...OWN_USE_REASONS.map((x) => ({ value: x, label: `Own use: ${OWN_USE_REASON_LABEL[x]}` }))] }],
      onSubmit: (v) => { set(r, v.use ? { use: 'own-use', ownUseReason: v.use } : { use: 'job', ownUseReason: null }, v.use ? `own use (${v.use})` : 'billed to the job'); },
    });
    const setCost = async (r) => {
      const v = await ui.promptDialog(`Cost per ${r.unit || 'unit'} for ${requestName(r, items())}`, { title: 'Set cost', value: r.costCents != null ? ui.centsToInput(r.costCents) : '' });
      if (v == null) return;
      set(r, { costCents: v.trim() === '' ? null : ui.parseMoney(v) }, 'cost');
    };
    const cancelRequest = async (r) => {
      if (!(await ui.confirmDialog(`Cancel ${qtyText(r)} ${requestName(r, items())}?`, { okLabel: 'Cancel request', title: 'Cancel request' }))) return false;
      store.update('materialRequests', r.id, { status: 'cancelled', cancelledAt: new Date().toISOString() });
      ui.toast('Request cancelled');
      return true;
    };
    const openPurchaseList = (list) => {
      const rows = purchaseList(list, { items: items(), jobs: jobs() });
      const text = rows.map((x) => `${qtyText(x)}  ${x.description}  (${x.jobs.join(', ')})`).join('\n');
      const csv = [['Qty', 'Unit', 'Item', 'Jobs', ...(money ? ['Cost each'] : [])].join(','),
        ...rows.map((x) => [x.qty, x.unit, `"${x.description.replace(/"/g, '""')}"`, `"${x.jobs.join(' ')}"`, ...(money ? [x.costCents != null ? ui.centsToInput(x.costCents) : ''] : [])].join(','))].join('\n');
      const sheet = ui.openSheet({
        title: 'Purchase list', subtitle: `${rows.length} line${rows.length === 1 ? '' : 's'}, the same items added up across jobs`, detent: 'large',
        body: ui.listGroup({ footer: 'Copy it into an email or your supplier’s order form.', className: 'mr-purchase-list' }, rows.map((x) => ui.listRow({
          title: x.description, subtitle: [x.jobs.join(', '), money && x.costCents != null ? `${ui.fmtMoney(x.costCents)} each` : null].filter(Boolean).join(' · ') || null,
          value: qtyText(x), multiline: true,
        }))),
        actions: [
          ui.button('Copy', { icon: 'copy', onClick: async () => { try { await navigator.clipboard.writeText(text); ui.toast('Copied', 'success'); } catch { ui.toast('Copying is blocked here; use the CSV', 'error'); } } }),
          ui.button('CSV', { icon: 'download', onClick: () => { ui.download(`purchase-list-${ui.today()}.csv`, csv, 'text/csv'); store.log('export', 'Material purchase list', 'materialRequests'); } }),
          h('span', { class: 'grow' }),
          list.some((r) => statusOf(r) === 'sent') ? ui.button('Mark these ordered', { variant: 'primary', icon: 'check', onClick: () => { markOrdered(list.filter((r) => statusOf(r) === 'sent')); sheet.close(); } }) : null,
        ].filter(Boolean),
      });
    };

    /** Everything about one request, and what can be done with it (every swipe action is here too). */
    const detailSheet = (r0) => {
      const r = store.get('materialRequests', r0.id) || r0;
      const it = r.itemId ? items().get(r.itemId) : null;
      const job = r.jobId ? store.get('jobs', r.jobId) : null;
      const st = statusOf(r);
      const office = manager;
      const orders = purchasing() ? requestOrders(store) : null;
      const hint = office && stock() && it ? stockHint(it, store.list('locations')) : null;
      const open = ['requested', 'sent', 'ordered'].includes(st);
      const act = (fn) => () => { sheet.close(); fn(); };
      const sheet = ui.openSheet({
        title: `${qtyText(r)} ${requestName(r, items())}`, subtitle: STATUS_LABEL[st],
        body: h('div', { class: 'stack mr-detail', dataset: { request: r.id } },
          ui.listGroup({},
            ui.listRow({ icon: 'briefcase', tone: 'orange', title: job ? jobText(job) : 'No job (shop)', subtitle: job?.address || null, href: job ? `#/jobs/${job.id}` : null }),
            ui.listRow({ icon: 'user', tone: 'purple', title: 'Asked by', value: employees().get(r.employeeId)?.name || '—' }),
            ui.listRow({ icon: 'clock', tone: 'gray', title: 'Asked', value: ui.fmtDateTime(r.createdAt) }),
            r.note ? ui.listRow({ icon: 'pen', tone: 'gray', title: r.note, subtitle: 'Note', multiline: true }) : null,
            r.urgent ? ui.listRow({ icon: 'alert', tone: 'red', title: 'Urgent' }) : null,
            orders?.get(r.id) ? ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Purchase order', value: orders.get(r.id) }) : null,
            hint ? ui.listRow({ icon: 'box', tone: 'green', title: hint, subtitle: 'In stock', multiline: true }) : null,
            office && money && it?.costCents != null ? ui.listRow({ icon: 'dollar', tone: 'green', title: 'Cost each', value: ui.fmtMoney(it.costCents) }) : null),
          office && st !== 'cancelled' ? ui.listGroup({ header: 'Actions' },
            st === 'requested' || st === 'sent' ? ui.listRow({ icon: 'check', tone: 'blue', title: 'Mark ordered', onClick: act(() => markOrdered([r])) }) : null,
            open ? ui.listRow({ icon: 'check', tone: 'green', title: 'Mark fulfilled', onClick: act(() => markFulfilled([r])) }) : null,
            open && stock() && it ? ui.listRow({ icon: 'box', tone: 'teal', title: 'Take from stock', onClick: act(() => fromStock(r)) }) : null,
            money && !it ? ui.listRow({ icon: 'dollar', tone: 'green', title: 'Cost', value: r.costCents != null ? ui.fmtMoney(r.costCents) : 'Set', onClick: act(() => setCost(r)) }) : null,
            ui.listRow({ icon: 'receipt', tone: 'gray', title: 'Use', value: r.use === 'own-use' ? `Own use: ${OWN_USE_REASON_LABEL[r.ownUseReason] || 'other'}` : 'Billed to the job', onClick: act(() => setUse(r)) })) : null,
          !office && st === 'requested' && mine(r) ? ui.listGroup({ className: 'mr-danger' }, ui.listRow({ title: 'Cancel request', danger: true, onClick: async () => { if (await cancelRequest(r)) sheet.close(); } })) : null),
      });
    };

    // ---- drawing ------------------------------------------------------------------------------
    const host = h('div', { class: 'mr-list' });
    const statusHost = h('div');
    const barHost = h('div');
    const drawSchedule = () => {
      const rs = requestSettings(store.settings());
      const next = nextSendAt(new Date(), rs);
      const waiting = store.count('materialRequests', (r) => statusOf(r) === 'requested');
      const when = next.at.toLocaleString('en-CA', { timeZone: rs.timeZone, weekday: next.day === new Date().toLocaleDateString('en-CA', { timeZone: rs.timeZone }) ? undefined : 'short', hour: 'numeric', minute: '2-digit' });
      const zone = rs.timeZone.replace('America/', '').replace(/_/g, ' ');
      const btn = waiting ? ui.button(manager ? 'Send now' : 'Send now (urgent)', { variant: 'primary', icon: 'send', onClick: () => sendNow(btn) }) : null;
      ui.clear(statusHost).append(ui.statusCard({
        tone: waiting ? 'accent' : 'neutral', icon: 'clock', eyebrow: waiting ? 'Waiting to send' : 'Daily list', label: 'Daily send',
        title: waiting ? `${waiting} waiting to go to the office` : 'Nothing waiting',
        meta: `The list goes out at ${fmtSendAt(rs.sendAt)} (${zone} time). Next: ${when.replace(/\.$/, '')}.${lastBatch ? ` Last sent ${ui.fmtDateTime(lastBatch.at)} (${lastBatch.count}).` : ''}`,
        action: btn, dataset: { mrSchedule: String(waiting) },
      }));
    };

    const row = (r, { office, orders }) => {
      const it = r.itemId ? items().get(r.itemId) : null;
      const who = employees().get(r.employeeId)?.name;
      const job = r.jobId ? store.get('jobs', r.jobId) : null;
      const hint = office && stock() && it ? stockHint(it, store.list('locations')) : null;
      const st = statusOf(r);
      const open = ['requested', 'sent', 'ordered'].includes(st);
      const picking = selecting && office;
      const on = selected.has(r.id);
      const name = `${qtyText(r)} ${requestName(r, items())}`;
      const meta = [office ? who : job?.number || (r.jobId ? null : 'Shop'), r.note ? `“${r.note}”` : null, ui.fmtDateTime(r.createdAt), orders?.get(r.id) ? `on ${orders.get(r.id)}` : null].filter(Boolean).join(' · ');
      const swipe = office
        ? [st === 'requested' || st === 'sent' ? { label: 'Ordered', icon: 'check', tone: 'info', onClick: () => markOrdered([r]) } : null,
          open ? { label: 'Fulfilled', icon: 'check', tone: 'success', onClick: () => markFulfilled([r]) } : null,
          open && stock() && it ? { label: 'Stock', icon: 'box', tone: 'neutral', ariaLabel: `Take from stock: ${name}`, onClick: () => fromStock(r) } : null]
        : [st === 'requested' && mine(r) ? { label: 'Cancel', icon: 'x', tone: 'danger', onClick: () => cancelRequest(r) } : null];
      const el = ui.listRow({
        leading: picking ? h('span', { class: ['mr-check', on ? 'on' : null], 'aria-hidden': 'true' }, on ? ui.icon('check', 16) : null) : null,
        icon: 'truck', tone: r.urgent ? 'orange' : 'teal',
        title: name,
        subtitle: hint ? h('span', { class: 'mr-sub' }, h('span', null, meta), h('span', { class: 'mr-stock' }, hint)) : meta,
        multiline: Boolean(hint),
        // The crew's groups already say "Waiting to send"; the badge says where the rest are.
        badge: r.urgent && open ? ui.badge('Urgent', 'danger') : office ? (r.use === 'own-use' ? ui.badge('Own use', 'neutral') : null) : st === 'requested' ? null : ui.badge(STATUS_LABEL[st], STATUS_TONE[st]),
        label: picking ? `${on ? 'Selected' : 'Not selected'}: ${name}` : null,
        onClick: picking ? () => { if (on) selected.delete(r.id); else selected.add(r.id); ui.haptic('selection'); drawList(); } : () => detailSheet(r),
        chevron: !picking,
        swipe: picking ? [] : swipe,
      });
      el.classList.add('mr-row');
      el.dataset.request = r.id;
      if (picking) el.querySelector('.ios-row').setAttribute('aria-pressed', String(on));
      return el;
    };

    let current = [];
    const target = () => (selected.size ? current.filter((r) => selected.has(r.id)) : current);
    const createPo = () => purchaseOrderSheet(ctx, target(), { onDone: () => { selected.clear(); selecting = false; draw(); } });
    const moreSheet = () => {
      const list = target();
      const act = (fn) => () => { s.close(); fn(); };
      const s = ui.openSheet({
        title: selected.size ? `${list.length} selected` : `All ${list.length} in this list`,
        body: ui.listGroup({},
          tab !== 'ordered' ? ui.listRow({ icon: 'check', tone: 'blue', title: 'Mark ordered', onClick: act(() => { markOrdered(list); selected.clear(); }) }) : null,
          ui.listRow({ icon: 'check', tone: 'green', title: 'Mark fulfilled', onClick: act(() => { markFulfilled(list); selected.clear(); }) }),
          ui.listRow({ icon: 'list', tone: 'gray', title: 'Purchase list', subtitle: 'Added up across jobs, to copy or download', onClick: act(() => openPurchaseList(list)) }),
          purchasing() && ['requested', 'sent'].includes(tab) ? ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Create purchase order', onClick: act(createPo) }) : null),
      });
    };
    const drawBar = () => {
      ui.clear(barHost);
      if (!manager) {
        barHost.append(ui.actionBar({ label: 'Add request', icon: 'plus', onClick: add, dataset: { primary: 'add-request' } }));
        addBtn = barHost.querySelector('[data-primary=add-request]');
        if (addBtn) addBtn.disabled = !what.value.trim();
        return;
      }
      if (!current.length || tab === 'done') return;
      const more = { label: '', icon: 'more', title: 'More actions', onClick: moreSheet };
      const primary = purchasing() && ['requested', 'sent'].includes(tab)
        ? { label: 'Create purchase order', icon: 'file-text', onClick: createPo }
        : tab === 'ordered'
          ? { label: 'Mark fulfilled', icon: 'check', onClick: () => { markFulfilled(target()); selected.clear(); } }
          : { label: 'Mark ordered', icon: 'check', onClick: () => { markOrdered(target()); selected.clear(); } };
      barHost.append(ui.actionBar(primary, more));
    };

    const drawList = () => {
      ui.clear(host);
      const all = store.list('materialRequests', focusFilter(jobFilter));
      const fnote = focusNote(ctx, jobFilter, () => { jobFilter = ''; draw(); });
      if (fnote) host.append(fnote);
      if (!manager) {
        const own = all.filter((r) => mine(r) || !r.employeeId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 50);
        if (!own.length) {
          host.append(ui.empty({ icon: 'truck', compact: true, title: 'No requests yet', text: jobFilter ? 'No requests for this job yet. Type what you need above.' : 'Type what you need above. It goes to the office with everyone else’s at the end of the day.' }));
          return;
        }
        const groups = [
          { header: 'Waiting to send', rows: own.filter((r) => statusOf(r) === 'requested'), footer: 'Swipe a request left to cancel it before it goes.' },
          { header: 'With the office', rows: own.filter((r) => ['sent', 'ordered'].includes(statusOf(r))) },
          { header: 'Done', rows: own.filter((r) => ['fulfilled', 'cancelled'].includes(statusOf(r))) },
        ];
        for (const g of groups) if (g.rows.length) host.append(ui.listGroup({ header: g.header, footer: g.footer, className: 'mr-own' }, g.rows.map((r) => row(r, { office: false }))));
        return;
      }
      const n = q.trim().toLowerCase();
      const its = items();
      const people = employees();
      const matches = (r) => !n || [requestName(r, its), r.note, people.get(r.employeeId)?.name, jobText(r.jobId ? store.get('jobs', r.jobId) : null)].join(' ').toLowerCase().includes(n);
      current = all.filter((r) => inTab(tab, r) && (!batch || r.batchId === batch) && matches(r));
      for (const id of [...selected]) if (!current.some((r) => r.id === id)) selected.delete(id);
      if (batch) host.append(h('div', { class: 'focus-note', role: 'status' }, ui.icon('info', 16), h('span', { class: 'grow' }, `The list sent ${ui.fmtDateTime(current[0]?.sentAt)}.`),
        h('button', { type: 'button', class: 'btn sm ghost focus-note-all', onClick: () => { batch = null; draw(); } }, 'Show all')));
      if (!current.length) {
        host.append(ui.empty({ icon: 'truck', compact: true,
          title: n ? 'No requests match' : tab === 'requested' ? 'Nothing waiting' : tab === 'sent' ? 'Nothing to order' : tab === 'ordered' ? 'Nothing on order' : 'Nothing done yet',
          text: n ? 'Try an item, a job or a name.' : tab === 'requested' ? 'Requests from the crew collect here until the daily send.' : 'Requests move here as the office handles them.' }));
        drawBar(); drawTrailing();
        return;
      }
      if (tab !== 'done') {
        host.append(h('p', { class: 'ios-group-footer mr-scope', role: 'status' }, selecting
          ? (selected.size ? `${selected.size} selected. The action below uses them.` : 'Tap requests to pick them.')
          : `The action below uses all ${current.length} in this list. Tap Select to pick some.`));
      }
      const orders = purchasing() ? requestOrders(store) : null;
      for (const g of groupByJob(current, jobs())) {
        const grp = ui.listGroup({
          header: g.label, footer: g.address || null, className: 'mr-job',
          action: g.jobId ? h('a', { class: 'mr-job-link', href: `#/jobs/${g.jobId}` }, 'Job') : null,
        }, g.requests.map((r) => row(r, { office: true, orders })));
        grp.dataset.job = g.jobId || '';
        host.append(grp);
      }
      drawBar(); drawTrailing();
    };

    // ---- the page --------------------------------------------------------------------------
    const trailing = h('span', { class: 'mr-trailing' });
    const drawTrailing = () => {
      if (!manager) return;
      h(ui.clear(trailing), null,
        (tab !== 'done' && current.length) || selecting ? ui.navButton({ text: selecting ? 'Done' : 'Select', label: selecting ? 'Done selecting' : 'Select requests', onClick: () => { selecting = !selecting; if (!selecting) selected.clear(); drawList(); } }) : null,
        ui.navButton({ icon: 'plus', label: 'Request material', onClick: openComposer }));
    };
    const segHost = h('div', { class: 'mr-seg-host' });
    const drawSeg = () => {
      const all = store.list('materialRequests', focusFilter(jobFilter));
      ui.clear(segHost).append(ui.segmented(TABS.map((t) => ({ id: t.id, label: t.label, count: all.filter((r) => inTab(t.id, r)).length || null })), tab,
        (t) => { tab = t; batch = null; selected.clear(); selecting = false; drawList(); }, { label: 'Which requests', className: 'mr-seg' }));
    };
    const draw = () => {
      fillJobs();
      drawSchedule();
      if (manager) drawSeg();
      drawList();
      drawBar();
    };
    const extras = ui.listGroup({ header: 'More', className: 'mr-more' },
      ui.listRow({ icon: 'box', tone: 'blue', title: 'Receive a delivery', subtitle: 'What arrived against a purchase order', onClick: () => receiveSheet(ctx, { jobId: ctx.query.jobId || focus() || null }) }),
      manager && purchasing() ? ui.listRow({ icon: 'file-text', tone: 'gray', title: 'Purchase orders', href: '#/purchasing/orders' }) : null,
      manager && stock() ? ui.listRow({ icon: 'box', tone: 'gray', title: 'Stock in the shop and vans', href: '#/inventory/stock' }) : null);

    if (manager) {
      root.append(ui.page({
        title: 'Material requests', subtitle: 'What the crew need, grouped by job', className: 'is-reading mr-page',
        trailing: [trailing],
        search: ui.searchField({ placeholder: 'Items, jobs, people', label: 'Search requests', onInput: (v) => { q = v; drawList(); } }),
      }, statusHost, segHost, host, extras, barHost));
    } else {
      root.append(ui.page({
        title: 'Material', subtitle: 'Ask for it here. The office gets one list a day.', className: 'is-reading mr-page mr-crew',
        search: whatField,
      }, composer, statusHost, host, extras, barHost));
    }
    onWhat();
    draw();
    if (ctx.query.new) {
      if (manager) setTimeout(openComposer, 50);
      else setTimeout(() => what.focus(), 50);
    }
    if (manager && auth.synced && app?.api) {
      app.api.get('/api/v1/material-requests/schedule').then((r) => { if (r.lastBatch) { lastBatch = { at: r.lastBatch.at, count: r.lastBatch.count }; drawSchedule(); } }).catch(() => { /* offline: the local schedule stands */ });
    }
    // Redraw on changes, but not under an open sheet or while typing in the form.
    let t = null;
    const off = store.on('*', (e) => {
      if (!['materialRequests', 'items', 'jobs', 'locations', 'settings', 'purchaseOrders'].includes(e.coll)) return;
      clearTimeout(t);
      t = setTimeout(() => { if (!document.querySelector('.sheet, .dialog')) draw(); }, 120);
    });
    const tick = setInterval(drawSchedule, 60_000);
    const offFocus = onJobFocus((id) => { jobFilter = id; fillJobs(); jobSel.value = id || defaultJob(); showJob(); draw(); });
    return () => { off(); offFocus(); clearTimeout(t); clearInterval(tick); };
  },
};
