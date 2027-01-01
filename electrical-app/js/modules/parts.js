// Parts & prices (#/parts, docs/modules/parts.md): drop in any supplier's invoice, check what was read,
// file it on a job (or line by line on several), and see every part's price over time and every job's cost.
//   #/parts                    add invoices, the ones to check, the latest filed
//   #/parts/pay                what is still to pay: tick many, mark them paid, undo; what was paid
//   #/parts/overview           spending by month, project and supplier, top parts, price changes
//   #/parts/prices             every part bought, with its last price
//   #/parts/changes            what went up or down, and who charges less
//   #/parts/jobs[/:id|none]    what each job bought; one job's breakdown
//   #/parts/charge/:jobId      bill the customer for a project's parts, at cost plus a markup
//   #/parts/invoices/:id       check one invoice before filing        #/parts/bills/:id   one that is filed
//   #/parts/files[/:id]       the files that were added; take one out again, or some of its invoices
//   #/parts/item/:key          one part                               #/parts/setup, #/parts/import
// Office only (the invoices permission): electricians never receive a cost.
import { jobLabel } from '../lib/job-focus.js';
import { renderCharge } from '../lib/parts-charge-ui.js';
import { changesView, pricesView, renderItem } from '../lib/parts-item-ui.js';
import { dropZone, inbox } from '../lib/parts-inbox-ui.js';
import { renderFile, renderFiles } from '../lib/parts-files-ui.js';
import { renderBill, renderInvoice } from '../lib/parts-invoice-ui.js';
import { jobsView, renderJob } from '../lib/parts-jobs-ui.js';
import { copyPicked, resumeCopy } from '../lib/parts-copy.js';
import { overviewView } from '../lib/parts-overview-ui.js';
import { payView } from '../lib/parts-pay-ui.js';
import { folderPicked, folderStatus, onFolder, resumeFolder } from '../lib/parts-folder.js';
import { renderImport, renderSetup } from '../lib/parts-setup-ui.js';
import { NO_JOB, billHref, ensurePartsStyles, online, shortDate, usTotal, vendorNames } from '../lib/parts-ui.js';

const TABS = [{ id: 'inbox', label: 'Invoices', href: '#/parts' }, { id: 'pay', label: 'To pay', href: '#/parts/pay' }, { id: 'overview', label: 'Overview', href: '#/parts/overview' }, { id: 'prices', label: 'Prices', href: '#/parts/prices' }, { id: 'changes', label: 'Changes', href: '#/parts/changes' }, { id: 'jobs', label: 'Jobs', href: '#/parts/jobs' }];

export default {
  id: 'parts',
  title: 'Parts & prices',
  icon: 'box',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    ensurePartsStyles();
    const tenant = ctx.app?.session?.me?.tenant?.id;
    if (online(ctx) && folderPicked()) resumeFolder(tenant).catch(() => {});
    if (online(ctx) && copyPicked()) resumeCopy(ctx, tenant).catch(() => {});
    const [section, id] = ctx.params;
    const key = id ? decodeURIComponent(id) : null;
    if (section === 'invoices' && id) return renderInvoice(root, ctx, key);
    if (section === 'bills' && id) return renderBill(root, ctx, key);
    if (section === 'item' && id) return renderItem(root, ctx, key);
    if (section === 'jobs' && id) return renderJob(root, ctx, key);
    if (section === 'charge' && id) return renderCharge(root, ctx, key);
    if (section === 'files') return id ? renderFile(root, ctx, key) : renderFiles(root, ctx);
    if (section === 'setup') return renderSetup(root, ctx);
    if (section === 'import') return renderImport(root, ctx);
    return renderHome(root, ctx, TABS.some((t) => t.id === section) ? section : 'inbox');
  },
};

function renderHome(root, ctx, tab) {
  const { ui, nav, store } = ctx;
  const { h } = ui;
  const view = { inbox: inboxView, pay: payView, overview: overviewView, prices: pricesView, changes: changesView, jobs: jobsView }[tab];
  const host = h('div');
  let cur = null;
  const draw = () => { cur?.off(); cur = view(ctx); ui.clear(host).append(cur.el); };
  root.append(ui.page({ title: 'Parts & prices', subtitle: 'What you bought, for how much, and for which job', className: 'pt-home', trailing: [ui.navButton({ icon: 'settings', label: 'Setup', href: '#/parts/setup' })], actions: [ui.button('Setup', { icon: 'settings', href: '#/parts/setup' })] },
    ui.segmented(TABS, tab, (t) => nav(TABS.find((x) => x.id === t).href), { label: 'Parts & prices', className: 'mx-seg pt-tabs' }), host));
  draw();
  // The inbox and To pay keep themselves current; the others are worked out from records that sync brings.
  const offs = ['inbox', 'pay'].includes(tab) ? [] : ['bills', 'items', 'priceHistory', 'stockMoves'].map((c) => { let t = null; const off = store.on(c, () => { clearTimeout(t); t = setTimeout(() => { if (!host.contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') draw(); }, 250); }); return () => { clearTimeout(t); off(); }; });
  return () => { cur?.off(); offs.forEach((f) => f()); };
}

function inboxView(ctx) {
  const { ui, store } = ctx;
  const { h } = ui;
  const drop = dropZone(ctx), box = inbox(ctx), filed = h('div'), folder = h('div');
  const drawFiled = () => {
    const names = vendorNames(store);
    const bills = store.list('bills', (b) => b.status !== 'draft' && b.lines?.length, { omit: ['receipt'] }).sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date))).slice(0, 8);
    ui.clear(filed);
    if (!bills.length) return;
    filed.append(ui.listGroup({ header: 'Latest filed' }, bills.map((b) => {
      const jobs = [...new Set(b.lines.map((l) => l.jobId || b.jobId || null))];
      const where = jobs.length > 1 ? `${jobs.length} jobs` : jobs[0] ? jobLabel(store.get('jobs', jobs[0])) : NO_JOB;
      return ui.listRow({ icon: 'file-text', tone: b.status === 'void' ? 'gray' : 'blue', title: [names.get(b.vendorId) || 'Supplier', b.number].filter(Boolean).join(' '), subtitle: [where, shortDate(ui, b.date), usTotal(b)].filter(Boolean).join(' · '), multiline: true, value: ui.fmtMoney(b.totalCents), badge: b.status === 'void' ? ui.badge('Void') : null, href: billHref(b.id), dataset: { filed: b.id } });
    })));
  };
  const drawFolder = () => {
    const f = folderStatus();
    ui.clear(folder);
    if (f.state === 'off') return;
    folder.append(h('a', { class: ['pt-folder', `is-${f.state}`], href: '#/parts/setup' }, ui.icon('folder', 16), { watching: `Watching “${f.name}” for new files`, paused: `“${f.name}” is paused. Tap to allow it again.`, error: `“${f.name}” can’t be found` }[f.state]));
  };
  drawFiled(); drawFolder();
  const offs = [store.on('bills', drawFiled), onFolder(drawFolder)];
  return { el: h('div', null, drop.el, folder, box.el, filed), off: () => { drop.off(); box.off(); offs.forEach((f) => f()); } };
}
