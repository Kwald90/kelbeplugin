// Settings, like iOS Settings: a searchable list of grouped rows (#/settings) that drill into one
// screen per topic (#/settings/<section>): company, sales tax, rates, numbering, modules, sales
// pipeline, customer messages, code book and units, material requests, box placement, panel
// schedules, circuit names, drawing gestures, appearance, the + wheel, data and backup, about.
// Each screen saves with the one big button at the bottom, or as you go for switches and pickers.
// Old links (#/settings?section=modules, Quick find's &find=<switch>) still land on Modules.
import { BRAND } from '../brand.js';
import { isBackupTag } from '../store.js';
import { getUnits, setUnits, parseLength, fmtLength } from '../lib/units.js';
import { PROVINCES, TREATMENTS, treatmentsFor, treatmentHint, taxSetup, newDocTax, describeTaxes, ratesOn, provinceName, isGstHstNumber } from '../lib/tax.js';
import { adoptionFor, CODE_BOOKS } from '../lib/cec/provinces.js';
import { placementSettings } from '../lib/placement-rules.js';
import { logoField } from './onboarding.js';
import { gesturePanel } from '../canvas/gestures.js';
import { SWITCHES, SWITCH_GROUPS, SWITCH_BY_ID, PRESETS, switchOn, nextModules, presetModules, presetOf } from '../lib/modules.js';
import { BILLING_MODES } from '../lib/tm.js';
import { requestSettings, fmtSendAt, nextSendAt, PROVINCE_TZ, validTimeZone } from '../lib/materials.js';
import { commsSettings, cleanUrl } from '../lib/customer-comms.js';
import { FEATURE_PLAN, hasFeature } from '../plans.js';
import { session, savePref } from '../session.js';
import { panelPrintSettings } from './panels.js';
import { panelCircuitNames } from '../lib/panel-templates.js';
import { renderWheelEditor } from '../lib/wheel-editor.js';
import { MODULES } from './index.js';
import { pipelineStages, normalizeStages, openStages, newStageId, DEFAULT_STAGES } from '../lib/pipeline.js';
import { formGroup, switchRow, checkRow, infoNote } from '../lib/admin-ui.js';

export const APP_VERSION = '0.3.0';

const CURRENCIES = ['CAD', 'USD'];

const KIND_LABEL = { material: 'Materials', labour: 'Labour', other: 'Other' };
const THEME_LABEL = { light: 'Light', dark: 'Dark', system: 'Match device' };

export default {
  id: 'settings',
  title: 'Settings',
  icon: 'settings',
  group: 'admin',
  perm: 'settings',
  render(root, ctx) {
    const { store, ui } = ctx;
    const { h } = ui;
    const s = store.settings();
    const on = (m) => ctx.on?.(m) !== false;
    const provinceOptions = PROVINCES.map((p) => ({ value: p.code, label: p.name }));
    const form = (fields) => h('form', { onSubmit: (e) => e.preventDefault() }, ui.formGrid(fields), h('button', { type: 'submit', hidden: true }));
    let primaryFn = null; // the open screen's Save; the action bar calls it

    // ---------------------------------------------------------------- company
    function company() {
      const f = form([
        { label: 'Company name', name: 'name', value: s.company?.name, required: true, span: true },
        { label: 'Phone', name: 'phone', type: 'tel', value: s.company?.phone },
        { label: 'Email', name: 'email', type: 'email', value: s.company?.email },
        { label: 'Website', name: 'website', value: s.company?.website, placeholder: 'yourcompany.ca', hint: 'Printed on panel schedules and labels' },
        { label: 'Address', name: 'address', value: s.company?.address, span: true },
        { label: 'Province / territory', name: 'province', type: 'select', value: s.company?.province || 'ON', options: provinceOptions, hint: 'Sets code amendments, permit authority and sales tax' },
        { label: 'Contractor licence no.', name: 'licenceNo', value: s.company?.licenceNo, hint: 'e.g. ECRA/ESA licence in Ontario' },
        { label: 'GST/HST registration no.', name: 'gstHstNo', value: s.company?.gstHstNo, placeholder: '123456789 RT0001', hint: 'Printed on invoices' },
        { label: 'PST / RST no.', name: 'pstNo', value: s.company?.pstNo, hint: 'BC PST-1234-5678, SK vendor’s licence, MB RST number' },
      ]);
      primaryFn = () => {
        if (!f.reportValidity()) return;
        const v = ui.readForm(f);
        if (v.gstHstNo && !isGstHstNumber(v.gstHstNo)) ui.toast('That GST/HST number does not look like 123456789 RT0001. Saved anyway.', 'info', 4000);
        store.saveSettings({ company: { ...store.settings().company, ...v } });
        syncLegacyTax();
        ui.toast('Company details saved', 'success');
      };
      return {
        primary: { label: 'Save company', icon: 'save' },
        body: [
          formGroup(ui, { header: 'Details', footer: 'Shown on estimates, invoices and printouts.' }, f),
          formGroup(ui, { header: 'Logo', footer: 'A small copy prints on estimates and invoices. It saves as soon as you pick it.' }, logoField(ctx)),
        ],
      };
    }

    // ---------------------------------------------------------------- sales tax
    function syncLegacyTax() {
      // Older screens and records read a single taxPct; keep it equal to the combined default.
      store.saveSettings({ taxPct: newDocTax(store.settings()).taxPct });
    }
    function tax() {
      const host = h('div');
      const draw = () => {
        ui.clear(host);
        const cur = store.settings();
        const setup = taxSetup(cur);
        const custom = [0, 1, 2].map((i) => setup.custom[i] || { label: '', pct: '', applies: { material: true, labour: true, other: true } });
        const f = form([
          { label: 'Rates', name: 'mode', type: 'select', value: setup.mode, options: [{ value: 'province', label: `${provinceName(setup.province)} rates (recommended)` }, { value: 'custom', label: 'Custom rates' }] },
          setup.mode === 'province'
            ? { label: 'Default treatment', name: 'treatment', type: 'select', value: setup.treatment, options: treatmentsFor(setup.province).map((id) => ({ value: id, label: TREATMENTS[id].label })) }
            : h('div'),
        ]);
        const customRows = setup.mode === 'custom' ? h('div', { class: 'stack' },
          custom.map((c, i) => formGroup(ui, { header: `Tax ${i + 1}` }, h('div', { class: 'form-grid' },
            ui.field({ label: 'Name', name: `label${i}`, value: c.label, placeholder: i === 0 ? 'GST' : i === 1 ? 'PST' : '' }),
            ui.field({ label: 'Rate %', name: `pct${i}`, type: 'number', step: '0.001', min: 0, value: c.pct }),
            ...['material', 'labour', 'other'].map((k) => ui.field({ label: KIND_LABEL[k], name: `${k}${i}`, type: 'checkbox', value: c.applies?.[k] !== false }))))),
          h('p', { class: 'ios-group-footer adm-under' }, 'Up to three taxes. Tick the line types each one applies to.')) : null;
        const preview = newDocTax(cur);
        const today = ratesOn(setup.province);
        const hint = treatmentHint(setup.treatment, setup.province);
        const save = () => {
          const v = ui.readForm(f);
          const patch = { mode: v.mode, treatment: v.treatment || setup.treatment, custom: setup.custom };
          if (customRows) {
            const cv = ui.readForm(customRows);
            patch.custom = [0, 1, 2].map((i) => ({ id: `T${i + 1}`, label: (cv[`label${i}`] || '').trim(), pct: Number(cv[`pct${i}`]) || 0,
              applies: { material: !!cv[`material${i}`], labour: !!cv[`labour${i}`], other: !!cv[`other${i}`] } })).filter((c) => c.label && c.pct > 0);
          }
          store.saveSettings({ tax: patch });
          syncLegacyTax();
          ui.toast('Tax set-up saved. New estimates and invoices use it; existing ones keep theirs.', 'success', 3600);
          draw();
        };
        primaryFn = save;
        f.addEventListener('change', (e) => { if (e.target.name === 'mode') save(); });
        host.append(
          formGroup(ui, { header: 'For new estimates and invoices', footer: setup.mode === 'province' ? hint || null : null }, f),
          customRows,
          ui.listGroup({ header: 'Result', footer: setup.mode === 'province' ? `In force today in ${provinceName(setup.province)}: ${today.map((r) => `${r.label} ${r.pct}%`).join(' + ')}.` : null },
            ui.listRow({ icon: 'receipt', tone: 'green', title: 'New documents', subtitle: describeTaxes(preview.taxes), multiline: true })),
          h('div', { class: 'adm-note-wrap' }, infoNote(ui, 'Whether PST/RST applies to contracting work depends on the province, the job and the customer. Each estimate and invoice can change its treatment. Check with your accountant.')));
      };
      draw();
      return { primary: { label: 'Save tax set-up', icon: 'save' }, body: [host] };
    }

    // ---------------------------------------------------------------- rates and defaults
    function defaults() {
      const f = form([
        { label: 'Labour rate (per hour)', name: 'labourRateCents', type: 'money', value: s.labourRateCents, hint: 'Estimates, and time & material jobs' },
        { label: 'Material markup %', name: 'markupPct', type: 'number', step: '0.1', min: 0, value: s.markupPct, hint: 'Suggests sell prices; marks up material on T&M invoices' },
        { label: 'New jobs bill', name: 'defaultMode', type: 'select', value: s.billing?.defaultMode || 'fixed', options: BILLING_MODES.map((m) => ({ value: m.value, label: m.label })), hint: 'A client can have its own default' },
        { label: 'Travel rate (per hour)', name: 'travelRateCents', type: 'money', value: s.billing?.travelRateCents ?? null, hint: 'Blank: the labour rate' },
        { label: 'Currency', name: 'currency', type: 'select', value: s.currency || 'CAD', options: CURRENCIES },
      ]);
      const seesCosts = switchRow(ui, { title: 'Foremen see prices and costs', subtitle: 'Owners, admins and the office always do; electricians and apprentices never do. Includes the cost impact of drawing changes.', checked: s.foremanSeesCosts === true, dataset: { setting: 'foremanSeesCosts' } });
      primaryFn = () => {
        if (!f.reportValidity()) return;
        const v = ui.readForm(f);
        const travelRaw = f.querySelector('[name=travelRateCents]').value.trim();
        store.saveSettings({ labourRateCents: v.labourRateCents, markupPct: v.markupPct ?? 0, currency: v.currency, foremanSeesCosts: seesCosts.input.checked,
          billing: { ...(store.settings().billing || {}), defaultMode: v.defaultMode === 'tm' ? 'tm' : 'fixed', travelRateCents: travelRaw === '' ? null : v.travelRateCents } });
        ui.setCurrency(v.currency);
        ui.toast('Defaults saved', 'success');
      };
      return {
        primary: { label: 'Save defaults', icon: 'save' },
        body: [formGroup(ui, { header: 'Rates', footer: 'Applied to new estimates and invoices.' }, f), ui.listGroup({ header: 'Who sees money', footer: 'Saved with the button below.' }, seesCosts)],
      };
    }

    // ---------------------------------------------------------------- numbering
    function numbering() {
      const f = form([
        { label: 'Next job number', name: 'job', type: 'number', min: 1, step: 1, value: s.nextNumbers?.job, hint: 'J-####' },
        { label: 'Next estimate number', name: 'estimate', type: 'number', min: 1, step: 1, value: s.nextNumbers?.estimate, hint: 'E-####' },
        { label: 'Next invoice number', name: 'invoice', type: 'number', min: 1, step: 1, value: s.nextNumbers?.invoice, hint: 'INV-####' },
        { label: 'Next purchase order number', name: 'po', type: 'number', min: 1, step: 1, value: s.nextNumbers?.po ?? 5001, hint: 'PO-####' },
      ]);
      primaryFn = () => {
        if (!f.reportValidity()) return;
        const v = ui.readForm(f);
        const cur = store.settings().nextNumbers || {};
        // Keep every counter, including ones this form doesn't show (purchase orders came later), and
        // never move one back: a number handed out on another device while this form was open would
        // be handed out again (and QuickBooks refuses a duplicate document number).
        const next = { ...cur };
        for (const k of ['job', 'estimate', 'invoice', 'po']) {
          const want = Number(v[k]) || 0, have = Number(cur[k]) || 0;
          next[k] = Math.max(want, have) || (k === 'po' ? 5001 : undefined);
        }
        for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
        const lowered = ['job', 'estimate', 'invoice', 'po'].filter((k) => v[k] && Number(v[k]) < (Number(cur[k]) || 0));
        store.saveSettings({ nextNumbers: next });
        ui.toast(lowered.length ? 'Numbering saved. A counter can only go up: numbers below the next one may already be used.' : 'Numbering saved', lowered.length ? 'info' : 'success', lowered.length ? 6000 : undefined);
      };
      return { primary: { label: 'Save numbering', icon: 'save' }, body: [formGroup(ui, { header: 'Next numbers', footer: 'The next number each new document gets. A counter can only go up.' }, f)] };
    }

    // ---------------------------------------------------------------- modules (switches)
    const ent = ctx.auth?.synced ? session.me?.entitlements : null;
    const inPlan = (sw) => {
      if (!ent) return true;
      const ids = sw.id === 'pricebook' || sw.id === 'inventory' ? ['inventory'] : sw.modules;
      const overrides = Object.fromEntries(Object.keys(FEATURE_PLAN).map((f) => [f, ent.features.includes(f)]));
      return !ids.length || ids.some((m) => hasFeature(ent.plan, m, overrides));
    };
    const shownSwitches = () => SWITCHES.filter((sw) => !sw.hidden); // hidden switches (e.g. the AI assistant, off for now) aren't offered here
    function modules() {
      const host = h('div', { id: 'modules', class: 'settings-modules' });
      // Turning a module on or off redraws the whole app; come back to this screen afterwards.
      const keepPlace = () => history.replaceState(null, '', '#/settings/modules');
      const cur = store.settings();
      const preset = presetOf(cur);
      const shown = shownSwitches();
      const count = shown.filter((sw) => switchOn(cur, sw.id)).length;
      const apply = (id) => {
        keepPlace();
        store.saveSettings({ modules: presetModules(id) });
        ui.toast(`${PRESETS[id].label}: ${PRESETS[id].on.length} modules on. Nothing was deleted.`, 'success', 3600);
      };
      const toggle = (sw, value) => {
        keepPlace();
        store.saveSettings({ modules: nextModules(store.settings(), { [sw.id]: value }) });
        ui.toast(value ? `${sw.label} is on` : `${sw.label} is off. Its records are kept.`, 'success');
      };
      const presetRows = Object.entries(PRESETS).map(([id, p]) => {
        const row = checkRow(ui, { title: p.label, subtitle: p.desc, checked: preset === id, onClick: () => apply(id) });
        const btn = row.querySelector('.ios-row');
        btn.classList.add('mod-preset');
        btn.dataset.preset = id;
        return row;
      });
      host.append(
        ui.listGroup({ header: 'Start from', label: 'Presets',
          footer: `${count} of ${shown.length} on${preset === 'custom' ? ' · your own mix' : ''}. Jobs, the dashboard and Settings are always on. Turning a module off deletes nothing.` }, presetRows),
        ...SWITCH_GROUPS.map((g) => {
          const rows = shown.filter((sw) => sw.group === g.id).map((sw) => {
            const isOn = switchOn(cur, sw.id);
            const needs = sw.needs && !switchOn(cur, sw.needs) ? SWITCH_BY_ID[sw.needs]?.label : null;
            const row = switchRow(ui, { title: sw.label, subtitle: `${sw.desc}${needs ? ` Works with ${needs}.` : ''}`, checked: isOn, label: sw.label,
              badge: inPlan(sw) ? null : ui.badge('Not in your plan', 'neutral'), onChange: (v) => toggle(sw, v) });
            if (!isOn) row.classList.add('off');
            row.dataset.switch = sw.id;
            return row;
          });
          return rows.length ? ui.listGroup({ header: g.label }, rows) : null;
        }));
      // Quick find: #/settings?section=modules&find=<switch> scrolls to that switch.
      const find = ctx.query.find;
      if (find) {
        setTimeout(() => {
          const row = host.querySelector(`[data-switch="${CSS.escape(find)}"]`);
          if (!row) return;
          row.scrollIntoView({ block: 'center', behavior: 'smooth' });
          row.classList.add('adm-flash');
          row.input?.focus({ preventScroll: true });
        }, 60);
      }
      return { body: [host] };
    }

    // ---------------------------------------------------------------- sales pipeline
    // The stages a lead moves through (settings.pipeline.stages) and the sequence each one triggers.
    // Open stages can be renamed, reordered, added and removed; Won and Lost are terminal and pinned
    // at the end (only renamable). Each change saves immediately, like the module switches.
    function pipeline() {
      const host = h('div', { class: 'pipeline-stages' });
      const save = (next) => { store.saveSettings({ pipeline: { stages: normalizeStages(next) } }); draw(); };
      const current = () => {
        const stages = pipelineStages(store.settings());
        return { stages, open: openStages(stages), terminal: stages.filter((st) => st.kind !== 'open') };
      };
      const seqName = (id) => (id ? store.get('sequences', id)?.name : null);
      const editStage = (st) => {
        const { stages, open, terminal } = current();
        const i = open.findIndex((x) => x.id === st.id);
        const sequences = store.list('sequences').sort((a, b) => a.name.localeCompare(b.name));
        const name = h('input', { class: 'input', value: st.label, maxlength: 40, 'aria-label': 'Stage name' });
        const seq = st.kind === 'open' ? h('select', { class: 'input', 'aria-label': `Follow-up for ${st.label}` },
          h('option', { value: '' }, 'No automatic follow-up'),
          sequences.map((sq) => h('option', { value: sq.id, selected: sq.id === st.sequenceId }, sq.name))) : null;
        const move = (dir) => {
          const arr = [...open];
          const j = i + dir;
          if (j < 0 || j >= arr.length) return;
          [arr[i], arr[j]] = [arr[j], arr[i]];
          sheet.close();
          save([...arr, ...terminal]);
        };
        const remove = async () => {
          const inUse = store.count('leads', (l) => l.stage === st.id);
          if (inUse && !(await ui.confirmDialog(`${inUse} lead${inUse > 1 ? 's are' : ' is'} in “${st.label}”. Remove the stage anyway? Those leads keep it until you move them.`, { title: 'Remove stage', okLabel: 'Remove' }))) return;
          sheet.close();
          save([...open.filter((x) => x.id !== st.id), ...terminal]);
        };
        const sheet = ui.openSheet({
          title: st.kind === 'open' ? 'Edit stage' : `${st.kind === 'won' ? 'Won' : 'Lost'} stage`, subtitle: st.label,
          body: h('div', { class: 'stack adm-sheet' },
            h('label', { class: 'field' }, h('span', null, 'Name'), name),
            seq ? h('label', { class: 'field' }, h('span', null, 'When a lead enters this stage'), seq) : h('p', { class: 'muted adm-p' }, st.kind === 'won'
              ? 'Always the final stage. Marking a lead Won offers to create the job. Follow-up sequences stop.'
              : 'Always the final stage. Follow-up sequences stop when a lead is marked Lost.'),
            st.kind === 'open' ? ui.listGroup({},
              ui.listRow({ icon: 'chevron-up', tone: 'gray', title: 'Move earlier', onClick: i > 0 ? () => move(-1) : null, chevron: false }),
              ui.listRow({ icon: 'chevron-down', tone: 'gray', title: 'Move later', onClick: i < open.length - 1 ? () => move(1) : null, chevron: false }),
              ui.listRow({ title: 'Remove stage', danger: true, onClick: remove })) : null,
            st.kind === 'open' && !sequences.length ? infoNote(ui, 'Build follow-up sequences first under Sequences, then you can trigger one from any stage.') : null),
          actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => sheet.close() }), h('span', { class: 'grow' }), ui.button('Save', { variant: 'primary', onClick: () => {
            const label = (name.value || '').trim().slice(0, 40);
            if (!label) { name.focus(); return; }
            sheet.close();
            save(stages.map((x) => (x.id === st.id ? { ...x, label, ...(seq ? { sequenceId: seq.value || undefined } : {}) } : x)));
          } })],
        });
      };
      const draw = () => {
        ui.clear(host);
        const { open, terminal } = current();
        host.append(
          ui.listGroup({ header: 'Open stages', footer: 'Tap a stage to rename it, reorder it, pick the follow-up it starts or remove it.' },
            open.map((st, i) => {
              const row = ui.listRow({ leading: h('span', { class: 'pipeline-dot pipeline-dot-open adm-dot', 'aria-hidden': 'true' }), title: st.label,
                subtitle: seqName(st.sequenceId) ? `Starts ${seqName(st.sequenceId)}` : 'No automatic follow-up', value: String(i + 1), onClick: () => editStage(st) });
              row.classList.add('pipeline-stage'); row.dataset.stage = st.id;
              return row;
            })),
          ui.listGroup({ header: 'Final stages', footer: 'Won and Lost always come last. Marking a lead Won offers to create the job; follow-ups stop at either.' },
            terminal.map((st) => {
              const row = ui.listRow({ leading: h('span', { class: `pipeline-dot pipeline-dot-${st.kind} adm-dot`, 'aria-hidden': 'true' }), title: st.label,
                badge: ui.badge(st.kind === 'won' ? 'Won' : 'Lost', st.kind === 'won' ? 'success' : 'danger'), onClick: () => editStage(st) });
              row.classList.add('pipeline-stage', 'pipeline-terminal'); row.dataset.stage = st.id;
              return row;
            })),
          store.count('sequences') ? null : h('div', { class: 'adm-note-wrap' }, infoNote(ui, 'Build follow-up sequences first under Sequences, then you can trigger one from any stage.')),
          ui.listGroup({},
            on('sequences') ? ui.listRow({ icon: 'send', tone: 'blue', title: 'Follow-up sequences', href: '#/sequences' }) : null,
            ui.listRow({ title: 'Reset to the default stages', danger: true, onClick: async () => {
              if (await ui.confirmDialog('Reset the pipeline to the default six stages? Leads keep their current stage.', { title: 'Reset pipeline', okLabel: 'Reset', danger: false })) save(DEFAULT_STAGES.map((st) => ({ ...st })));
            } })));
      };
      draw();
      primaryFn = () => { const { stages, open, terminal } = current(); save([...open, { id: newStageId(stages), label: `Stage ${open.length + 1}`, kind: 'open' }, ...terminal]); ui.toast('Stage added. Tap it to rename it.', 'success'); };
      return { primary: { label: 'Add stage', icon: 'plus' }, body: [host] };
    }

    // ---------------------------------------------------------------- customer messages
    // ETA "on the way" email (time-clock TRAVEL) and the review ask on job close. Both OFF by default;
    // stored under settings.notifications and sent server-side through the outbox with the company's
    // own SendGrid/Resend account. See js/lib/customer-comms.js.
    function messages() {
      const host = h('div');
      const savePatch = (patch) => {
        const cur = store.settings().notifications || {};
        store.saveSettings({ notifications: { ...cur, ...patch } });
      };
      let forms = {};
      const draw = () => {
        ui.clear(host);
        const cs = commsSettings(store.settings());
        forms = {
          eta: cs.eta.on ? form([{ label: 'Custom message (optional)', name: 'etaMessage', type: 'textarea', value: cs.eta.message, span: true,
            placeholder: 'Leave blank for the default: “<Tech> from <Company> is on the way.”', hint: 'Replaces the default wording. The customer’s name and your sign-off are added automatically.' }]) : null,
          review: cs.review.on ? form([
            { label: 'Review link', name: 'reviewUrl', type: 'url', value: cs.review.url, span: true, placeholder: 'https://g.page/r/your-business/review', hint: 'Your Google (or other) review page. Only https links are sent.' },
            { label: 'Custom message (optional)', name: 'reviewMessage', type: 'textarea', value: cs.review.message, span: true, placeholder: 'Leave blank for the default thank-you. The review link is added below your message.' },
          ]) : null,
          reply: form([{ label: 'Reply-to address', name: 'replyTo', type: 'email', value: cs.replyTo, span: true, placeholder: s.company?.email || 'office@yourcompany.ca', hint: 'Where customer replies go. Blank: your company email.' }]),
        };
        h(host, null,
          ui.listGroup({ header: 'On the way', footer: 'Sent when someone enters the time clock’s Travel state heading to a job that has a customer with an email.' },
            switchRow(ui, { title: 'Email “on the way” when a tech starts travelling', checked: cs.eta.on, dataset: { comms: 'eta' },
              onChange: (v) => { savePatch({ eta: { on: v, message: cs.eta.message } }); ui.toast(v ? 'On-the-way emails are on' : 'On-the-way emails are off', 'success'); draw(); } })),
          forms.eta ? formGroup(ui, { header: 'On-the-way message' }, forms.eta) : null,
          ui.listGroup({ header: 'Review ask', footer: 'Sent once when a job is marked complete (or invoiced), with your review link.' },
            switchRow(ui, { title: 'Ask for a review when a job is closed', checked: cs.review.on, dataset: { comms: 'review' },
              onChange: (v) => { savePatch({ review: { on: v, url: cs.review.url, message: cs.review.message } }); ui.toast(v ? 'Review asks are on' : 'Review asks are off', 'success'); draw(); } })),
          forms.review ? formGroup(ui, { header: 'Review message' }, forms.review) : null,
          formGroup(ui, { header: 'Replies', footer: 'Emails go only to the customer on the job, from your own email, and only while a switch above is on. Both are off until you turn them on.' }, forms.reply));
      };
      draw();
      primaryFn = () => {
        const cs = commsSettings(store.settings());
        const patch = {};
        if (!forms.reply.reportValidity()) return;
        patch.replyTo = String(ui.readForm(forms.reply).replyTo || '').trim();
        if (forms.eta) patch.eta = { on: cs.eta.on, message: String(ui.readForm(forms.eta).etaMessage || '').trim() };
        if (forms.review) {
          if (!forms.review.reportValidity()) return;
          const v = ui.readForm(forms.review);
          const url = cleanUrl(v.reviewUrl);
          if (String(v.reviewUrl || '').trim() && !url) { ui.toast('Enter a full https:// review link', 'error'); return; }
          patch.review = { on: cs.review.on, url, message: String(v.reviewMessage || '').trim() };
        }
        savePatch(patch);
        ui.toast('Customer messages saved', 'success');
        draw();
      };
      return { primary: { label: 'Save messages', icon: 'save' }, body: [host] };
    }

    // ---------------------------------------------------------------- code book and units
    function code() {
      const host = h('div');
      const draw = () => {
        ui.clear(host);
        const cur = store.settings();
        const prov = cur.company?.province || 'ON';
        const a = adoptionFor(prov);
        const f = form([
          { label: 'Code book', name: 'codeBook', type: 'select', value: cur.codeBook || 'CEC-2024', options: CODE_BOOKS.map((b) => ({ value: b.id, label: b.label })), hint: 'Calculators, panels and checklists follow this book' },
          { label: 'Company default units', name: 'units', type: 'select', value: cur.units || 'metric', options: [{ value: 'metric', label: 'Metric (m, mm)' }, { value: 'imperial', label: 'Imperial (ft, in)' }], hint: 'For people who have not picked their own' },
        ]);
        f.addEventListener('change', () => {
          const v = ui.readForm(f);
          store.saveSettings({ codeBook: v.codeBook, units: v.units });
          ui.toast('Saved', 'success');
          draw();
        });
        const mine = getUnits(cur.units);
        host.append(
          formGroup(ui, { header: 'Company', footer: (cur.codeBook || 'CEC-2024') === 'CEC-2024' && a ? `${provinceName(prov)}: ${a.inForce}${a.authority ? ` · inspections by ${a.authority.name}` : ''}. Saves as soon as you change it.` : 'Saves as soon as you change it.' }, f),
          formGroup(ui, { header: 'Your units', footer: 'Only for you, on this device. Stored values are always metric.' },
            ui.segmented([{ id: 'metric', label: 'Metric' }, { id: 'imperial', label: 'Imperial' }], mine, (u) => {
              setUnits(u); ui.toast(u === 'metric' ? 'Lengths in metres and millimetres' : 'Lengths in feet and inches', 'success');
            }, { label: 'Your units' })));
      };
      draw();
      return { body: [host] };
    }

    // ---------------------------------------------------------------- material requests
    function materials() {
      const cur = store.settings();
      const rs = requestSettings(cur);
      const tzName = (tz) => tz.replace('America/', '').replace(/_/g, ' ');
      const tzOptions = [...new Set([rs.timeZone, ...Object.values(PROVINCE_TZ)])].map((tz) => ({ value: tz, label: tzName(tz) }));
      const f = form([
        { label: 'Send the list at', name: 'sendAt', type: 'time', value: rs.sendAt, required: true, hint: 'Once a day, in the time zone below' },
        { label: 'Time zone', name: 'timeZone', type: 'select', value: rs.timeZone, options: tzOptions, hint: 'From your province unless you pick another' },
        { label: 'Email the list to', name: 'emailTo', type: 'text', value: cur.materialRequests?.emailTo || '', placeholder: cur.company?.email || 'orders@yourcompany.ca', span: true, hint: 'Up to five addresses, separated by commas. Blank: the company email.' },
      ]);
      const nextLine = () => {
        const r = requestSettings(store.settings());
        const n = nextSendAt(new Date(), r);
        return `Next list: ${n.at.toLocaleString('en-CA', { timeZone: r.timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} (${tzName(r.timeZone)} time). The office also gets it in the bell and on the Material requests page.`;
      };
      const nextNote = h('p', { class: 'ios-group-footer adm-under' }, nextLine());
      primaryFn = () => {
        if (!f.reportValidity()) return;
        const v = ui.readForm(f);
        const province = store.settings().company?.province || 'ON';
        store.saveSettings({ materialRequests: { ...(store.settings().materialRequests || {}), sendAt: v.sendAt,
          timeZone: validTimeZone(v.timeZone) && v.timeZone !== PROVINCE_TZ[province] ? v.timeZone : null, emailTo: String(v.emailTo || '').trim() } });
        ui.toast(`Material requests go to the office at ${fmtSendAt(v.sendAt)}`, 'success');
        nextNote.textContent = nextLine();
      };
      return { primary: { label: 'Save', icon: 'save' }, body: [formGroup(ui, { header: 'The day’s list', footer: 'The crew’s requests go to the office as one list.' }, f), nextNote] };
    }

    // ---------------------------------------------------------------- box placement
    function placement() {
      const host = h('div');
      const draw = () => {
        ui.clear(host);
        const cur = store.settings();
        const units = getUnits(cur.units);
        const pl = placementSettings(cur.placement);
        const unitLabel = units === 'imperial' ? 'ft-in' : 'm';
        const len = (m) => (units === 'imperial' ? fmtLength(m, { units, denom: 8 }) : String(m));
        const f = form([
          { label: `Switch height (${unitLabel})`, name: 'switchHeight', value: len(pl.switchHeightM), hint: 'Centre of the switch box above the finished floor' },
          { label: `Switch from the latch-side jamb (${unitLabel})`, name: 'switchFromJamb', value: len(pl.switchFromJambM), hint: 'Door jamb to the centre of the switch box' },
          { label: `Receptacle height (${unitLabel})`, name: 'receptacleHeight', value: len(pl.receptacleHeightM), hint: 'Centre above the finished floor' },
        ]);
        const alarms = [
          ['alarmBedrooms', 'Smoke/CO alarms in bedrooms', pl.alarms.bedrooms],
          ['alarmHallways', 'Smoke/CO alarms in hallways', pl.alarms.hallways],
          ['alarmBasement', 'Smoke/CO alarm in the basement', pl.alarms.basement],
        ].map(([key, title, checked]) => { const r = switchRow(ui, { title, checked, multiline: false }); r.input.name = key; return r; });
        const alarmGroup = ui.listGroup({ header: 'Alarms placed automatically' }, alarms);
        primaryFn = () => {
          const v = ui.readForm(f);
          const read = (x, max) => {
            const m = parseLength(x, { units, bare: units === 'imperial' ? 'in' : 'm' });
            return m != null && m >= 0 && m <= max ? Math.round(m * 1000) / 1000 : null;
          };
          const switchHeightM = read(v.switchHeight, 3);
          const switchFromJambM = read(v.switchFromJamb, 1);
          const receptacleHeightM = read(v.receptacleHeight, 3);
          if (!switchHeightM || switchFromJambM == null || !receptacleHeightM) { ui.toast(`Enter lengths like ${units === 'imperial' ? `48" or 4'` : '1.2 or 1200 mm'}`, 'error'); return; }
          const a = ui.readForm(alarmGroup);
          store.saveSettings({ placement: { ...(store.settings().placement || {}), switchHeightM, switchFromJambM, receptacleHeightM,
            alarms: { bedrooms: !!a.alarmBedrooms, hallways: !!a.alarmHallways, basement: !!a.alarmBasement } } });
          ui.toast('Placement defaults saved', 'success');
          draw();
        };
        host.append(formGroup(ui, { header: 'Heights', footer: 'Used when placing boxes on drawings.' }, f), alarmGroup);
      };
      draw();
      return { primary: { label: 'Save placement', icon: 'save' }, body: [host] };
    }

    // ---------------------------------------------------------------- panel schedule print / label options
    function panels() {
      const pp = panelPrintSettings(store.settings());
      const f = form([
        { label: 'Band colour 1', name: 'band1', type: 'color', value: pp.bandColors[0], hint: 'Alternating bands group each breaker’s spaces' },
        { label: 'Band colour 2', name: 'band2', type: 'color', value: pp.bandColors[1] },
        { label: 'Smoke / alarm highlight', name: 'smokeColor', type: 'color', value: pp.smokeColor },
      ]);
      const toggles = [
        ['showAmps', 'Show breaker size (amps)', pp.showAmps],
        ['phaseBandsOn', 'Phase colour bands', pp.phaseBandsOn],
        ['showStatus', 'Show wiring status on prints', pp.showStatus],
        ['showLegend', 'Colour legend & code note', pp.showLegend],
        ['showQr', 'QR code on schedule', pp.showQr],
      ].map(([key, title, checked]) => { const r = switchRow(ui, { title, checked, multiline: false }); r.input.name = key; return r; });
      const showGroup = ui.listGroup({ header: 'On the printout' }, toggles);
      primaryFn = () => {
        const v = { ...ui.readForm(f), ...ui.readForm(showGroup) };
        store.saveSettings({ panelPrint: {
          bandColors: [v.band1, v.band2], smokeColor: v.smokeColor,
          showAmps: !!v.showAmps, phaseBandsOn: !!v.phaseBandsOn, showStatus: !!v.showStatus, showLegend: !!v.showLegend, showQr: !!v.showQr,
        } });
        ui.toast('Panel schedule settings saved', 'success');
      };
      return { primary: { label: 'Save panel settings', icon: 'save' },
        body: [formGroup(ui, { header: 'Colours', footer: 'For printed panel directories and the QR panel label.' }, f), showGroup] };
    }

    // ---------------------------------------------------------------- circuit names (settings.panelCircuitNames)
    function circuits() {
      const host = h('div', { class: 'circuit-names' });
      let q = '';
      const saveNames = (next) => {
        // Persist the edited list. Only an explicit add/remove saves, so an untouched company never
        // stores anything and keeps falling back to the shipped default (via panelCircuitNames);
        // the first edit pins the company's own list.
        store.saveSettings({ panelCircuitNames: next });
        draw();
      };
      const draw = () => {
        ui.clear(host);
        const names = panelCircuitNames(store.settings());
        const needle = q.trim().toLowerCase();
        const shown = names.filter((n) => !needle || n.toLowerCase().includes(needle));
        host.append(ui.listGroup({ header: needle ? `${shown.length} of ${names.length}` : `${names.length} names`, className: 'circuit-name-list',
          footer: 'Suggested as you type a circuit description on a panel schedule. Add your own; remove any you don’t use.' },
        shown.length ? shown.map((n) => {
          const row = ui.listRow({ title: n, dataset: { name: n.toLowerCase() },
            accessory: h('button', { type: 'button', class: 'adm-icon-btn', title: `Remove ${n}`, 'aria-label': `Remove ${n}`, onClick: () => saveNames(names.filter((x) => x !== n)) }, ui.icon('x', 18)) });
          row.classList.add('chip');
          return row;
        }) : ui.listRow({ title: 'No circuit names match.', subtitle: 'Try another word, or add it.' })));
      };
      draw();
      primaryFn = async () => {
        const v = ((await ui.promptDialog('Circuit name', { title: 'Add a circuit name', value: q, okLabel: 'Add' })) || '').trim();
        if (!v) return;
        const names = panelCircuitNames(store.settings());
        if (names.some((n) => n.toLowerCase() === v.toLowerCase())) { ui.toast('That name is already in the list', 'info'); return; }
        saveNames([...names, v.slice(0, 60)]);
        ui.toast(`${v.slice(0, 60)} added`, 'success');
      };
      return {
        primary: { label: 'Add a circuit name', icon: 'plus' },
        search: ui.searchField({ placeholder: 'Search circuit names', label: 'Search circuit names', onInput: (v) => { q = v; draw(); } }),
        body: [host],
      };
    }

    // ---------------------------------------------------------------- drawing gestures
    function drawing() {
      return { body: [
        formGroup(ui, { header: 'Finger gestures', footer: 'Yours only: they follow you to your other devices when signed in. Brush size, smoothness and the eraser mode are set per tool on the canvas: tap the centre of the tool wheel.' },
          gesturePanel(ui, (k, v) => savePref(session.me, k, v))),
      ] };
    }

    // ---------------------------------------------------------------- appearance
    const currentTheme = () => { try { return localStorage.getItem('kc.theme') || 'system'; } catch { return document.documentElement.dataset.theme || 'system'; } };
    function appearance() {
      const host = h('div');
      const draw = () => {
        ui.clear(host);
        const theme = currentTheme();
        host.append(ui.listGroup({ header: 'Theme', footer: 'On this device. Signed in, your Account page saves it to your profile.' },
          ['light', 'dark', 'system'].map((t) => checkRow(ui, { title: THEME_LABEL[t], icon: t === 'light' ? 'sun' : t === 'dark' ? 'moon' : 'settings', tone: t === 'light' ? 'amber' : t === 'dark' ? 'purple' : 'gray', checked: theme === t,
            dataset: { theme: t },
            onClick: () => {
              try {
                if (t === 'system') { delete document.documentElement.dataset.theme; localStorage.removeItem('kc.theme'); }
                else { document.documentElement.dataset.theme = t; localStorage.setItem('kc.theme', t); }
              } catch { if (t !== 'system') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; /* storage blocked: theme still applies for this session */ }
              ui.haptic('selection');
              draw();
            } }))));
      };
      draw();
      return { body: [host] };
    }

    // ---------------------------------------------------------------- quick-actions wheel
    // The radial + button: company on/off (settings.ui.showWheel) plus each person's own choice of
    // which shortcuts show and their order. The editor is shared with the Today home's "Edit" button
    // (lib/wheel-editor.js) so both edit the same per-device prefs.
    function wheel() {
      const host = h('div', { class: 'stack wheel-prefs' });
      renderWheelEditor(host, { ui, auth: ctx.auth, on: ctx.on, modules: MODULES, store, showCompanyToggle: true });
      return { body: [formGroup(ui, { header: 'The + button’s shortcuts' }, host)] };
    }

    // ---------------------------------------------------------------- data
    function data() {
      const exportBackup = () => {
        const dump = store.exportAll();
        ui.download(`${BRAND.backupTag}-backup-${ui.today()}.json`, JSON.stringify(dump));
        const n = Object.values(dump.data).reduce((a, r) => a + r.length, 0);
        store.log('export', `Backup exported (${n} records)`);
        ui.toast('Backup downloaded', 'success');
      };
      const restore = async () => {
        const file = await ui.pickFile('application/json,.json');
        if (!file) return;
        let dump;
        try { dump = JSON.parse(await file.text()); } catch { return ui.toast('That file is not valid JSON', 'error'); }
        if (!isBackupTag(dump?.app)) return ui.toast(`Not a ${BRAND.name} backup file`, 'error');
        const ok = await ui.confirmDialog(`Replace everything on this device with the backup from ${ui.fmtDateTime(dump.exportedAt)}? Current data will be lost unless you exported it.`, { title: 'Restore backup', okLabel: 'Restore' });
        if (!ok) return;
        try {
          await store.importAll(dump);
          store.log('restore', `Backup restored from ${dump.exportedAt}`);
          ui.toast('Backup restored', 'success');
        } catch (e) { ui.toast(e.message, 'error'); }
      };
      const wipe = async () => {
        if (!(await ui.confirmDialog('Delete every client, job, drawing and record on this device?', { title: 'Wipe all data', okLabel: 'Continue' }))) return;
        if (!(await ui.confirmDialog('This cannot be undone. Export a backup first if you might need it. Wipe now and reload the demo data?', { title: 'Really wipe?', okLabel: 'Wipe everything' }))) return;
        await store.clearAll();
        try { localStorage.removeItem('kc.currentUser'); } catch { /* ignore */ }
        location.reload();
      };
      const redownload = async () => {
        if (!(await ui.confirmDialog('Clear this device’s copy of the company data and download it again from the server? Changes waiting to sync stay queued and are sent afterwards.', { title: 'Download everything again', okLabel: 'Download again', danger: false }))) return;
        await store.clearAll();
        location.reload();
      };
      const COUNT = [['clients', 'Clients', 'users', 'blue'], ['jobs', 'Jobs', 'briefcase', 'orange'], ['drawings', 'Drawings', 'pen', 'orange'], ['estimates', 'Estimates', 'file-text', 'green'],
        ['invoices', 'Invoices', 'receipt', 'green'], ['employees', 'Employees', 'id-card', 'purple'], ['auditLog', 'Log entries', 'activity', 'gray']];
      const counts = ui.listGroup({ header: 'On this device' }, COUNT.map(([c, label, icon, tone]) => ui.listRow({ icon, tone, title: label, value: store.count(c).toLocaleString() })));
      if (store.synced) {
        return { body: [
          ui.listGroup({ footer: 'Your company’s data lives on the server and syncs to this device. Restoring from a file only works in the demo; signed in, the server is the copy that counts.' },
            ui.listRow({ icon: 'download', tone: 'blue', title: 'Export a copy', subtitle: 'A JSON copy of what is on this device, for your records', onClick: exportBackup, chevron: false, multiline: true })),
          counts,
          ui.listGroup({ footer: 'Clears this device’s copy and downloads it fresh from the server. Changes still waiting to sync are kept and sent.' },
            ui.listRow({ icon: 'redo', tone: 'orange', title: 'Download everything again…', onClick: redownload, chevron: false })),
        ] };
      }
      const storage = store.offlineOnly
        ? ui.badge('Memory only: data is lost on reload', 'danger')
        : store.persistent ? ui.badge('Persistent storage', 'success') : ui.badge('Browser may clear data when low on space', 'warning');
      return { body: [
        ui.listGroup({ header: 'Backup', footer: 'Everything lives on this device. Export a backup regularly.' },
          ui.listRow({ icon: 'shield-check', tone: 'green', title: 'Storage', badge: storage }),
          ui.listRow({ icon: 'download', tone: 'blue', title: 'Export backup', onClick: exportBackup, chevron: false }),
          ui.listRow({ icon: 'upload', tone: 'teal', title: 'Restore from file', onClick: restore, chevron: false })),
        counts,
        ui.listGroup({ footer: 'Clears this device and reloads the demo data.' }, ui.listRow({ title: 'Wipe all data…', danger: true, onClick: wipe })),
      ] };
    }

    // ---------------------------------------------------------------- about
    function about() {
      return { body: [
        ui.listGroup({},
          ui.listRow({ leading: h('span', { class: 'ios-tile tone-amber', 'aria-hidden': 'true' }, ui.icon('zap', 18)), title: BRAND.name, value: `v${APP_VERSION}` }),
          ui.listRow({ title: 'A CRM/ERP for Canadian electrical contractors, with an infinite-canvas plan workspace.', multiline: true })),
        ui.listGroup({ header: 'Code', footer: 'Calculators follow the Canadian Electrical Code (CSA C22.1:24) by default, or NEC 2023 if you choose it. They are estimating aids that cite rule and table numbers; always verify against the code and amendments in force where you work, and the inspection authority.' },
          ui.listRow({ icon: 'book', tone: 'gray', title: 'Code book', value: CODE_BOOKS.find((b) => b.id === (store.settings().codeBook || 'CEC-2024'))?.label || 'CEC 2024', href: '#/settings/code' })),
        ui.listGroup({}, ui.listRow({ icon: 'info', tone: 'blue', title: 'Help center', href: '#/help' })),
      ] };
    }

    // ---------------------------------------------------------------- the list of screens
    const theme = currentTheme();
    const moduleCount = (() => { const sh = shownSwitches(); return `${sh.filter((sw) => switchOn(s, sw.id)).length} of ${sh.length}`; })();
    // Each row: id, title, icon, tone, value, and keywords (words a person might search for, including
    // the field labels inside the screen). A row with href opens another screen of the app.
    const GROUPS = [
      ['Business', [
        { id: 'tax', title: 'Sales tax', icon: 'receipt', tone: 'green', value: provinceName(taxSetup(s).province), render: tax,
          keywords: 'gst hst pst rst vat tax rates treatment custom province' },
        { id: 'defaults', title: 'Rates and defaults', icon: 'dollar', tone: 'green', value: s.labourRateCents ? `${ui.fmtMoney(s.labourRateCents, { whole: s.labourRateCents % 100 === 0 })}/h` : null, render: defaults,
          keywords: 'labour rate markup travel currency billing time material t&m fixed foremen prices costs defaults' },
        { id: 'numbering', title: 'Document numbering', icon: 'file-text', tone: 'blue', value: s.nextNumbers?.job ? `J-${s.nextNumbers.job}` : null, render: numbering,
          keywords: 'next number job estimate invoice purchase order po counter' },
        { id: 'modules', title: 'Modules', icon: 'sliders', tone: 'gray', value: moduleCount, render: modules,
          keywords: `features add-ons apps enable disable turn on off presets ${SWITCHES.map((sw) => sw.label).join(' ')}` },
      ]],
      ['Sales and customers', [
        on('leads') ? { id: 'pipeline', title: 'Sales pipeline', icon: 'funnel', tone: 'blue', render: pipeline,
          keywords: 'leads funnel crm stages pipeline kanban follow-up sequence lead flow won lost' } : null,
        { id: 'messages', title: 'Customer messages', icon: 'mail', tone: 'teal', value: (() => { const cs = commsSettings(s); const n = [cs.eta.on, cs.review.on].filter(Boolean).length; return n ? `${n} on` : 'Off'; })(), render: messages,
          keywords: 'eta on the way travel review reputation google rating reply-to customer email notification' },
      ]],
      ['Field', [
        { id: 'code', title: 'Code book and units', icon: 'book', tone: 'orange', value: (s.codeBook || 'CEC-2024').replace('-', ' '), render: code, keywords: 'cec nec metric imperial csa units lengths code book' },
        on('materials') ? { id: 'materials', title: 'Material requests', icon: 'truck', tone: 'teal', value: fmtSendAt(requestSettings(s).sendAt), render: materials, keywords: 'material requests send list time zone email orders office' } : null,
        { id: 'placement', title: 'Box placement', icon: 'grid', tone: 'orange', render: placement, keywords: 'switch height receptacle jamb smoke co alarm bedrooms hallways basement drawings' },
        { id: 'panels', title: 'Panel schedules', icon: 'panel', tone: 'gray', render: panels, keywords: 'band colour color smoke highlight breaker amps phase wiring status legend qr label print directory' },
        { id: 'circuits', title: 'Circuit names', icon: 'list', tone: 'gray', value: String(panelCircuitNames(s).length), render: circuits, keywords: 'circuit names suggestions panel description type-ahead' },
        { id: 'drawing', title: 'Drawing gestures', icon: 'pen', tone: 'orange', render: drawing, keywords: 'finger gestures pencil canvas two finger tap undo redo palm drawing' },
      ]],
      ['You and this device', [
        ctx.auth?.synced ? { id: 'account', title: 'Your account', icon: 'key', tone: 'blue', href: '#/account', keywords: 'password pin two-step 2fa sign-in security sign out' } : null,
        { id: 'appearance', title: 'Appearance', icon: theme === 'dark' ? 'moon' : 'sun', tone: 'purple', value: THEME_LABEL[theme] || THEME_LABEL.system, render: appearance, keywords: 'theme dark light mode night day colour color' },
        { id: 'wheel', title: 'Quick-actions wheel', icon: 'plus', tone: 'amber', render: wheel, keywords: 'shortcuts quick actions radial fab plus menu customise customize wheel' },
      ]],
      ['Connections', [
        { id: 'integrations', title: 'Integrations', icon: 'link', tone: 'purple', href: '#/integrations', keywords: 'stripe payments email resend sendgrid twilio texts sms facebook leads anthropic ai keys' },
        { id: 'quickbooks', title: 'QuickBooks Online', icon: 'link', tone: 'green', href: '#/quickbooks', keywords: 'quickbooks qbo intuit accounting sync' },
        // The company's address for supplier invoices (lib/supplier-mail-ui.js), shown on Purchasing.
        ctx.auth?.synced && ctx.auth.can('invoices') && on('purchasing') ? { id: 'supplier-email', title: 'Supplier invoices by email', icon: 'mail', tone: 'teal', href: '#/purchasing?supplierMail=address',
          keywords: 'supplier invoice email address eecol nedco guillevin wholesaler po purchase order bills forward inbound' } : null,
        { id: 'import', title: 'Import a file', icon: 'upload', tone: 'teal', href: '#/import', keywords: 'import csv excel xlsx jobber housecall clients price book employees' },
        { id: 'export', title: 'Export to QuickBooks', icon: 'download', tone: 'teal', href: '#/import/export', keywords: 'export quickbooks csv invoices payments customers accounting' },
        ctx.auth?.synced ? { id: 'connectors', title: 'Connected apps', icon: 'link', tone: 'purple', href: '#/mcp', keywords: 'claude chatgpt openai anthropic mcp connector assistant ai oauth connect app' } : null,
        { id: 'developer', title: 'Developer and API keys', icon: 'key', tone: 'gray', href: '#/developer', keywords: 'api developer keys mcp agent claude' },
      ]],
      ['Data', [
        { id: 'data', title: 'Data and backup', icon: 'download', tone: 'blue', render: data, keywords: 'backup export restore wipe reset sync download again' },
        { id: 'onboarding', title: 'Set-up checklist', icon: 'check', tone: 'green', href: '#/onboarding', keywords: 'setup onboarding checklist getting started' },
        { id: 'about', title: 'About', icon: 'info', tone: 'gray', value: `v${APP_VERSION}`, render: about, keywords: 'version about code disclaimer' },
      ]],
    ].map(([label, rows]) => [label, rows.filter(Boolean)]);
    const SECTIONS = [
      { id: 'company', title: 'Company', icon: 'briefcase', tone: 'amber', render: company, keywords: 'company name logo licence address phone email website province gst hst pst rst number' },
      ...GROUPS.flatMap(([, rows]) => rows),
    ];

    // Which screen: #/settings/<id>, or the old #/settings?section=<id>.
    const want = ctx.params[0] || ctx.query.section || null;
    const sec = want ? SECTIONS.find((x) => x.id === want && x.render) : null;
    if (sec) {
      primaryFn = null;
      const out = sec.render();
      root.append(ui.page({ title: sec.title, back: { href: '#/settings', label: 'Settings' }, className: `is-reading settings-page settings-${sec.id}`, search: out.search || null },
        ...out.body,
        out.primary ? ui.actionBar({ ...out.primary, onClick: () => primaryFn?.(), dataset: { primary: `settings-${sec.id}` } }) : null));
      return undefined;
    }

    // ---- the root list ----
    const rowFor = (x) => ui.listRow({ icon: x.icon, tone: x.tone, title: x.title, value: x.value || null, href: x.href || `#/settings/${x.id}`, dataset: { settingsRow: x.id } });
    const logo = s.company?.logo;
    const companyRow = ui.listRow({
      leading: logo ? h('span', { class: 'adm-logo-tile', 'aria-hidden': 'true' }, h('img', { src: logo, alt: '' })) : h('span', { class: 'avatar adm-company-avatar', 'aria-hidden': 'true' }, ui.initials(s.company?.name || BRAND.name)),
      title: s.company?.name || 'Your company', subtitle: 'Company details, logo, licence and GST/HST', href: '#/settings/company', dataset: { settingsRow: 'company' },
    });
    companyRow.classList.add('adm-hero-row');
    const groupsEl = h('div', { class: 'settings-groups' },
      ui.listGroup({ label: 'Company' }, companyRow),
      GROUPS.filter(([, rows]) => rows.length).map(([label, rows]) => ui.listGroup({ header: label }, rows.map(rowFor))));
    const results = h('div', { class: 'settings-results' });
    const groupOf = (x) => GROUPS.find(([, r]) => r.includes(x))?.[0] || '';
    const paint = (q) => {
      const needle = q.trim().toLowerCase();
      ui.clear(results);
      groupsEl.hidden = Boolean(needle);
      if (!needle) return;
      const words = needle.split(/\s+/);
      const hits = SECTIONS.filter((x) => { const hay = `${x.title} ${x.keywords || ''} ${groupOf(x)}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
      results.append(ui.listGroup({ header: hits.length ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'No settings match that' },
        hits.length ? hits.map(rowFor) : ui.listRow({ title: 'Try another word', subtitle: 'Search finds settings by name and by what is inside them.' })));
    };
    root.append(ui.page({
      title: 'Settings', subtitle: s.company?.name || null, className: 'is-reading settings-page settings-root',
      search: ui.searchField({ placeholder: 'Search all settings', label: 'Search settings', onInput: paint, onSubmit: () => results.querySelector('a')?.click() }),
    }, results, groupsEl));
    return undefined;
  },
};
