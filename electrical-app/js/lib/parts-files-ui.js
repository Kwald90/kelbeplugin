// Parts & prices: the files people added (#/parts/files) and the invoices of one (#/parts/files/:id). Take a
// whole file out again, or only the ones ticked; a filed one is voided. Nothing is erased: put it back here.
import { api } from '../session.js';
import { moneyFormatter } from './money.js';
import { plural } from './money-ui.js';
import { SI, billHref, online, pull, shortDate } from './parts-ui.js';

const KIND = { pdf: 'PDF', sheet: 'Excel or CSV', photo: 'Photo' };
const HOW = { scan: 'scanned', folder: 'from the folder' };
const STATE = { waiting: ['On the list', 'info'], filed: ['Filed', 'success'], duplicate: ['Double', 'neutral'], gone: ['Removed', 'neutral'] };
const stands = (f) => [f.waiting && `${f.waiting} on the list`, f.filed && `${f.filed} filed`, f.duplicate && plural(f.duplicate, 'double'), f.gone && `${f.gone} removed`].filter(Boolean).join(', ');

/** Ask, take them out, and say what happened. `target`: { fileId } or { ids }. Resolves true when something changed. */
export async function removeInvoices(ctx, target, { count, filed = 0, name = null }) {
  const { ui } = ctx;
  const what = name ? `Everything from “${name}”` : plural(count, 'invoice');
  const text = `${what} will be taken off your list. ${filed ? `${filed === count ? (count === 1 ? 'It is filed, so its bill is' : 'They are filed, so their bills are') : `${filed} of them ${filed === 1 ? 'is' : 'are'} filed, and ${filed === 1 ? 'that bill is' : 'those bills are'}`} voided: the prices and job costs stop counting. ` : ''}Doubles of these from another file come back on the list by themselves. You can undo this under Files.`;
  if (!(await ui.confirmDialog(text, { title: `Remove ${plural(count, 'invoice')}?`, okLabel: `Remove ${count === 1 ? 'it' : count}` }))) return false;
  try {
    const r = target.fileId ? await api.post(`${SI}/files/${target.fileId}/remove`, {}) : await api.post(`${SI}/remove`, { ids: target.ids });
    if (r.voided) await pull(ctx);
    ui.toast([r.removed ? `${plural(r.removed, 'invoice')} removed` : 'Nothing was removed', r.voided && `${r.voided} voided`, r.back && `${plural(r.back, 'double')} back on the list`].filter(Boolean).join(', '), r.kept.length ? 'warning' : 'success', 5000);
    if (r.kept.length) keptSheet(ctx, r.kept);
    return true;
  } catch (e) { ui.toast(e.message, 'error', 5000); return false; }
}

function keptSheet(ctx, kept) {
  const { ui } = ctx;
  const s = ui.openSheet({ title: `${plural(kept.length, 'invoice')} left as ${kept.length === 1 ? 'it is' : 'they are'}`, body: ui.listGroup({ footer: 'Open the bill to change that first, then remove it.' }, kept.map((k) => ui.listRow({ icon: 'lock', tone: 'gray', title: k.number || 'Invoice', subtitle: k.reason, multiline: true }))) });
  s.el?.classList?.add('pt-grouped');
}

export function renderFiles(root, ctx) {
  const { ui } = ctx;
  const { h } = ui;
  const host = h('div');
  let gone = false;
  root.append(ui.page({ title: 'Files you added', subtitle: 'What came out of each one, and taking it out again', back: { href: '#/parts', label: 'Parts & prices' }, className: 'pt-page' }, host));
  if (!online(ctx)) { host.append(ui.empty({ icon: 'folder', title: 'Sign in to see your files', text: 'The demo only keeps what is on this device.' })); return () => {}; }
  async function load() {
    let items;
    if (!host.children.length) host.append(h('div', { class: 'pt-skeleton', 'aria-label': 'Loading' }, h('span'), h('span'), h('span')));
    try { items = (await api.get(`${SI}/files`)).items; } catch (e) { if (!gone) ui.clear(host).append(ui.empty({ icon: 'alert', title: 'Can’t load the files', text: e.message, action: ui.button('Try again', { onClick: load }) })); return; }
    if (gone) return;
    ui.clear(host);
    if (!items.length) { host.append(ui.empty({ icon: 'folder', title: 'No files yet', text: 'Drop in a PDF or Excel file on the Invoices page and it shows here.', action: ui.button('Add invoices', { href: '#/parts' }) })); return; }
    host.append(ui.listGroup({ footer: 'Open a file to remove all of it, or only some of its invoices. Past purchases from a spreadsheet are undone in Setup.' }, items.map((f) => ui.listRow({
      icon: f.kind === 'sheet' ? 'grid' : f.kind === 'photo' ? 'image' : 'file-text', tone: f.gone === f.count ? 'gray' : f.kind === 'sheet' ? 'green' : 'blue', title: f.name,
      subtitle: [KIND[f.kind], shortDate(ui, f.addedAt.slice(0, 10)), HOW[f.source], stands(f)].filter(Boolean).join(' · '), multiline: true,
      href: `#/parts/files/${f.id}`, dataset: { file: f.id },
    }))));
  }
  load();
  return () => { gone = true; };
}

export function renderFile(root, ctx, id) {
  const { ui, store } = ctx;
  const { h } = ui;
  const host = h('div'), bar = h('div');
  const page = ui.page({ title: 'File', back: { href: '#/parts/files', label: 'Files' }, className: 'pt-page' }, host, bar);
  const money = moneyFormatter(store.settings());
  const picked = new Set();
  let d = null, gone = false, timer = null, busy = false;
  root.append(page);
  const row = (i) => h('div', { class: ['pt-pickrow', i.state === 'gone' ? 'is-gone' : null] },
    h('label', { class: 'pt-tick' }, h('input', { type: 'checkbox', checked: picked.has(i.id), 'aria-label': `Select ${i.number || i.subject}`, onChange: (e) => { if (e.target.checked) picked.add(i.id); else picked.delete(i.id); drawBar(); } })),
    ui.listRow({
      title: [i.supplier || 'Invoice', i.number].filter(Boolean).join(' '), subtitle: [i.date ? shortDate(ui, i.date) : null, i.state === 'waiting' ? (i.reading ? 'Being read' : i.note) : i.state === 'duplicate' ? i.note : i.billStatus === 'paid' ? 'Marked paid' : null].filter(Boolean).join(' · '), multiline: true,
      value: i.totalCents == null ? null : `${i.currency === 'USD' ? 'US ' : ''}${money(i.totalCents)}`, badge: ui.badge(...STATE[i.state]),
      href: i.state === 'waiting' ? `#/parts/invoices/${i.id}` : i.state === 'filed' ? billHref(i.billId) : null, dataset: { invoice: i.id },
    }));
  const act = async (fn) => { if (busy) return; busy = true; try { if (await fn()) { picked.clear(); await load(); } } finally { busy = false; } };
  const back = (ids) => act(async () => {
    try { const r = await api.post(`${SI}/files/${id}/restore`, ids ? { ids } : {}); ui.toast(`${plural(r.back, 'invoice')} back on the list`); return true; } catch (e) { ui.toast(e.message, 'error', 5000); return false; }
  });
  function drawBar() {
    ui.clear(bar);
    if (!d) return;
    const sel = d.items.filter((i) => picked.has(i.id)), out = sel.filter((i) => i.state === 'gone'), here = sel.filter((i) => i.state !== 'gone');
    if (!sel.length) return;
    const remove = here.length ? { label: `Remove ${here.length}`, icon: 'trash', variant: 'danger solid', onClick: () => act(() => removeInvoices(ctx, { ids: here.map((i) => i.id) }, { count: here.length, filed: here.filter((i) => i.state === 'filed').length })) } : null;
    const put = out.length ? { label: `Put back ${out.length}`, icon: 'undo', onClick: () => back(out.map((i) => i.id)) } : null;
    bar.append(h('div', { class: 'pt-bar' }, ui.actionBar(remove || put, remove && put ? put : { label: 'Clear', onClick: () => { picked.clear(); draw(); } })));
  }
  function draw() {
    const f = d.file, live = d.items.filter((i) => i.state !== 'gone');
    const title = page.querySelector('.page-head h1');
    if (title) title.textContent = f.name;
    const all = d.items.length && d.items.every((i) => picked.has(i.id));
    ui.clear(host).append(
      ui.statusCard({ tone: live.length ? 'info' : 'neutral', icon: f.kind === 'sheet' ? 'grid' : 'file-text', eyebrow: [KIND[f.kind], `added ${shortDate(ui, f.addedAt.slice(0, 10))}`].join(', '), title: plural(f.count, 'invoice'), meta: stands(f),
        action: live.length ? ui.button(live.length === 1 ? 'Remove it' : `Remove all ${live.length}`, { icon: 'trash', variant: 'danger', onClick: () => act(() => removeInvoices(ctx, { fileId: id }, { count: live.length, filed: f.filed, name: f.name })) }) : ui.button(f.gone === 1 ? 'Put it back' : `Put all ${f.gone} back`, { icon: 'undo', variant: 'primary', onClick: () => back(null) }),
        secondary: live.length && f.gone ? ui.button(`Put ${f.gone} back`, { icon: 'undo', onClick: () => back(null) }) : null }),
      f.duplicate ? h('p', { class: 'ios-group-footer' }, 'A double is the same invoice from another file. It stays out of your prices, and comes on the list if you remove the other one.') : '',
      h('section', { class: 'ios-group', 'aria-label': 'Invoices' }, h('div', { class: 'ios-group-header' }, h('h2', null, `Invoices (${d.items.length})`), d.items.length > 1 ? ui.button(all ? 'Select none' : 'Select all', { size: 'sm', variant: 'ghost', onClick: () => { if (all) picked.clear(); else d.items.forEach((i) => picked.add(i.id)); draw(); } }) : null),
        h('div', { class: 'ios-list', role: 'list' }, d.items.map(row))));
    drawBar();
  }
  async function load() {
    clearTimeout(timer);
    if (!d) ui.clear(host).append(h('div', { class: 'pt-skeleton', 'aria-label': 'Loading' }, h('span'), h('span'), h('span')));
    try { const r = await api.get(`${SI}/files/${encodeURIComponent(id)}`); if (gone) return; d = r; } catch (e) { if (!gone && !d) ui.clear(host).append(ui.empty({ icon: 'alert', title: e.status === 404 ? 'That file is not here' : 'Can’t load this file', text: e.status === 404 ? 'It may belong to another company.' : e.message, action: ui.button('All files', { href: '#/parts/files' }) })); return; }
    draw();
    if (d.items.some((i) => i.reading && i.state === 'waiting')) timer = setTimeout(load, 2500);
  }
  if (online(ctx)) load(); else host.append(ui.empty({ icon: 'folder', title: 'Sign in to see your files' }));
  return () => { gone = true; clearTimeout(timer); };
}
