// Toolbox (#/toolbox, docs/modules/toolbox.md): every tool with its serial number and proof of purchase
// for the warranty, and where it is right now: in the shop, on a job, with a person, or at repair.
//   #/toolbox            all of them, by where they are     #/toolbox/tool/:id   one tool
//   #/toolbox/labels     QR stickers to print
// Everybody with jobs may look, sign out and bring back; adding, editing and selling is for the office
// and foremen. The server keeps every move, and never sends a price to the crew.
import { jobFocus, jobLabel, noteJobUse } from '../lib/job-focus.js';
import { toCSV } from '../lib/csv.js';
import { labelsPage, tagSheet } from '../lib/labels-ui.js';
import { billHref, pagedList, pickJob, searchSheet, shortDate, vendorNames } from '../lib/parts-ui.js';
import { photoStrip } from '../lib/safety-capture.js';
import { openScanner } from '../lib/scanner.js';
import { ensureShelfStyles, readCode } from '../lib/shelf-ui.js';
import { itemPath } from '../lib/shelf.js';
import { readPlate } from '../lib/plate-ui.js';
import { MOVE_LABEL, TOOL_CATEGORIES, TOOL_CSV, TOOL_STATUS_LABEL, TOOL_STATUS_TONE, byPlace, categoryFor, isOverdue, makeIn, moveTool, readToolList, sameSerial, statusOf, toolActions, toolAlerts, toolByCode, toolCsvRow, toolMatches, toolPath, toolSub, toolTitle, toolsWorth, warranty, whereIs, yearsOn } from '../lib/toolbox.js';

const overlay = () => document.querySelector('.sheet, .dialog');
const TILE = { in: 'green', out: 'orange', repair: 'purple', lost: 'red', sold: 'gray' };
const canMove = (ctx) => !ctx.readOnly && ctx.auth.can('jobs');
const canManage = (ctx) => !ctx.readOnly && ctx.auth.isManager();
const names = (store) => ({ jobName: (id) => { const j = store.get('jobs', id); return j ? jobLabel(j) : ''; }, personName: (id) => store.get('employees', id)?.name || '' });
const allTools = (store) => store.list('tools', null, { omit: ['photos'] });

export default {
  id: 'toolbox',
  title: 'Toolbox',
  icon: 'wrench',
  group: 'work',
  perm: 'jobs',
  render(root, ctx) {
    ensureShelfStyles();
    const [section, id] = ctx.params;
    if (section === 'tool' && id) return renderTool(root, ctx, decodeURIComponent(id));
    if (section === 'labels') return renderLabels(root, ctx);
    return renderHome(root, ctx);
  },
};

function keepCurrent(store, colls, draw) {
  let dirty = false, t = null;
  const offs = colls.map((c) => store.on(c, () => { clearTimeout(t); t = setTimeout(() => { if (overlay()) dirty = true; else draw(); }, 120); }));
  const obs = new MutationObserver(() => { if (dirty && !overlay()) { dirty = false; draw(); } });
  obs.observe(document.body, { childList: true });
  return () => { clearTimeout(t); offs.forEach((f) => f()); obs.disconnect(); };
}

// ---- moving tools ---------------------------------------------------------------------------------------

/** Save one change of place on each tool, with a line in its history. */
function move(ctx, tools, kind, opts = {}) {
  const { store, auth } = ctx;
  const who = auth.who(), at = new Date().toISOString();
  for (const t of tools) {
    const { patch, move: m } = moveTool(t, kind, { ...opts, at, by: who.id, byName: who.name });
    const rec = store.add('toolMoves', m);
    store.update('tools', t.id, { ...patch, lastMoveId: rec.id }, { summary: `${toolTitle(t)}: ${MOVE_LABEL[kind].toLowerCase()}` });
  }
}

/** Sign tools out: which ones, to which job or person, and when they should be back. */
export function signOutSheet(ctx, { tools = [], jobId = undefined, onDone } = {}) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const picked = new Map(tools.map((t) => [t.id, t]));
  const me = auth.who();
  const start = jobId === undefined ? jobFocus(store, auth) || null : jobId;
  let job = start && store.get('jobs', start) ? start : null, holderId = me.id && store.get('employees', me.id) ? me.id : null, holderName = holderId ? '' : me.name;
  const list = h('div'), to = h('div');
  const due = h('input', { type: 'date', class: 'mx-inline', 'aria-label': 'Back by', min: ui.today() });
  const go = ui.button('Sign out', { variant: 'primary', icon: 'check', onClick: () => save() });
  const label = () => { go.disabled = !picked.size || !(job || holderId || holderName); go.lastChild.textContent = picked.size > 1 ? `Sign out ${picked.size} tools` : 'Sign out'; };
  const add = (t) => { if (statusOf(t) === 'sold') return; picked.set(t.id, t); drawList(); };
  const drawList = () => {
    const n = names(store);
    ui.clear(list).append(ui.listGroup({ header: 'Tools' }, [...picked.values()].map((t) => ui.listRow({ icon: 'wrench', tone: TILE[statusOf(t)], title: toolTitle(t), subtitle: statusOf(t) === 'in' ? toolSub(t) || null : `Now: ${whereIs(t, n)}`, multiline: true, chevron: false, accessory: h('button', { type: 'button', class: 'shf-x', 'aria-label': `Leave out ${toolTitle(t)}`, onClick: () => { picked.delete(t.id); drawList(); } }, ui.icon('x', 18)) })),
      ui.listRow({ icon: 'plus', tone: 'green', title: picked.size ? 'Add another tool' : 'Pick a tool', chevron: false, dataset: { addTool: '1' }, onClick: async () => { const id = await pickTool(ctx, { exclude: [...picked.keys()] }); if (id) add(store.get('tools', id)); } }),
      ui.listRow({ icon: 'qr', tone: 'purple', title: 'Scan tools', chevron: false, onClick: () => openScanner(ui, { title: 'Scan each tool', continuous: true, hint: 'The sticker you printed, or the maker’s serial barcode.', onCode: (code) => { const t = toolByCode(code, allTools(store)); if (!t) { ui.toast('No tool has that code', 'warning', 2500); return; } add(t); ui.haptic('success'); ui.toast(toolTitle(t), 'success', 1500); } }) })));
    label();
  };
  const drawTo = () => {
    const j = job ? store.get('jobs', job) : null, who = holderId ? store.get('employees', holderId)?.name : holderName;
    ui.clear(to).append(ui.listGroup({ header: 'Where it is going' },
      ui.listRow({ icon: 'briefcase', tone: j ? 'orange' : 'gray', title: j ? jobLabel(j) : 'No job', value: 'Change', dataset: { outJob: '1' }, onClick: async () => { const id = await pickJob(ctx, { title: 'Which job?', current: job || '', noneLabel: 'No job', noneSub: 'Just with a person' }); if (id != null) { job = id || null; drawTo(); } } }),
      ui.listRow({ icon: 'user', tone: who ? 'blue' : 'gray', title: who || 'Nobody named', value: 'Change', dataset: { outWho: '1' }, onClick: async () => { const p = await pickPerson(ctx); if (p) { holderId = p.id; holderName = p.name; drawTo(); } } }),
      ui.listRow({ icon: 'calendar', tone: 'red', title: 'Back by', subtitle: 'Only if you want a reminder', multiline: true, chevron: false, accessory: due })));
    label();
  };
  function save() {
    if (go.disabled) return;
    move(ctx, [...picked.values()], 'out', { jobId: job, holderId, holderName, dueBack: due.value || null });
    if (job) noteJobUse(job);
    const j = job ? store.get('jobs', job) : null;
    ui.toast(`${picked.size === 1 ? toolTitle([...picked.values()][0]) : `${picked.size} tools`} signed out${j ? ` to ${jobLabel(j)}` : ''}`, 'success', 3000);
    s.close(); onDone?.();
  }
  const s = ui.openSheet({ title: 'Sign out tools', detent: 'large', body: h('div', { class: 'stack' }, list, to), actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), go] });
  s.el?.classList?.add('pt-grouped');
  drawList(); drawTo();
  return s;
}

function pickTool(ctx, { exclude = [] } = {}) {
  const { store, ui } = ctx;
  const no = new Set(exclude), n = names(store);
  const tools = allTools(store).filter((t) => !no.has(t.id) && statusOf(t) !== 'sold').sort((a, b) => (statusOf(a) === 'in' ? 0 : 1) - (statusOf(b) === 'in' ? 0 : 1) || toolTitle(a).localeCompare(toolTitle(b)));
  return searchSheet(ui, { title: 'Which tool?', placeholder: 'Name, maker or serial', emptyText: tools.length ? 'Try another word.' : 'Every tool is picked already.', search: (q) => tools.filter((t) => toolMatches(t, q, n)).slice(0, 100).map((t) => ({ id: t.id, title: toolTitle(t), subtitle: [toolSub(t), whereIs(t, n)].filter(Boolean).join(' · '), icon: 'wrench', tone: TILE[statusOf(t)] })) });
}

/** Somebody on the crew, or a typed name (a friend, a sub). { id, name } or null. */
async function pickPerson(ctx) {
  const { store, ui } = ctx;
  const crew = store.list('employees', (e) => e.active !== false).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const id = await searchSheet(ui, { title: 'Who has it?', placeholder: 'A name', search: (q) => [
    ...(q ? [{ id: `name:${q}`, title: `“${q}”`, subtitle: 'Somebody who isn’t on the crew list', icon: 'user', tone: 'gray' }] : [{ id: 'none', title: 'Nobody named', icon: 'x', tone: 'gray' }]),
    ...crew.filter((e) => String(e.name || '').toLowerCase().includes(q.toLowerCase())).map((e) => ({ id: e.id, title: e.name || 'No name', icon: 'user', tone: 'blue' }))] });
  if (id == null) return null;
  return id === 'none' ? { id: null, name: '' } : id.startsWith('name:') ? { id: null, name: id.slice(5) } : { id, name: '' };
}

async function bringIn(ctx, tools) {
  move(ctx, tools, 'in');
  ctx.ui.toast(tools.length === 1 ? `${toolTitle(tools[0])} is back in the shop` : `${tools.length} tools are back in the shop`, 'success', 3000);
}

// ---- the list ----------------------------------------------------------------------------------------------

let view = 'place';
function renderHome(root, ctx) {
  const { ui, store, auth, nav } = ctx;
  const { h } = ui;
  const el = h('div'), money = auth.seesMoney(), n = names(store);
  let q = '', show = 'all';
  const draw = () => {
    const today = ui.today(), all = allTools(store), live = all.filter((t) => statusOf(t) !== 'sold'), alerts = toolAlerts(all, today);
    ui.clear(el);
    if (!all.length) {
      el.append(ui.empty({ icon: 'wrench', title: 'No tools yet', text: canManage(ctx) ? 'Add each tool once, with its serial number and a photo of the plate before it wears off. Then sign it out to a job and everybody can see where it is.' : 'The office adds the tools. Then you can sign them out from here.', action: canManage(ctx) ? ui.button('Add a tool', { variant: 'primary', icon: 'plus', onClick: () => toolSheet(ctx) }) : null }));
      if (canManage(ctx)) el.append(ui.listGroup({ footer: 'One tool on each line. Names, makers, models and serial numbers are picked out for you to check.' }, ui.listRow({ icon: 'list', tone: 'blue', title: 'Paste the list from your notes', dataset: { pasteTools: '1' }, onClick: () => pasteSheet(ctx) })));
      return;
    }
    const out = live.filter((t) => statusOf(t) === 'out');
    el.append(ui.statusCard({ tone: alerts.lost.length || alerts.overdue.length ? 'warning' : 'info', icon: 'wrench', eyebrow: 'Tools', title: `${live.length} tool${live.length === 1 ? '' : 's'}, ${out.length} out`, dataset: { tools: String(live.length), out: String(out.length) },
      meta: [money && toolsWorth(all) ? `${ui.fmtMoney(toolsWorth(all))} paid for them` : null, alerts.overdue.length ? `${alerts.overdue.length} late back` : null, alerts.lost.length ? `${alerts.lost.length} missing` : null, alerts.warranty.length ? `${alerts.warranty.length} warranty ending soon` : null].filter(Boolean).join(' · ') || 'Nothing is late or missing' }));
    const tests = { all: (t) => statusOf(t) !== 'sold', out: (t) => statusOf(t) === 'out', attention: (t) => isOverdue(t, today) || ['lost', 'repair'].includes(statusOf(t)) || warranty(t, today).state === 'soon', sold: (t) => statusOf(t) === 'sold' };
    const want = live.filter(tests.attention).length, gone = all.length - live.length;
    if (show === 'sold' && !gone) show = 'all';
    el.append(ui.segmented([{ id: 'all', label: 'All' }, { id: 'out', label: 'Out', count: out.length }, { id: 'attention', label: 'Check', count: want }, ...(gone ? [{ id: 'sold', label: 'Gone' }] : [])], show, (v) => { show = v; draw(); }, { label: 'Which tools', className: 'fd-seg' }));
    const rows = all.filter((t) => tests[show](t) && toolMatches(t, q, n));
    if (!rows.length) { el.append(ui.empty({ compact: true, icon: q ? 'search' : 'check', title: q ? 'No tool matches' : show === 'out' ? 'Every tool is in the shop' : 'Nothing to check', text: q ? 'Try a name, a maker or part of the serial number.' : null })); return; }
    const row = (t) => {
      const s = statusOf(t), w = warranty(t, today), late = isOverdue(t, today);
      return ui.listRow({ icon: 'wrench', tone: TILE[s], title: toolTitle(t), multiline: true, href: toolPath(t.id), dataset: { tool: t.id },
        subtitle: [toolSub(t), view === 'kind' || s === 'lost' || (s === 'out' && t.jobId && (t.holderId || t.holderName)) ? whereIs(t, view === 'kind' || s === 'lost' ? n : { ...n, jobName: () => '' }).replace(/^a job that was removed · /, '') : s === 'in' ? t.home : null, t.dueBack && s === 'out' ? `back ${shortDate(ui, t.dueBack)}` : null].filter(Boolean).join(' · ') || null,
        badge: late ? ui.badge('Late', 'danger') : w.state === 'soon' ? ui.badge('Warranty ending', 'warning') : null,
        swipe: !canMove(ctx) ? [] : s === 'in' ? [{ label: 'Sign out', icon: 'send', tone: 'accent', onClick: () => signOutSheet(ctx, { tools: [t] }) }] : s === 'out' || s === 'repair' ? [{ label: 'Bring in', icon: 'undo', tone: 'success', onClick: () => bringIn(ctx, [t]) }] : [] });
    };
    const by = h('select', { class: 'mx-inline', 'aria-label': 'Group by' }, [['place', 'Where they are'], ['kind', 'Kind of tool']].map(([v, l]) => h('option', { value: v, selected: v === view }, l)));
    by.addEventListener('change', () => { view = by.value; draw(); });
    el.append(h('div', { class: 'pt-head-row shf-by' }, h('span', null, 'Grouped by'), by));
    const groups = view === 'kind' ? [...new Set(rows.map((t) => t.category || 'Other'))].sort((a, b) => TOOL_CATEGORIES.indexOf(a) - TOOL_CATEGORIES.indexOf(b)).map((c) => ({ name: c, tools: rows.filter((t) => (t.category || 'Other') === c).sort((a, b) => toolTitle(a).localeCompare(toolTitle(b))) })) : byPlace(rows, n);
    for (const g of groups) {
      el.append(pagedList(ui, g.tools, row, { header: `${g.name} (${g.tools.length})` }));
      if (g.jobId && g.tools.length > 1 && canMove(ctx)) el.append(h('div', { class: 'shf-all' }, ui.button(`Bring all ${g.tools.length} back`, { icon: 'undo', size: 'sm', onClick: async () => { if (await ui.confirmDialog(`${g.tools.map(toolTitle).join(', ')} go back in the shop.`, { title: `Bring all ${g.tools.length} back?`, okLabel: 'Bring them back', danger: false })) { bringIn(ctx, g.tools); draw(); } } })));
    }
  };
  draw();
  const scan = () => openScanner(ui, { title: 'Scan a tool', hint: 'The sticker you printed, or the maker’s serial barcode.', onCode: (code) => {
    const hit = readCode(store, code);
    if (hit?.tool) { nav(toolPath(hit.tool.id)); return; }
    if (hit?.item && ctx.on('shelf')) { nav(itemPath(hit.item.id)); return; }
    if (canManage(ctx) && !/^https?:/i.test(code)) toolSheet(ctx, null, { serial: String(code).slice(0, 60) }); else ui.toast('No tool has that code', 'warning', 3000);
  } });
  root.append(ui.page({ title: 'Toolbox', subtitle: 'Every tool, its serial number, and where it is', className: 'shf-page', search: ui.searchField({ placeholder: 'Drill, Milwaukee, a serial, a job', label: 'Search tools', onInput: (v) => { q = v; draw(); } }), trailing: [ui.navButton({ icon: 'more', label: 'More', onClick: () => moreSheet(ctx) })] }, el,
    canMove(ctx) ? ui.actionBar({ label: 'Sign out', icon: 'send', onClick: () => signOutSheet(ctx), dataset: { primary: 'sign-out' } }, { label: 'Scan', icon: 'qr', onClick: scan }, canManage(ctx) ? { label: 'Add', icon: 'plus', onClick: () => toolSheet(ctx), dataset: { add: 'tool' } } : null) : null));
  return keepCurrent(store, ['tools', 'jobs', 'employees'], draw);
}

function moreSheet(ctx) {
  const { ui, store, auth, nav } = ctx;
  const go = (f) => () => { s.close(); f(); };
  const csv = () => ui.download('tools.csv', `\uFEFF${toCSV([TOOL_CSV, ...allTools(store).sort((a, b) => toolTitle(a).localeCompare(toolTitle(b))).map((t) => toolCsvRow(t, { ...names(store), vendorName: (id) => vendorNames(store).get(id) || '', money: auth.seesMoney() }))])}`, 'text/csv');
  const s = ui.openSheet({ title: 'Toolbox', body: ui.listGroup({},
    canManage(ctx) ? ui.listRow({ icon: 'list', tone: 'blue', title: 'Paste a list from your notes', subtitle: 'Add many tools at once', onClick: go(() => pasteSheet(ctx)) }) : null,
    ui.listRow({ icon: 'printer', tone: 'gray', title: 'Print labels', subtitle: 'A QR sticker for each tool', onClick: go(() => nav('#/toolbox/labels')) }),
    ui.listRow({ icon: 'download', tone: 'gray', title: 'Download the list', subtitle: 'With serial numbers, for insurance or a claim', onClick: go(csv) })) });
  s.el?.classList?.add('pt-grouped');
}

// ---- one tool --------------------------------------------------------------------------------------------------

function renderTool(root, ctx, id) {
  const { ui, store, auth } = ctx;
  const { h } = ui;
  const wrap = h('div'), n = names(store), money = auth.seesMoney();
  root.append(wrap);
  const back = { href: '#/toolbox', label: 'Toolbox' };
  const draw = () => {
    const t = store.get('tools', id), today = ui.today();
    ui.clear(wrap);
    if (!t) { wrap.append(ui.page({ title: 'Not found', back }, ui.empty({ icon: 'wrench', title: 'This tool is gone', text: 'It was removed from the toolbox.', action: ui.button('Toolbox', { href: '#/toolbox' }) }))); return; }
    const s = statusOf(t), w = warranty(t, today), late = isOverdue(t, today), acts = canMove(ctx) ? toolActions(t, { manager: canManage(ctx) }) : [];
    const bill = t.billId && auth.can('invoices') ? store.get('bills', t.billId) : null;
    const bought = [t.purchaseDate ? shortDate(ui, t.purchaseDate) : null, vendorNames(store).get(t.vendorId) || t.boughtFrom, t.invoiceNumber ? `invoice ${t.invoiceNumber}` : null].filter(Boolean).join(' · ');
    const history = store.list('toolMoves', (m) => m.toolId === t.id).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const act = { in: { label: 'Bring in', icon: 'undo', onClick: () => { bringIn(ctx, [t]); draw(); } }, out: { label: s === 'out' ? 'Move it' : 'Sign out', icon: 'send', onClick: () => signOutSheet(ctx, { tools: [t], onDone: draw }) }, found: { label: 'Found it', icon: 'check', onClick: () => { move(ctx, [t], 'found'); ui.toast('Good. It is in the shop again.', 'success'); draw(); } } };
    const main = acts.find((a) => act[a]);
    const more = [
      acts.includes('out') && main !== 'out' ? ui.listRow({ icon: 'send', tone: 'orange', title: 'Send it to another job or person', onClick: act.out.onClick }) : null,
      acts.includes('repair') ? ui.listRow({ icon: 'settings', tone: 'purple', title: 'Send for repair', onClick: async () => { const note = await ui.promptDialog('Where is it going, or what is wrong with it?', { title: 'Send for repair', okLabel: 'Save' }); if (note != null) { move(ctx, [t], 'repair', { note }); draw(); } } }) : null,
      acts.includes('lost') ? ui.listRow({ icon: 'alert', tone: 'red', title: 'It’s missing', onClick: async () => { const note = await ui.promptDialog('Where was it last seen?', { title: 'Report it missing', okLabel: 'Save' }); if (note != null) { move(ctx, [t], 'lost', { note }); draw(); } } }) : null,
      acts.includes('sold') ? ui.listRow({ icon: 'trash', tone: 'gray', title: 'Sold or scrapped', onClick: async () => { const note = await ui.promptDialog('What happened to it?', { title: 'Sold or scrapped', okLabel: 'Save' }); if (note != null) { move(ctx, [t], 'sold', { note }); draw(); } } }) : null].filter(Boolean);
    const copy = async () => { try { await navigator.clipboard.writeText(t.serial); ui.toast('Serial number copied', 'success'); } catch { ui.toast(t.serial, 'info', 6000); } };
    wrap.append(ui.page({ title: toolTitle(t), subtitle: [t.make, t.model].filter(Boolean).join(' ') || null, back, className: 'shf-item is-reading', trailing: [canManage(ctx) ? ui.navButton({ text: 'Edit', label: 'Edit', onClick: () => toolSheet(ctx, t) }) : null].filter(Boolean), actions: [canManage(ctx) ? ui.button('Edit', { icon: 'pencil', onClick: () => toolSheet(ctx, t) }) : null].filter(Boolean) },
      ui.statusCard({ tone: late || s === 'lost' ? 'danger' : TOOL_STATUS_TONE[s] || 'info', icon: 'wrench', eyebrow: late ? 'Late back' : 'Where it is', title: whereIs(t, n), dataset: { toolStatus: s }, meta: [t.outAt && s !== 'in' ? `since ${shortDate(ui, ui.localDay(t.outAt))}` : null, t.dueBack ? `due back ${shortDate(ui, t.dueBack)}` : null, s === 'out' ? t.placeNote : null].filter(Boolean).join(' · ') || null }),
      ui.listGroup({ header: 'For the warranty' },
        ui.listRow({ icon: 'id-card', tone: 'blue', title: t.serial || 'No serial number yet', subtitle: 'Serial number', accessory: t.serial ? ui.button('Copy', { size: 'sm', onClick: copy }) : null, chevron: false, onClick: !t.serial && canManage(ctx) ? () => toolSheet(ctx, t) : null, dataset: { serial: t.serial || '' } }),
        ui.listRow({ icon: 'shield-check', tone: w.state === 'over' ? 'gray' : w.state === 'soon' ? 'orange' : 'green', title: w.state === 'none' ? 'No warranty date' : w.state === 'over' ? `Warranty ended ${shortDate(ui, w.end)}` : `Warranty to ${shortDate(ui, w.end)}`, subtitle: [w.state === 'soon' ? `${w.days} day${w.days === 1 ? '' : 's'} left` : null, t.warrantyNote].filter(Boolean).join(' · ') || null }),
        ui.listRow({ icon: 'receipt', tone: 'teal', title: bought || 'No proof of purchase yet', subtitle: bought ? (bill ? 'Bought, on the invoice filed here' : 'Bought') : null, value: money && Number.isInteger(t.priceCents) ? ui.fmtMoney(t.priceCents) : null, href: bill ? billHref(bill.id) : null, multiline: true })),
      t.photos?.length ? h('section', { class: 'ios-group' }, h('div', { class: 'ios-group-header' }, h('h2', null, 'Photos')), h('div', { class: 'fd-card' }, photoStrip({ photos: t.photos, readOnly: true }))) : null,
      t.home || t.tag || t.category || t.notes ? ui.listGroup({ header: 'Details' }, t.home ? ui.listRow({ icon: 'home', tone: 'gray', title: t.home, subtitle: 'Where it lives in the shop' }) : null, t.tag ? ui.listRow({ icon: 'qr', tone: 'gray', title: t.tag, subtitle: 'Your number on it' }) : null, t.category ? ui.listRow({ icon: 'folder', tone: 'gray', title: t.category }) : null, t.notes ? ui.listRow({ icon: 'pen', tone: 'gray', title: t.notes, multiline: true }) : null) : null,
      more.length ? ui.listGroup({}, more) : null,
      history.length ? pagedList(ui, history, (m) => ui.listRow({ icon: { out: 'send', in: 'undo', repair: 'settings', lost: 'alert', found: 'check', sold: 'trash', add: 'plus' }[m.kind] || 'info', tone: { out: 'orange', in: 'green', found: 'green', lost: 'red', repair: 'purple' }[m.kind] || 'gray', multiline: true, dataset: { toolMove: m.id },
        title: [MOVE_LABEL[m.kind] || 'Changed', m.kind === 'out' ? [m.jobId ? n.jobName(m.jobId) || 'a job that was removed' : null, (m.holderId && n.personName(m.holderId)) || m.holderName].filter(Boolean).join(' · ') : null].filter(Boolean).join(': '), subtitle: [ui.fmtDateTime(m.at), m.byName ? `by ${m.byName}` : null, m.note].filter(Boolean).join(' · ') }), { header: 'Where it has been', step: 12 }) : null,
      ui.listGroup({ header: 'Label' }, ui.listRow({ icon: 'qr', tone: 'purple', title: 'Print its sticker', href: `#/toolbox/labels?id=${encodeURIComponent(t.id)}` }), ui.listRow({ icon: 'phone', tone: 'purple', title: 'Put it on an NFC tag', onClick: () => tagSheet(ctx, { path: toolPath(t.id), name: toolTitle(t) }) })),
      main ? ui.actionBar({ ...act[main], dataset: { primary: `tool-${main}` } }) : null));
  };
  draw();
  return keepCurrent(store, ['tools', 'toolMoves', 'jobs'], draw);
}

/** Add a tool, or change its details. `from` fills it in (a scan, a line of an invoice). */
export function toolSheet(ctx, tool = null, from = {}, { onSaved } = {}) {
  const { ui, store, auth } = ctx;
  const { h } = ui;
  const t = { ...from, ...(tool || {}) }, photos = (t.photos || []).map((p) => ({ ...p })), money = auth.seesMoney();
  const vendors = [...vendorNames(store)].sort((a, b) => a[1].localeCompare(b[1]));
  const f = (name) => form.querySelector(`[name="${name}"]`);
  const twin = h('p', { class: 'fd-hint shf-warn', role: 'status' });
  const checkTwin = () => { const same = sameSerial(f('serial').value, allTools(store), tool?.id); twin.textContent = same ? `${toolTitle(same)} already has this serial number.` : ''; };
  const plate = h('div', { class: 'shf-plate' }, ui.button('Read the plate with the camera', { icon: 'image', variant: 'primary', onClick: async () => {
    const got = await readPlate(ctx);
    if (!got) return;
    if (got.photo && photos.length < 6) { photos.push(got.photo); strip.replaceChildren(photoStrip({ photos, max: 6, label: 'Add photo', toast: ui.toast })); }
    const set = (name, v) => { if (v && !f(name).value) f(name).value = v; };
    if (got.serial) f('serial').value = got.serial;
    set('model', got.model); set('make', got.make);
    if (!f('name').value && got.make) f('name').focus();
    checkTwin();
    ui.toast(got.serial ? `Serial number ${got.serial}. Check it against the plate.` : 'The photo is kept. Type the serial number under it.', got.serial ? 'success' : 'info', 5000);
  } }), h('p', { class: 'fd-hint' }, 'Do it now, before the print wears off: the photo stays with the tool.'));
  const strip = h('div', null, photoStrip({ photos, max: 6, label: 'Add photo', toast: ui.toast }));
  const years = h('div', { class: 'shf-years' }, h('span', { class: 'fd-hint' }, 'From the day you bought it:'), [1, 2, 3, 5].map((y) => ui.button(`${y} year${y === 1 ? '' : 's'}`, { size: 'sm', onClick: () => { const d = f('purchaseDate').value || ui.today(); f('purchaseDate').value ||= d; f('warrantyEnd').value = yearsOn(d, y); } })));
  const main = ui.formGrid([
    { label: 'What is it', name: 'name', value: t.name || '', required: true, span: true, placeholder: 'Hammer drill' },
    { label: 'Serial number', name: 'serial', value: t.serial || '' },
    { label: 'Maker', name: 'make', value: t.make || '', placeholder: 'Milwaukee' },
    { label: 'Model', name: 'model', value: t.model || '' },
    { label: 'Kind', name: 'category', type: 'select', value: t.category || '', options: [{ value: '', label: 'Pick one' }, ...TOOL_CATEGORIES] },
  ]);
  const buy = ui.formGrid([
    { label: 'Bought on', name: 'purchaseDate', type: 'date', value: t.purchaseDate || '' },
    { label: 'Warranty ends', name: 'warrantyEnd', type: 'date', value: t.warrantyEnd || '' },
    { label: 'Bought from', name: 'vendorId', type: 'select', value: t.vendorId || '', options: [{ value: '', label: 'Somewhere else' }, ...vendors.map(([value, label]) => ({ value, label }))] },
    { label: 'Store, if not in the list', name: 'boughtFrom', value: t.boughtFrom || '' },
    { label: 'Invoice or receipt number', name: 'invoiceNumber', value: t.invoiceNumber || '' },
    ...(money ? [{ label: 'What you paid', name: 'priceCents', type: 'money', value: Number.isInteger(t.priceCents) ? t.priceCents : null }] : []),
    { label: 'Warranty note', name: 'warrantyNote', value: t.warrantyNote || '', span: true, placeholder: 'Registered online, battery is 3 years' },
  ]);
  const rest = ui.formGrid([
    { label: 'Where it lives in the shop', name: 'home', value: t.home || '', placeholder: 'Red cabinet, van 2' },
    { label: 'Your number on it', name: 'tag', value: t.tag || '' },
    { label: 'Notes', name: 'notes', type: 'textarea', rows: 2, value: t.notes || '', span: true },
  ]);
  const card = (header, ...kids) => h('section', { class: 'ios-group fd-group' }, header ? h('div', { class: 'ios-group-header' }, h('h2', null, header)) : null, h('div', { class: 'fd-card' }, kids));
  const form = h('form', { class: 'stack fd-sheet', onSubmit: (e) => { e.preventDefault(); save(); } }, tool?.serial ? null : card(null, plate), card(null, main, twin), card('Bought and warranty', buy, years), card('Photos', strip, h('p', { class: 'fd-hint' }, 'The plate, the tool and the receipt.')), card('In the shop', rest),
    tool ? ui.listGroup({ className: 'fd-danger' }, ui.listRow({ title: 'Delete this tool', danger: true, onClick: remove })) : null, h('button', { type: 'submit', hidden: true }));
  f('serial').addEventListener('input', checkTwin);
  f('name').addEventListener('change', () => { const v = f('name').value; if (!f('make').value) f('make').value = makeIn(v); if (!f('category').value) f('category').value = categoryFor(v); });
  const s = ui.openSheet({ title: tool ? toolTitle(tool) : 'New tool', detent: 'large', body: form, actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), ui.button(tool ? 'Save' : 'Add tool', { variant: 'primary', icon: 'check', onClick: save })] });
  s.el?.classList?.add('pt-grouped');
  checkTwin();
  async function remove() {
    if (!(await ui.confirmDialog('Its serial number, photos and history go too. If it was sold or scrapped, mark it that way instead and keep the record.', { title: 'Delete this tool?', okLabel: 'Delete' }))) return;
    store.remove('tools', tool.id); s.close(); ui.toast('Tool deleted'); ctx.nav('#/toolbox');
  }
  function save() {
    if (!form.reportValidity()) return;
    const v = ui.readForm(form), blank = (x) => (String(x || '').trim() || null);
    const rec = { name: v.name.trim().slice(0, 120), make: blank(v.make), model: blank(v.model), serial: blank(v.serial)?.slice(0, 60) || null, category: v.category || categoryFor(v.name), purchaseDate: v.purchaseDate || null, warrantyEnd: v.warrantyEnd || null, vendorId: v.vendorId || null, boughtFrom: blank(v.boughtFrom), invoiceNumber: blank(v.invoiceNumber), warrantyNote: blank(v.warrantyNote), home: blank(v.home), tag: blank(v.tag), notes: blank(v.notes), photos, ...(money ? { priceCents: form.querySelector('[name=priceCents]').value === '' ? null : v.priceCents } : {}) };
    if (!rec.name) { ui.toast('Say what it is', 'error'); return; }
    if (tool) { store.update('tools', tool.id, rec); ui.toast('Saved', 'success'); } else {
      const made = addTool(ctx, { ...rec, billId: from.billId || null });
      ui.toast(`${toolTitle(made)} is in the toolbox`, 'success', 3000);
      onSaved?.(made);
    }
    s.close();
  }
  return s;
}

/** Save a new tool with the first line of its history. */
export function addTool(ctx, rec) {
  const { store, auth } = ctx;
  const who = auth.who(), made = store.add('tools', { status: 'in', jobId: null, holderId: null, holderName: null, ...rec });
  store.add('toolMoves', { toolId: made.id, kind: 'add', at: new Date().toISOString(), jobId: null, holderId: null, note: '', by: who.id, byName: String(who.name || '').slice(0, 80) });
  return made;
}

/** The list somebody keeps in their phone's notes, read into tools to check before they are added. */
function pasteSheet(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const box = h('textarea', { class: 'input shf-paste', rows: 8, 'aria-label': 'Your list', placeholder: 'Milwaukee hammer drill 2904-20 SN J47AD2154\nDeWalt laser DW088K\n8 ft ladder' }), found = h('div'), off = new Set();
  let tools = [];
  const go = ui.button('Add', { variant: 'primary', icon: 'check', onClick: () => {
    const list = tools.filter((_, i) => !off.has(i));
    for (const t of list) addTool(ctx, { ...t, model: t.model || null, make: t.make || null, serial: t.serial || null, home: t.home || null });
    ui.toast(`${list.length} tool${list.length === 1 ? '' : 's'} added`, 'success', 3000); s.close();
  } });
  const draw = () => {
    const have = allTools(store);
    tools = readToolList(box.value);
    for (const i of off) if (i >= tools.length) off.delete(i);
    const n = tools.filter((_, i) => !off.has(i)).length;
    go.disabled = !n; go.lastChild.textContent = n ? `Add ${n} tool${n === 1 ? '' : 's'}` : 'Add';
    ui.clear(found);
    if (tools.length) found.append(ui.listGroup({ header: 'What was read', footer: 'Serial numbers and photos can be added to each tool after.' }, tools.map((t, i) => {
      const tick = h('input', { type: 'checkbox', checked: !off.has(i), class: 'shf-tick', 'aria-label': `Add ${t.name}` }), twin = sameSerial(t.serial, have);
      tick.addEventListener('change', () => { if (tick.checked) off.delete(i); else off.add(i); draw(); });
      return ui.listRow({ title: t.name, multiline: true, subtitle: [t.make, t.model, t.serial ? `S/N ${t.serial}` : null, t.home, t.category].filter(Boolean).join(' · '), badge: twin ? ui.badge('Already here', 'warning') : null, accessory: tick, chevron: false, dataset: { read: String(i) } });
    })));
  };
  box.addEventListener('input', () => { off.clear(); draw(); readToolList(box.value).forEach((t, i) => { if (sameSerial(t.serial, allTools(store))) off.add(i); }); if (off.size) draw(); });
  const s = ui.openSheet({ title: 'Paste your list', subtitle: 'One tool on each line', detent: 'large', body: h('div', { class: 'stack' }, box, found), actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), go] });
  s.el?.classList?.add('pt-grouped');
  draw();
}

function renderLabels(root, ctx) {
  const { store, query } = ctx;
  const list = allTools(store).filter((t) => statusOf(t) !== 'sold').sort((a, b) => toolTitle(a).localeCompare(toolTitle(b))).map((t) => ({ id: t.id, path: toolPath(t.id), big: t.tag || '', name: toolTitle(t), sub: [t.model, t.serial ? `S/N ${t.serial}` : null].filter(Boolean).join(' · '), group: t.category || 'Other' }));
  const company = store.settings().company?.name;
  labelsPage(root, ctx, { title: 'Tool labels', back: query.id ? { href: toolPath(query.id), label: 'Tool' } : { href: '#/toolbox', label: 'Toolbox' }, rows: company ? list.map((r) => ({ ...r, sub: [r.sub, company].filter(Boolean).join(' · ') })) : list, only: query.id || null, groups: [...new Set(list.map((r) => r.group))].sort(), empty: { icon: 'wrench', title: 'No tools yet', text: 'Add a tool first.' } });
}
