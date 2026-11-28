// Estimates (S17): list, builder with price-book line editor, takeoff from drawings, print.
import { docTotals, moneyFormatter } from '../lib/money.js';
import { newDocTax } from '../lib/tax.js';
import { mergeForTakeoff, sortSheets } from '../lib/plansets.js';
import { lineEditor, taxEditor, totalsPanel, previewDocument, clientName, confirmSend, ruleRows } from '../lib/doc-view.js';
import { moduleOn } from '../lib/modules.js';
import { qboBadge, noTaxReasonPicker, lookupAction, docEditor } from '../lib/qbo-ui.js';
import { buildSignature, signatureSheet, emailAcceptanceSheet, queueSignatureFirst } from '../lib/esign.js';
import { residentialEssentials } from '../lib/panel-templates.js';
import { activeAssemblies, explodeAssembly, materialUnitCents, labourUnitHours } from '../lib/assemblies.js';
import { activeLevels, levelById, baselineLevel } from '../lib/labour-levels.js';
import { jobFocus } from '../lib/job-focus.js';
import { noteUse, rankByUse } from '../lib/usage-rank.js';
import { card, summary, details, note, matches, plural } from '../lib/money-ui.js';

const STATUSES = ['draft', 'sent', 'accepted', 'declined', 'superseded'];

/**
 * The job's budget from the accepted estimate (r1-get-paid.md 4.2, 6.2): R1-E's costing.js
 * budgetFromEstimate. Until that library ships, jobs compute the budget on the fly (nothing stored).
 */
async function storeBudget(store, est, ui) {
  if (!est?.jobId) return;
  const job = store.get('jobs', est.jobId);
  if (!job) return;
  let lib = null;
  try { lib = await import('../lib/costing.js'); } catch { return; }
  if (typeof lib?.budgetFromEstimate !== 'function') return;
  try {
    const b = lib.budgetFromEstimate(est, { items: store.list('items'), employees: store.list('employees'), rules: ruleRows(store), settings: store.settings(), on: ui.today() });
    const cur = store.get('jobs', est.jobId);
    store.update('jobs', est.jobId, { costing: { ...(cur.costing || {}), budget: { at: new Date().toISOString(), estimateId: est.id, ...b } } }, { summary: `${cur.number}: budget from ${est.number}` });
  } catch { /* the budget is worked out on the fly instead */ }
}

/** Accepting (or signing) a revision supersedes the estimate it revises, in the same write batch (4.2). */
export function acceptSideEffects(store, est, ui) {
  if (est.revisionOf) {
    const orig = store.get('estimates', est.revisionOf);
    if (orig && orig.status !== 'superseded') store.update('estimates', orig.id, { status: 'superseded' }, { summary: `${orig.number} superseded by ${est.number}` });
  }
  storeBudget(store, est, ui);
}

export default {
  id: 'estimates',
  title: 'Estimates',
  icon: 'file-text',
  group: 'money',
  perm: 'estimates',
  render(root, ctx) {
    const [sub] = ctx.params;
    if (sub === 'new') {
      if (ctx.readOnly) {
        root.append(ctx.ui.page({ title: 'Estimates are view only' }, ctx.ui.empty({ icon: 'lock', title: 'Creating estimates requires a plan with Estimates', text: 'Your existing estimates are available to view.', action: ctx.ui.button('All estimates', { href: '#/estimates' }) })));
        return;
      }
      return createNew(ctx);
    }
    if (sub) return renderDetail(root, ctx, sub);
    return renderList(root, ctx);
  },
};

// ---------- list ----------
// The list's segments. A link with ?status=<one status> still opens on exactly that status.
const SEGMENTS = [
  { id: 'open', label: 'Open', has: (s) => s === 'draft' || s === 'sent' },
  { id: 'accepted', label: 'Accepted', has: (s) => s === 'accepted' },
  { id: 'closed', label: 'Closed', has: (s) => s === 'declined' || s === 'superseded' },
  { id: 'all', label: 'All', has: () => true },
];
const GROUP_LABEL = { sent: 'Waiting on the customer', draft: 'Drafts', accepted: 'Accepted', declined: 'Declined', superseded: 'Replaced by a revision' };

/**
 * Estimates: search, a segmented control (Open · Accepted · Closed · All), the money that matters on
 * top, then an inset grouped list (sent before drafts). Tap a quote to open it; New estimate is the
 * one action at the bottom.
 */
function renderList(root, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const qs = ctx.query.status;
  let only = STATUSES.includes(qs) ? qs : null;
  let seg = SEGMENTS.some((s) => s.id === qs) ? qs : only ? (SEGMENTS.find((s) => s.id !== 'all' && s.has(only))?.id || 'all') : 'open';
  let q = '';
  const money = moneyFormatter(store.settings());
  const top = h('div');
  const body = h('div', { class: 'mx-list' });
  const canCreate = !ctx.readOnly;

  const row = (e) => {
    const client = clientName(store, e.clientId);
    const valid = validNote(ui, e);
    return ui.listRow({
      leading: h('span', { class: ['ios-dot', `mx-st-${e.status}`], 'aria-hidden': 'true' }),
      title: e.title || client || e.number,
      subtitle: [e.number, e.title ? client : null, valid?.text].filter(Boolean).join(' · '),
      value: money(docTotals(e).totalCents, { whole: true }),
      badge: h('span', { class: 'mx-badges' },
        valid?.badge || null,
        seg === 'open' && !only ? null : h('span', { class: 'mx-wide-only' }, ui.statusBadge(e.status)),
        ctx.readOnly ? null : qboBadge(ctx, 'estimates', e.id, { record: e })),
      href: '#/estimates/' + e.id, dataset: { estimate: e.id },
    });
  };

  const draw = () => {
    const all = store.list('estimates');
    const counts = Object.fromEntries(STATUSES.map((s) => [s, all.filter((e) => e.status === s).length]));
    const openValue = all.filter((e) => e.status === 'sent').reduce((s, e) => s + docTotals(e).totalCents, 0);
    const wonValue = all.filter((e) => e.status === 'accepted').reduce((s, e) => s + docTotals(e).totalCents, 0);
    const decided = counts.accepted + counts.declined;
    ui.clear(top).append(summary(ui, [
      { label: 'Awaiting', value: money(openValue, { whole: true }), hint: `${counts.sent} sent`, onClick: () => { seg = 'open'; only = 'sent'; segEl.set('open'); draw(); } },
      { label: 'Accepted', value: money(wonValue, { whole: true }), hint: plural(counts.accepted, 'estimate'), tone: wonValue ? 'success' : null },
      { label: 'Win rate', value: decided ? `${Math.round((counts.accepted / decided) * 100)}%` : '—', hint: `${decided} decided` },
    ], { label: 'Estimates summary' }));

    const needle = q.trim().toLowerCase();
    const has = SEGMENTS.find((s) => s.id === seg)?.has || (() => true);
    const rows = all.filter((e) => (only ? e.status === only : has(e.status)) && matches(needle, e.number, e.title, clientName(store, e.clientId)))
      .sort((a, b) => String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true }));
    ui.clear(body);
    if (only) {
      body.append(h('div', { class: 'focus-note', role: 'status' }, ui.icon('filter', 16),
        h('span', { class: 'grow' }, 'Showing ', h('strong', null, cap(only)), ' estimates'),
        h('button', { type: 'button', class: 'btn sm ghost', onClick: () => { only = null; draw(); } }, 'Show all')));
    }
    if (!rows.length) {
      body.append(ui.empty({ icon: 'file-text', title: needle ? 'No estimates match' : all.length ? 'Nothing here' : 'No estimates yet',
        text: needle ? 'Try a number, a customer or a word from the title.' : all.length ? 'Try another view above.' : 'Build a quote from the price book, or run a takeoff from a drawing.',
        action: all.length || !canCreate ? null : ui.button('New estimate', { variant: 'primary', icon: 'plus', href: '#/estimates/new' }) }));
      return;
    }
    if (needle || only) { body.append(ui.listGroup({ header: plural(rows.length, 'estimate') }, rows.map(row))); return; }
    for (const s of ['sent', 'draft', 'accepted', 'declined', 'superseded']) {
      const list = rows.filter((e) => e.status === s);
      if (list.length) body.append(ui.listGroup({ header: `${GROUP_LABEL[s]} · ${list.length}` }, list.map(row)));
    }
  };
  const all0 = store.list('estimates');
  const segEl = ui.segmented(SEGMENTS.map((s) => ({ id: s.id, label: s.label, count: all0.filter((e) => s.has(e.status)).length })), seg,
    (id) => { seg = id; only = null; draw(); }, { label: 'Which estimates', className: 'mx-seg' });

  root.append(ui.page({
    title: 'Estimates', className: 'is-reading mx-page estimates-page',
    search: ui.searchField({ placeholder: 'Number, customer or title', label: 'Search estimates', onInput: (v) => { q = v; draw(); } }),
  }, top, segEl, body,
  canCreate ? ui.actionBar({ label: 'New estimate', icon: 'plus', href: '#/estimates/new' }) : null));
  draw();
  return store.on('estimates', draw);
}

/** "Valid until" as a short note, with a badge when a sent quote is about to lapse or has. */
function validNote(ui, e) {
  if (!e.validUntil) return null;
  const d = ui.daysUntil(e.validUntil);
  const text = `valid until ${ui.fmtDate(e.validUntil, { month: 'short', day: 'numeric' })}`;
  if (e.status === 'sent' && d < 0) return { text, badge: ui.badge('expired', 'danger') };
  if (e.status === 'sent' && d <= 7) return { text, badge: ui.badge(`${d}d left`, 'warning') };
  return e.status === 'sent' || e.status === 'draft' ? { text } : null;
}

// ---------- new (and takeoff) ----------
function createNew(ctx) {
  const { store, ui, query, auth } = ctx;
  const s = store.settings();
  // The job in the link, else (unless a client was named) the "Working on" job; the field stays changeable.
  const job0 = store.get('jobs', query.jobId || (query.clientId ? '' : jobFocus(store, auth))) || null;
  const client0 = store.get('clients', query.clientId || job0?.clientId || '') || null;
  const rec = {
    number: store.nextNumber('estimate'),
    clientId: query.clientId || null,
    jobId: job0?.id || null,
    title: '',
    status: 'draft',
    lines: [],
    labourRateCents: s.labourRateCents ?? 9500,
    markupPct: 0,
    // { taxProvince, taxTreatment, taxes, taxPct } and, on an exempt job, its exemption (3.1).
    ...newDocTax(s, ui.today(), { job: job0, client: client0 }),
    notes: '',
    validUntil: ui.today(30),
  };
  if (job0) { rec.clientId = rec.clientId || job0.clientId || null; rec.title = job0.title || ''; }
  if (query.leadId) {
    const lead = store.get('leads', query.leadId);
    if (lead) { rec.clientId = rec.clientId || lead.clientId || null; rec.title = lead.title || ''; rec.leadId = lead.id; }
  }
  let summary = null;
  if (query.fromDrawing) {
    const d = store.get('drawings', query.fromDrawing);
    if (d) {
      const t = takeoff(store, d);
      rec.lines = t.lines;
      rec.drawingId = d.id;
      if (d.jobId) {
        const job = store.get('jobs', d.jobId);
        rec.jobId = d.jobId;
        if (job) { rec.clientId = rec.clientId || job.clientId || null; }
        rec.title = rec.title || `${job?.title || d.name} — takeoff`;
      } else rec.title = rec.title || `${d.name} — takeoff`;
      summary = `Takeoff: ${t.symbols} symbols → ${t.lines.length} lines` + (t.unmatched ? ` (${t.unmatched} without a price book item)` : '');
    } else ui.toast('Drawing not found', 'error');
  } else if (query.fromPlanSet) {
    // a whole plan set: every sheet's symbols together (js/lib/plansets.js)
    const sheets = sortSheets(store.list('drawings', (d) => d.planSet?.id === query.fromPlanSet, { omit: ['underlay', 'strokes', 'texts', 'rooms', 'thumb'] }));
    if (sheets.length) {
      const t = takeoff(store, mergeForTakeoff(sheets));
      const setName = sheets[0].planSet.name || sheets[0].name;
      rec.lines = t.lines;
      rec.drawingId = sheets[0].id;
      rec.planSetId = query.fromPlanSet;
      const jobId = sheets.find((d) => d.jobId)?.jobId;
      const job = jobId && store.get('jobs', jobId);
      if (jobId) { rec.jobId = jobId; if (job) rec.clientId = rec.clientId || job.clientId || null; }
      rec.title = rec.title || `${job?.title || setName} — takeoff, ${sheets.length} sheets`;
      summary = `Takeoff from ${sheets.length} sheets: ${t.symbols} symbols → ${t.lines.length} lines` + (t.unmatched ? ` (${t.unmatched} without a price book item)` : '');
    } else ui.toast('Plan set not found', 'error');
  }
  const created = store.add('estimates', rec);
  if (summary) ui.toast(summary, 'success', 4000);
  location.replace('#/estimates/' + created.id);
}

/** Price-book items that drawing flags (set by the box placement checks) map to. */
const FLAG_ITEMS = {
  wp: (i) => (i.category || '').toLowerCase() === 'covers' && /in-use|weatherproof/i.test(i.name),
  afci: (i) => (i.category || '').toLowerCase() === 'breakers' && /afci/i.test(i.name) && !/gfci/i.test(i.name),
};

/**
 * Count drawing objects by symbol and map them onto price-book items. Flags on an
 * object add to the count: `flags.gfci` on a receptacle prices it as a GFCI
 * receptacle, `flags.wp` adds a weatherproof in-use cover, and `flags.afci` adds
 * an AFCI breaker per circuit (objects without a `circuit` count as one circuit).
 */
export function takeoff(store, drawing) {
  const counts = new Map();
  let wp = 0, afciObjects = 0;
  const afciCircuits = new Set();
  for (const o of drawing.objects || []) {
    if (!o.symbol) continue;
    const f = o.flags || {};
    const symbol = f.gfci && o.symbol === 'receptacle' ? 'receptacle-gfci' : o.symbol;
    counts.set(symbol, (counts.get(symbol) || 0) + 1);
    if (f.wp) wp++;
    if (f.afci) { afciObjects++; afciCircuits.add(o.circuit ?? '-'); }
  }
  const items = store.list('items');
  const lines = [];
  let unmatched = 0, symbols = 0;
  const push = (it, qty, fallback, note = '') => {
    if (it) lines.push({ itemId: it.id, description: it.name + note, qty, unitCents: it.priceCents, labourHours: it.labourHours || 0, kind: 'material' });
    else { unmatched++; lines.push({ itemId: null, description: `${fallback} (no price book item)${note}`, qty, unitCents: 0, labourHours: 0, kind: 'material' }); }
  };
  for (const [symbol, qty] of counts) {
    symbols += qty;
    push(items.find((i) => i.symbol === symbol), qty, symbol);
  }
  if (wp) push(items.find(FLAG_ITEMS.wp), wp, 'Weatherproof in-use cover');
  if (afciObjects) push(items.find(FLAG_ITEMS.afci), afciCircuits.size, 'AFCI breaker', ` (${afciObjects} AFCI outlets on the drawing: check the circuit count)`);
  return { lines, unmatched, symbols };
}

// ---------- detail / builder ----------
function renderDetail(root, ctx, id) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const est = store.get('estimates', id);
  if (!est) {
    root.append(ui.page({ title: 'Estimate not found' }, ui.empty({ icon: 'file-text', title: 'This estimate no longer exists', action: ui.button('All estimates', { href: '#/estimates' }) })));
    return;
  }
  const doc = est;
  // View-only when the plan gates Estimates (ctx.readOnly), or frozen once signed/superseded: a signed
  // estimate never changes its signed keys (the server refuses) and a revision changes it instead.
  const readOnly = Boolean(ctx.readOnly) || Boolean(doc.signatureId) || doc.status === 'superseded';
  const money = moneyFormatter(store.settings());
  // Saves only the fields changed here (never status, which its buttons write), and takes in what
  // QuickBooks or another device changed while the estimate is open (QuickBooks contract 5.10).
  const save = docEditor(store, 'estimates', id, doc, {
    write: (patch, opts) => readOnly ? store.get('estimates', id) : store.update('estimates', id, patch, opts),
    onPulled: (fields, clashes) => {
      if (clashes.length) ui.toast(`${doc.number} changed in QuickBooks or on another device while you were editing it. The latest version is shown; check your last change.`, 'info', 7000);
      if (fields.some((f) => FORM_FIELDS.includes(f))) { redraw(); return; }
      drawStatus();
    },
    onRemoved: () => { ui.toast(`${doc.number} was deleted on another device`, 'info', 4000); nav('#/estimates'); },
  });
  // Re-open the screen on the record as it now is, where it was scrolled to.
  const redraw = () => {
    if (typeof ctx.route !== 'function') { drawStatus(); return; }
    const top = root.scrollTop;
    ctx.route();
    root.scrollTop = top;
  };
  // Invoicing or leads turned off (Settings → Modules): no buttons into them.
  const on = (m) => (ctx.on ? ctx.on(m) : moduleOn(store.settings(), m));
  const changed = () => { totals.update(doc); noTax.update(); save(); };
  // "Why no tax?" (QuickBooks contract 8.5): every company; each reason lands on its own GST return line.
  const noTax = noTaxReasonPicker(ctx, doc, { onChange: () => save(), readOnly });

  const clients = store.list('clients').sort((a, b) => a.name.localeCompare(b.name));
  const jobs = store.list('jobs').sort((a, b) => (b.number || '').localeCompare(a.number || ''));

  const fieldEl = (f, onVal) => {
    const el = ui.field(f);
    const c = el.querySelector('[name]');
    c.disabled = readOnly;
    c.addEventListener(c.tagName === 'SELECT' ? 'change' : 'input', () => { onVal(ui.readForm(el)[f.name]); changed(); });
    return el;
  };

  const header = h('div', { class: 'form-grid' },
    fieldEl({ label: 'Customer', name: 'clientId', type: 'select', rank: 'clients', value: doc.clientId || '', options: ui.recordOptions(clients) }, (v) => { doc.clientId = v || null; }),
    fieldEl({ label: 'Valid until', name: 'validUntil', type: 'date', value: doc.validUntil }, (v) => { doc.validUntil = v; }),
    fieldEl({ label: 'Work to be quoted', name: 'title', value: doc.title, span: true, placeholder: 'For example: panel replacement at the shop' }, (v) => { doc.title = v; }),
    fieldEl({ label: 'Linked job (optional)', name: 'jobId', type: 'select', rank: 'jobs', value: doc.jobId || '', span: true, options: ui.recordOptions(jobs, (j) => `${j.number} - ${j.title}`) }, (v) => { doc.jobId = v || null; drawStatus(); }));

  const pricing = details(ui, 'Pricing & tax settings', { className: 'estimate-pricing' },
    h('p', { class: 'estimate-hint' }, 'Labour rate, material markup and how tax applies to this work.'),
    h('div', { class: 'form-grid' },
      fieldEl({ label: 'Labour rate ($/h)', name: 'labourRateCents', type: 'money', value: doc.labourRateCents }, (v) => { doc.labourRateCents = v; }),
      fieldEl({ label: 'Materials markup %', name: 'markupPct', type: 'number', step: '0.1', min: '0', value: doc.markupPct ?? 0, hint: 'Extra uplift on material lines' }, (v) => { doc.markupPct = v || 0; }),
      taxEditor({ doc, store, onChange: changed, readOnly })));

  const notes = fieldEl({ label: 'Notes shown on the estimate', name: 'notes', type: 'textarea', value: doc.notes, span: true }, (v) => { doc.notes = v; });
  const editor = lineEditor({ doc, store, onChange: changed, readOnly });
  const totals = totalsPanel(doc, { money });

  // A reminder checklist of the circuits a house needs, so none are missed when quoting. Ticked rows
  // become line items (priced by the estimator). The same list seeds a residential panel schedule.
  const residentialChecklist = () => {
    if (readOnly) return;
    const rows = residentialEssentials();
    const boxes = {};
    const spec = (r) => `${r.amps} A${r.poles >= 2 ? ' 2-pole' : ''}${r.breakerType !== 'standard' ? ' ' + r.breakerType.toUpperCase() : ''}`;
    const tierLabel = { required: 'Code expects these on most dwellings', recommended: 'Standard good practice', optional: 'Add if the house has it' };
    const body = h('div', { class: 'stack resi-checklist' },
      h('p', { class: 'muted' }, 'Tick the circuits this house needs — each adds a line you can price. A reminder from the Canadian Electrical Code and common practice; verify against the code in force where you work.'),
      ...['required', 'recommended', 'optional'].map((t) => {
        const group = rows.filter((r) => r.tier === t);
        if (!group.length) return null;
        return h('div', { class: 'stack resi-tier' },
          h('div', { class: 'resi-tier-label muted' }, tierLabel[t]),
          ...group.map((r) => {
            const cb = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: r.defaultOn, 'aria-label': r.label });
            boxes[r.id] = cb;
            return h('label', { class: 'resi-row' },
              h('span', { class: 'grow' }, h('strong', null, r.label),
                h('span', { class: 'resi-spec muted' }, ` · ${spec(r)}${r.count > 1 ? ` × ${r.count}` : ''}`),
                r.note ? h('div', { class: 'resi-note muted' }, r.note) : null),
              cb);
          }));
      }).filter(Boolean));
    const s = ui.openSheet({
      title: 'Residential circuits', body,
      actions: [
        ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
        ui.button('Add ticked circuits', { variant: 'primary', icon: 'plus', onClick: () => {
          const chosen = rows.filter((r) => boxes[r.id] && boxes[r.id].checked);
          if (chosen.length) {
            doc.lines = doc.lines || [];
            for (const r of chosen) doc.lines.push({ itemId: null, description: `${r.label} — ${spec(r)}`, qty: r.count, unitCents: 0, labourHours: 0, kind: 'labour' });
            changed(); save.flush(); redraw();
            ui.toast(`Added ${chosen.length} circuit${chosen.length > 1 ? 's' : ''} to the quote`, 'success');
          }
          s.close();
        } }),
      ],
    });
  };

  // Count assemblies (reusable kits) onto the quote: each explodes into a material line and, when it
  // has labour hours, a labour line at this estimate's labour rate (js/lib/assemblies.js).
  const assemblyPicker = () => {
    if (readOnly) return;
    // The kits this person counts most come first; the rest by name.
    const all = rankByUse('assemblies', activeAssemblies(store.list('assemblies')).sort((a, b) => String(a.name).localeCompare(String(b.name))));
    const counts = {};
    // Opt-in crew productivity: default "Standard" = this quote's labour rate (no change). Pick a
    // level and each assembly's labour bills that level's time (productivity) and rate instead.
    let crewLevelId = '';
    const levels = activeLevels(store.settings());
    const crewSel = h('select', { class: 'input', 'aria-label': 'Crew doing this work' },
      h('option', { value: '', selected: true }, 'Standard — this quote’s labour rate'),
      levels.map((l) => h('option', { value: l.id }, `${l.name} (${l.productivityPct}% speed)`)));
    crewSel.addEventListener('change', (e) => { crewLevelId = e.target.value; });
    const crewField = h('label', { class: 'field asm-crew' }, h('span', null, 'Crew doing this work'), crewSel,
      h('span', { class: 'hint' }, 'A slower crew takes more hours and bills at its own rate — a 1st-year apprentice is slower than a journeyman. “Standard” leaves the quote exactly as before.'));
    const list = all.length ? h('div', { class: 'asm-pick' }, all.map((a) => {
      const inp = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: '0', step: '1', value: '', placeholder: '0', 'aria-label': `Count of ${a.name}` });
      inp.addEventListener('input', () => { counts[a.id] = Number(inp.value) || 0; });
      return h('div', { class: 'asm-pick-row' },
        h('div', null, h('strong', null, a.name || 'Untitled'),
          h('div', { class: 'meta' }, `${money(materialUnitCents(a))} material${labourUnitHours(a) ? ` · ${labourUnitHours(a)} h labour` : ''}${a.category ? ` · ${a.category}` : ''}`)),
        inp);
    })) : h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'No assemblies yet. Build reusable kits of material and labour, then count them here.'), ui.button('Create assemblies', { variant: 'primary', icon: 'plus', href: '#/assemblies' }));
    const body = all.length ? h('div', { class: 'stack' }, crewField, list) : list;
    const s = ui.openSheet({
      title: 'Add assemblies', body,
      actions: all.length ? [
        ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
        ui.button('Add to quote', { variant: 'primary', icon: 'plus', onClick: () => {
          const chosen = all.filter((a) => counts[a.id] > 0);
          if (!chosen.length) { s.close(); return; }
          doc.lines = doc.lines || [];
          const settings = store.settings();
          const level = crewLevelId ? levelById(settings, crewLevelId) : null;
          const opts = { labourRateCents: doc.labourRateCents || 0 };
          if (level) {
            opts.hoursFactor = (baselineLevel(settings)?.productivityPct || 100) / (level.productivityPct || 100);
            opts.labourRateOverrideCents = level.chargeCents;
          }
          let added = 0;
          for (const a of chosen) { noteUse('assemblies', a.id); for (const line of explodeAssembly(a, counts[a.id], opts)) { doc.lines.push(line); added++; } }
          changed(); save.flush(); redraw();
          ui.toast(`Added ${chosen.length} assembl${chosen.length === 1 ? 'y' : 'ies'} (${added} line${added === 1 ? '' : 's'})`, 'success');
          s.close();
        } }),
      ] : [ui.button('Close', { variant: 'ghost', onClick: () => s.close() })],
    });
  };

  const preview = () => { save.flush(); previewDocument({ kind: 'Estimate', doc, store, readOnly }); };
  const linkedJob = () => {
    const latest = store.get('estimates', id);
    return (latest?.jobId && store.get('jobs', latest.jobId)) || (doc.jobId && store.get('jobs', doc.jobId)) || store.list('jobs').find((j) => j.estimateId === id);
  };
  const jobHref = (job) => '#/jobs/' + job.id + (on('schedule') ? '?tab=schedule' : '');
  // The next step on top (a status card), the customer's answer as rows, and the one big action at the bottom.
  const statusHost = h('div', { class: 'estimate-next' });
  const answerHost = h('div');
  let bar = h('span', { class: 'mx-bar-slot', hidden: true });
  const row = (title, icon, tone, onClick, o = {}) => ui.listRow({ title, icon, tone, onClick, ...o });
  const drawStatus = () => {
    const cur = store.get('estimates', id) || doc;
    const st = cur.status;
    const signed = Boolean(cur.signatureId);
    const linked = linkedJob();
    const guidance = ctx.readOnly
      ? ['View quote', 'This estimate is available to view. Editing and sending require a plan with Estimates.']
      : st === 'superseded'
        ? ['Replaced by a revision', 'Use the latest agreed revision when planning or billing the work.']
        : signed
          ? ['Approval recorded', linked ? 'This signed version is kept unchanged. Open the linked job to follow the work.' : 'This signed version is kept unchanged. Keep its approval with the job records.']
          : st === 'accepted'
            ? [linked ? 'Plan the work' : 'Turn approval into a job', 'Open the job to choose dates and assign the crew.']
            : st === 'sent'
              ? ['Awaiting the customer', 'Record the customer’s decision when it arrives, or capture their signature together on this device.']
              : st === 'declined'
                ? ['Review the feedback', 'Return to draft to revise the scope and price before sending again.']
                : ['Review before sending', 'Preview the customer quote, then print it or email it when an email integration is connected.'];
    const tone = ctx.readOnly || st === 'superseded' ? 'neutral' : st === 'accepted' ? 'success' : st === 'sent' ? 'info' : st === 'declined' ? 'warning' : 'accent';
    const icon = { draft: 'file-text', sent: 'send', accepted: 'check', declined: 'x', superseded: 'copy' }[st] || 'file-text';
    ui.clear(statusHost).append(ui.statusCard({
      tone, icon, label: 'Quote next step',
      eyebrow: `${cap(st)} · ${money(docTotals(cur).totalCents)}`,
      title: guidance[0], meta: guidance[1],
      children: h('div', { class: 'stack' },
        h('div', { class: 'mx-status-chips' }, qboBadge(ctx, 'estimates', id, { detail: true, record: cur })),
        signed ? h('div', { class: 'money-signed', dataset: { signedBy: cur.signedName || '' } }, ui.icon('pen', 16), ` Signed by ${cur.signedName || 'the customer'} ${ui.fmtDateTime(cur.signedAt)}`) : null,
        cur.revisionOf ? h('div', { class: 'status-meta' }, 'Revises ', h('a', { href: '#/estimates/' + cur.revisionOf }, store.get('estimates', cur.revisionOf)?.number || 'an earlier estimate')) : null,
        !readOnly && st === 'draft' ? lookupAction(ctx, { entity: 'estimates', clientId: cur.clientId }) : null),
    }));

    // The one big action: send a draft, sign a sent quote, turn an approval into a job.
    const invoicing = !ctx.readOnly && ctx.auth.can('invoices') && on('invoices');
    let primary = null;
    if (!readOnly && st === 'draft') primary = { label: 'Mark sent', icon: 'send', onClick: markSent, dataset: { primary: 'send' } };
    else if (!readOnly && st === 'sent') primary = { label: 'Sign on this device', icon: 'pen', onClick: signHere, dataset: { primary: 'sign' } };
    else if (!readOnly && st === 'declined') primary = { label: 'Back to draft', icon: 'edit', onClick: () => setStatus('draft'), dataset: { primary: 'draft' } };
    else if (st === 'accepted' && linked) primary = { label: 'Open job', icon: 'briefcase', href: jobHref(linked), dataset: { primary: 'job' } };
    else if (st === 'accepted' && !readOnly) primary = { label: 'Create job', icon: 'briefcase', onClick: createJob, dataset: { primary: 'job' } };
    const next = primary ? ui.actionBar(primary) : h('span', { class: 'mx-bar-slot', hidden: true });
    bar.replaceWith(next);
    bar = next;

    // Everything else the customer's answer can be, as rows (never a wall of buttons).
    const isPrimary = (label) => primary?.label === label;
    const answers = !readOnly && st !== 'superseded' ? [
      st !== 'accepted' && !isPrimary('Sign on this device') ? row('Sign on this device', 'pen', 'amber', signHere, { subtitle: 'The customer signs on this screen' }) : null,
      st !== 'sent' && st !== 'accepted' && !isPrimary('Mark sent') ? row('Mark sent', 'send', 'blue', markSent) : null,
      st !== 'accepted' ? row('Record approval', 'check', 'green', () => accept(), { subtitle: 'Approved by phone, email or in person' }) : null,
      st !== 'accepted' ? row('Customer accepted by email', 'mail', 'teal', byEmail, { subtitle: 'Keep their reply as the evidence' }) : null,
      st !== 'declined' ? row('Declined', 'x', 'red', () => setStatus('declined'), { subtitle: 'The customer said no' }) : null,
      st !== 'draft' && !isPrimary('Back to draft') ? row('Back to draft', 'edit', 'gray', () => setStatus('draft')) : null,
    ].filter(Boolean) : [];
    const after = [
      !readOnly && (signed || st === 'accepted') && st !== 'superseded' ? row('Revise', 'copy', 'blue', revise, { subtitle: 'A new version; accepting it replaces this one' }) : null,
      st === 'accepted' && invoicing ? row('Create invoice', 'receipt', 'green', () => { save.flush(); nav('#/invoices/new?estimateId=' + id); }) : null,
      st === 'accepted' && invoicing ? row('New deposit invoice', 'dollar', 'amber', () => { save.flush(); nav(`#/invoices/new?kind=deposit&estimateId=${id}`); }) : null,
    ].filter(Boolean);
    ui.clear(answerHost).append(
      answers.length ? ui.listGroup({ header: st === 'draft' ? 'Or record the answer' : 'Customer’s answer', className: 'estimate-answers' }, answers) : '',
      after.length ? ui.listGroup({ header: 'Next', className: 'estimate-after' }, after) : '');
  };
  const setStatus = (st, extra = {}) => { save.write({ status: st, ...extra }, { summary: `${doc.number} → ${st}` }); drawStatus(); ui.toast(`${doc.number} marked ${st}`, 'success'); };
  // Sending runs the exemption check (Manitoba estimates warn, 2.9).
  const markSent = async () => { if (readOnly) return; save.flush(); if (!(await confirmSend(store.get('estimates', id) || doc, { collection: 'estimates' }))) return; setStatus('sent'); };
  const job = () => (doc.jobId ? store.get('jobs', doc.jobId) : null);
  // "Sign on this device" (4.2): the customer sees number, title, scope, total with tax, valid-until and notes.
  const signHere = () => {
    if (readOnly) return;
    save.flush();
    const cur = store.get('estimates', id) || doc;
    const t = docTotals(cur);
    signatureSheet(ui, {
      title: `Sign ${cur.number}`, job: job(), captureLocation: store.settings().tickets?.captureLocation !== false, askEmail: true,
      summary: h('div', { class: 'stack' }, h('div', { class: 'title' }, `${cur.number} · ${cur.title || ''}`),
        h('ul', { class: 'es-lines' }, (cur.lines || []).map((l) => h('li', null, `${l.qty ?? ''} ${l.description || ''}`.trim()))),
        h('div', { class: 'es-total' }, `Total with tax: ${money(t.totalCents)}`), cur.validUntil ? h('div', { class: 'muted' }, `Valid until ${ui.fmtDate(cur.validUntil)}`) : null,
        cur.notes ? h('p', { class: 'es-notes' }, cur.notes) : null),
      agreementText: 'I accept this estimate and the work it describes at the total shown.',
      onSigned: async (s) => {
        const sig = await buildSignature({ docType: 'estimate', doc: cur, jobId: cur.jobId || null, clientId: cur.clientId || null, ...s,
          capturedBy: { employeeId: ctx.auth.current().id || null, name: ctx.auth.who().name }, device: navigator.userAgent.slice(0, 120) });
        // The signature first, the estimate second, in the same tick (2.10).
        store.add('signatures', sig);
        save.write({ status: 'accepted', signatureId: sig.id, signedAt: sig.signedAt, signedName: sig.signerName, acceptedVia: 'signature' }, { summary: `${cur.number} signed` });
        queueSignatureFirst(store, sig.id, [{ coll: 'estimates', id }]);
        acceptSideEffects(store, store.get('estimates', id), ui);
        redraw();
        ui.toast(`${cur.number} signed by ${sig.signerName}`, 'success');
      },
    });
  };
  const byEmail = async () => {
    if (readOnly) return;
    save.flush();
    const r = await emailAcceptanceSheet(ui, { title: `${doc.number}: accepted by email` });
    if (!r) return;
    const cur = store.get('estimates', id) || doc;
    const sig = await buildSignature({ docType: 'estimate', doc: cur, method: 'email-reply', signerName: r.signerName, signerEmail: r.signerEmail, evidence: r.evidence,
      jobId: cur.jobId || null, clientId: cur.clientId || null, capturedBy: { employeeId: ctx.auth.current().id || null, name: ctx.auth.who().name } });
    store.add('signatures', sig);
    save.write({ status: 'accepted', signatureId: sig.id, signedAt: sig.signedAt, signedName: sig.signerName, acceptedVia: 'signature' }, { summary: `${cur.number} accepted by email` });
    queueSignatureFirst(store, sig.id, [{ coll: 'estimates', id }]);
    acceptSideEffects(store, store.get('estimates', id), ui);
    redraw();
  };
  // A signed or accepted estimate changes by a revision: a copy with revisionOf; accepting it supersedes this one.
  const revise = () => {
    if (readOnly) return;
    save.flush();
    const cur = store.get('estimates', id) || doc;
    const copy = { ...pick(cur), number: store.nextNumber('estimate'), status: 'draft', revisionOf: id, validUntil: ui.today(30), title: cur.title || '' };
    for (const k of ['signatureId', 'signedAt', 'signedName', 'acceptedVia']) delete copy[k];
    const c = store.add('estimates', copy);
    ui.toast(`Revision ${c.number} started`, 'success');
    nav('#/estimates/' + c.id);
  };
  const createJob = () => {
    if (readOnly) return;
    save.flush();
    // Reuse the linked job or an existing conversion, including a link received from sync.
    // Cross-device uniqueness still belongs to the server; this prevents repeat local creation.
    const existing = linkedJob();
    if (existing) { nav(jobHref(existing)); return existing; }
    const job = store.add('jobs', {
      number: store.nextNumber('job'), title: doc.title || 'New job', clientId: doc.clientId || null,
      address: doc.clientId ? (store.get('clients', doc.clientId)?.address || '') : '', status: 'scheduled',
      startDate: '', endDate: '', crewIds: [], estimateId: id, description: doc.notes || '', changeOrders: [],
    });
    save.write({ jobId: job.id });
    ui.toast(`Job ${job.number} created. Choose dates and assign the crew.`, 'success');
    nav(jobHref(job));
    return job;
  };
  const accept = () => {
    if (readOnly) return;
    const s = ui.openSheet({
      title: 'Record customer approval', dialog: true,
      body: h('p', { class: 'estimate-hint' }, `Record approval for ${doc.number} only after receiving it from the customer by email, phone or in person. This updates the estimate status; it does not capture a customer signature. Keep the original approval with your job records.`),
      actions: [
        ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
        ui.button('Record approval', { variant: 'primary', icon: 'check', onClick: () => {
          setStatus('accepted', { acceptedVia: 'manual' });
          acceptSideEffects(store, store.get('estimates', id), ui);
          if (doc.leadId && on('leads')) { const l = store.get('leads', doc.leadId); if (l && l.stage !== 'won') store.update('leads', l.id, { stage: 'won' }); }
          s.close();
        } }),
      ],
    });
  };

  const duplicate = () => {
    if (readOnly) return;
    save.flush();
    const copy = { ...pick(doc), number: store.nextNumber('estimate'), status: 'draft', title: `${doc.title || ''} (copy)`.trim(), validUntil: ui.today(30) };
    const c = store.add('estimates', copy);
    ui.toast(`Duplicated as ${c.number}`, 'success');
    nav('#/estimates/' + c.id);
  };
  const remove = async () => {
    if (readOnly) return;
    if (!(await ui.confirmDialog(`Delete estimate ${doc.number}? This can't be undone.`, { okLabel: 'Delete' }))) return;
    save.flush();
    store.remove('estimates', id);
    ui.toast('Estimate deleted');
    nav('#/estimates');
  };

  const client = clientName(store, doc.clientId);
  root.append(ui.page({
    title: doc.title || doc.number,
    subtitle: [doc.number, client].filter(Boolean).join(' · '),
    back: { href: '#/estimates', label: 'Estimates' },
    className: 'mx-page mx-doc estimate-page',
  },
  h('div', { class: 'estimate-experience' },
    statusHost,
    answerHost,
    h('div', { class: 'doc-layout' },
      h('div', { class: 'stack' },
        card(ui, { header: 'Customer & work' }, header),
        card(ui, { header: 'Scope & line items', className: 'estimate-scope' }, editor),
        !readOnly ? ui.listGroup({ className: 'estimate-add' },
          on('assemblies') ? row('Add assemblies', 'layers', 'teal', assemblyPicker, { subtitle: 'Count reusable kits of material and labour' }) : null,
          row('Residential circuits', 'home', 'orange', residentialChecklist, { subtitle: 'A checklist of the circuits a house needs' })) : null,
        card(ui, { header: 'Customer notes' }, h('div', { class: 'form-grid' }, notes)),
        pricing),
      h('aside', { class: 'doc-side stack', 'aria-label': 'Quote totals' },
        card(ui, { header: 'Quote total' }, totals, h('div', { class: 'form-grid estimate-tax-reason' }, noTax)),
        ui.listGroup({ header: 'This quote', className: 'estimate-more' },
          row('Preview quote', 'file-text', 'blue', preview, { subtitle: 'What the customer sees; print or email it' }),
          !readOnly ? row('Duplicate', 'copy', 'gray', duplicate) : null,
          doc.planSetId ? row('Source plan set', 'layers', 'orange', null, { href: '#/drawings?set=' + encodeURIComponent(doc.planSetId) })
            : doc.drawingId ? row('Source drawing', 'pen', 'orange', null, { href: '#/drawings/' + doc.drawingId }) : null,
          doc.leadId && on('leads') ? row('Lead', 'funnel', 'purple', null, { href: '#/leads' }) : null),
        !readOnly ? ui.listGroup({ className: 'mx-danger' }, ui.listRow({ title: 'Delete estimate', danger: true, onClick: remove })) : null))),
  bar));
  drawStatus();

  return () => save.stop();
}

/** Estimate fields the detail screen shows in its form: changed elsewhere, the screen is drawn again. */
const FORM_FIELDS = ['number', 'title', 'clientId', 'jobId', 'validUntil', 'labourRateCents', 'markupPct', 'taxes', 'taxPct', 'taxProvince', 'taxTreatment', 'taxNoneReason', 'notes', 'lines',
  'taxExemptNumber', 'taxExemptBasis', 'taxExemptDetails', 'exemptionConfirmed', 'signatureId'];

/** A copy's fields: never the id, timestamps, signature or revision link of the original. */
function pick(d) {
  const { id, createdAt, updatedAt, signatureId, signedAt, signedName, acceptedVia, revisionOf, ...rest } = d;
  void id; void createdAt; void updatedAt; void signatureId; void signedAt; void signedName; void acceptedVia; void revisionOf;
  return rest;
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);
