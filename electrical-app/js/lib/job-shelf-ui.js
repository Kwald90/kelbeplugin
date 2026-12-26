// What a job took off the shelf and which tools are on it, on the job's Material section (docs/modules/shelf.md,
// docs/modules/toolbox.md). Costs show to people who may see job money.
import { bringBack, canTake, ensureShelfStyles, amount, stepper, takeSheet } from './shelf-ui.js';
import { itemPath, stillOut } from './shelf.js';
import { shelfUses } from './parts.js';
import { shortDate } from './parts-ui.js';
import { TOOL_STATUS_LABEL, TOOL_STATUS_TONE, isOverdue, statusOf, toolPath, toolSub, toolTitle } from './toolbox.js';

const canMoveTools = (ctx) => !ctx.readOnly && ctx.auth.can('jobs');

/** How many things from the shelf and tools a job has, for the section's badge. */
export function jobShelfCount(ctx, jobId) {
  const { store } = ctx;
  return (ctx.on('shelf') ? shelfByItem(ctx, jobId).filter((r) => r.qty > 0).length : 0) + (ctx.on('toolbox') ? store.count('tools', (t) => t.jobId === jobId && statusOf(t) === 'out') : 0);
}

/** One row per item with what is still on the job: [{ itemId, name, unit, qty, cents, last, moves }]. */
function shelfByItem({ store }, jobId) {
  const rows = new Map();
  for (const u of shelfUses({ stockMoves: store.list('stockMoves', (m) => m.jobId === jobId), items: store.list('items') }, { jobId })) {
    const r = rows.get(u.itemId) || { itemId: u.itemId, name: u.name, unit: u.unit, qty: 0, cents: 0, last: '', moves: [] };
    r.qty = Math.round((r.qty + u.qty) * 1000) / 1000; r.cents += u.cents; if (u.date > r.last) r.last = u.date;
    if (!u.back) r.moves.push(u.moveId);
    rows.set(u.itemId, r);
  }
  return [...rows.values()].sort((a, b) => (b.qty > 0) - (a.qty > 0) || a.name.localeCompare(b.name));
}

/** The groups for the job's Material section. `money` shows what the items cost. */
export function jobShelfGroups(ctx, job, { money = false } = {}) {
  const { ui, store } = ctx;
  ensureShelfStyles();
  const out = [];
  if (ctx.on('shelf')) {
    const rows = shelfByItem(ctx, job.id), cents = rows.reduce((s, r) => s + r.cents, 0);
    out.push(ui.listGroup({ header: 'From the shelf', footer: rows.length ? (money ? `${ui.fmtMoney(cents)} of shelf stock on this job, before tax. Tap one to bring some back.` : 'Tap one to bring some back.') : 'What you take off the shelf for this job is listed here, and its cost goes on the job.' },
      canTake(ctx) ? ui.listRow({ icon: 'minus', tone: 'orange', title: 'Take from the shelf', dataset: { jobTake: '1' }, onClick: () => takeSheet(ctx, { jobId: job.id }) }) : null,
      rows.map((r) => ui.listRow({ icon: 'layers', tone: r.qty > 0 ? 'green' : 'gray', title: r.name, multiline: true, subtitle: [r.qty > 0 ? amount(r.qty, r) : 'All brought back', shortDate(ui, r.last), money && r.cents ? ui.fmtMoney(r.cents) : null].filter(Boolean).join(' · '), dataset: { jobShelf: r.itemId }, onClick: r.qty > 0 && canTake(ctx) ? () => backSheet(ctx, job, r) : null, href: r.qty > 0 && canTake(ctx) ? null : r.itemId && store.get('items', r.itemId) ? itemPath(r.itemId) : null }))));
  }
  if (ctx.on('toolbox')) {
    const tools = store.list('tools', (t) => t.jobId === job.id && ['out', 'lost'].includes(statusOf(t)), { omit: ['photos'] }).sort((a, b) => toolTitle(a).localeCompare(toolTitle(b))), today = ui.today();
    out.push(ui.listGroup({ header: 'Tools on this job', footer: tools.length ? null : 'Sign tools out to this job and everyone can see where they are.' },
      canMoveTools(ctx) ? ui.listRow({ icon: 'wrench', tone: 'orange', title: 'Bring tools to this job', dataset: { jobTools: '1' }, onClick: async () => { const { signOutSheet } = await import('../modules/toolbox.js'); signOutSheet(ctx, { jobId: job.id }); } }) : null,
      tools.map((t) => ui.listRow({ icon: 'wrench', tone: statusOf(t) === 'lost' ? 'red' : 'blue', title: toolTitle(t), subtitle: [(t.holderId && store.get('employees', t.holderId)?.name) || t.holderName || null, toolSub(t) || null, t.dueBack ? `due back ${shortDate(ui, t.dueBack)}` : null].filter(Boolean).join(' · ') || null, badge: isOverdue(t, today) ? ui.badge('Late', 'warning') : statusOf(t) === 'lost' ? ui.badge(TOOL_STATUS_LABEL.lost, TOOL_STATUS_TONE.lost) : null, href: toolPath(t.id), dataset: { jobTool: t.id } }))));
  }
  return out;
}

/** Bring some of an item back from the job: the newest take first, so each goes back at what it cost. */
function backSheet(ctx, job, r) {
  const { ui, store, nav } = ctx;
  let n = r.qty;
  const go = ui.button('Bring back', { variant: 'primary', icon: 'check', onClick: async () => {
    if (!(n > 0)) return;
    go.disabled = true;
    const moves = r.moves.map((id) => store.get('stockMoves', id)).filter(Boolean).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    let left = n;
    for (const m of moves) {
      const can = Math.min(left, stillOut(m, store.list('stockMoves', (x) => x.reversesId === m.id)));
      if (can <= 0) continue;
      if (!(await bringBack(ctx, m, can))) break;
      left = Math.round((left - can) * 1000) / 1000;
      if (left <= 0) break;
    }
    if (left < n) s.close(); else go.disabled = false;
  } });
  const s = ui.openSheet({ title: r.name, subtitle: `${amount(r.qty, r)} on ${job.number || 'this job'}`, body: ui.h('div', null,
    ui.listGroup({ footer: 'It goes back on the shelf and its cost comes off this job.' }, ui.listRow({ title: 'Bring back', chevron: false, accessory: stepper(ui, n, (v) => { n = Math.min(v, r.qty); go.disabled = !(v > 0 && v <= r.qty); }, { label: 'Bring back' }) })),
    r.itemId && store.get('items', r.itemId) ? ui.listGroup({}, ui.listRow({ icon: 'layers', tone: 'blue', title: 'Open it in shelf stock', onClick: () => { s.close(); nav(itemPath(r.itemId)); } })) : null),
  actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), go] });
}
