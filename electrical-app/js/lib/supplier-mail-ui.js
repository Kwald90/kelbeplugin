// Supplier invoices by email, in the app (docs/office/supplier-email.md): the company's own
// address (Purchasing and Settings), and the "From email" list on Purchasing where an invoice the
// server wasn't sure about gets its job with one tap. Talks to /api/v1/supplier-mail (signed in and
// online only; the demo and offline show nothing here). Email text is shown as text, never as HTML.
import { api, apiFetch } from '../session.js';
import { pickJobSheet } from './day-timeline.js';
import { moneyFormatter } from './money.js';

const PATH = '/api/v1/supplier-mail';

/** Is the server there to ask (signed in; the demo has no account)? */
const online = (ctx) => Boolean(ctx.auth?.synced);

async function copy(ui, text) {
  try { await navigator.clipboard.writeText(text); ui.toast('Address copied', 'success'); } catch { ui.toast('Copy blocked by the browser. Select the address and copy it.', 'error', 4000); }
}

/** The address sheet: the address with Copy, how to use it, and (owner, admin) a new address. */
export async function openAddressSheet(ctx) {
  const { ui, auth } = ctx;
  const { h } = ui;
  let a;
  try { a = await api.get(`${PATH}/address`); } catch (e) { ui.toast(e.message || 'Canâ€™t reach the server', 'error', 4000); return; }
  const addr = h('code', { class: 'sm-address', dataset: { supplierAddress: a.address } }, a.address);
  const canRotate = ['owner', 'admin'].includes(auth.current?.()?.role);
  ui.openSheet({
    title: 'Supplier invoices by email', subtitle: 'Bills file themselves on the job the PO names',
    body: (close) => h('div', { class: 'stack' },
      h('div', { class: 'sm-address-box' }, addr, ui.button('Copy', { icon: 'copy', size: 'sm', onClick: () => copy(ui, a.address), dataset: { copySupplierAddress: '1' } })),
      ui.listGroup({ header: 'How to use it', footer: a.receiving === false ? 'Receiving is not switched on for this server yet. Fishtape support has been told.' : null },
        ui.listRow({ icon: 'zap', tone: 'amber', multiline: true, title: 'Give it to EECOL and your other suppliers', subtitle: 'Ask the counter to email your invoices and order confirmations to this address. Or set your mailbox to auto-forward their emails here.' }),
        ui.listRow({ icon: 'briefcase', tone: 'orange', multiline: true, title: 'Put the job on the PO', subtitle: 'Give the job number, the customerâ€™s name or the site address as the PO at the counter. The bill files itself on that job, billable on a T&M invoice.' }),
        ui.listRow({ icon: 'clock', tone: 'blue', multiline: true, title: 'The trip goes on that job too', subtitle: 'With Automatic day, the stop at the supplier is billed to the POâ€™s job instead of the next job you drive to.' })),
      canRotate ? ui.listGroup({ footer: 'The old address stops working at once. Use this if someone who shouldnâ€™t have it is sending mail to it.' },
        ui.listRow({ title: 'Make a new address', danger: true, onClick: async () => {
          if (!(await ui.confirmDialog('Make a new address? Suppliers using the old one will need the new one.', { okLabel: 'New address' }))) return;
          try { const r = await api.post(`${PATH}/address/new`); close(); ui.toast('New address made', 'success'); a.address = r.address; openAddressSheet(ctx); } catch (e) { ui.toast(e.message, 'error', 4000); }
        } })) : null),
  });
}

const jobLabel = (j) => (j ? [j.number, j.title].filter(Boolean).join(' Â· ') : '');

/** Download one of an email's files (n = index, or 'original'). */
async function download(ui, id, n, name, type) {
  try {
    const res = await apiFetch(`${PATH}/${encodeURIComponent(id)}/files/${n}`, { method: 'GET', credentials: 'include', cache: 'no-store' });
    if (!res.ok) throw new Error('That file is no longer kept.');
    ui.download(name, await res.blob(), type);
  } catch (e) { ui.toast(e.message || 'Couldnâ€™t download it', 'error'); }
}

/** File an email on a job: the server makes the bill. Resolves true when filed. */
async function fileOn(ctx, item, jobId) {
  const { ui, store } = ctx;
  try {
    const r = await api.post(`${PATH}/${encodeURIComponent(item.id)}/file`, { jobId });
    const job = store.get('jobs', jobId);
    ui.toast(`${r.draft ? 'Draft bill' : 'Bill'} filed on ${job?.number || 'the job'}${r.stopLink ? ' with the supplier trip' : ''}`, 'success', 3500);
    try { await (ctx.app?.sync || globalThis.kelbe?.sync)?.syncNow?.(); } catch { /* offline: the next cycle brings the bill */ }
    return true;
  } catch (e) {
    ui.toast(e.code === 'duplicate' ? 'That invoice is already filed.' : e.message || 'Couldnâ€™t file it', 'error', 4500);
    return false;
  }
}

/** One email in a sheet: what was read, the suggested jobs (one tap files it), another job, the PDF. */
export async function openEmailSheet(ctx, id, { onChange } = {}) {
  const { ui, store } = ctx;
  const { h } = ui;
  let e;
  try { e = await api.get(`${PATH}/${encodeURIComponent(id)}`); } catch (err) { ui.toast(err.message || 'Canâ€™t reach the server', 'error'); return; }
  const money = moneyFormatter(store.settings());
  const jobs = store.list('jobs', (j) => j.status !== 'cancelled');
  const suggested = e.suggestions.map((s) => ({ ...s, job: store.get('jobs', s.jobId) })).filter((s) => s.job);
  const facts = [
    ['Supplier', [e.supplier, e.branch].filter(Boolean).join(' Â· ') || e.from.name || e.from.address],
    ['PO', e.po || 'â€”'], ['Invoice', e.number || 'â€”'], ['Date', [e.date, e.time].filter(Boolean).join(' ') || 'â€”'],
    ['Total', e.totalCents == null ? 'â€”' : money(e.totalCents)],
  ];
  const sheet = ui.openSheet({
    title: e.supplier ? `${e.supplier}${e.number ? ` ${e.number}` : ''}` : (e.subject || 'Supplier email'), subtitle: e.note || null, detent: 'large',
    body: (close) => {
      const done = async (jobId) => { if (jobId && await fileOn(ctx, e, jobId)) { close(); onChange?.(); } };
      return h('div', { class: 'stack sm-detail' },
        e.status !== 'filed' && e.status !== 'duplicate' ? ui.listGroup({ header: suggested.length ? 'File it on' : 'Which job?', footer: suggested.length ? 'From the PO on the invoice. Tap to file the bill on that job.' : 'Nothing on the invoice named a job for sure.' },
          suggested.map((s) => ui.listRow({ icon: 'briefcase', tone: 'orange', title: jobLabel(s.job), subtitle: s.reason, onClick: () => done(s.jobId), dataset: { fileOn: s.jobId } })),
          ui.listRow({ icon: 'search', tone: 'gray', title: suggested.length ? 'Another jobâ€¦' : 'Pick the jobâ€¦', onClick: async () => {
            const picked = await pickJobSheet(ctx, { title: 'File on which job?', subtitle: e.po ? `PO â€œ${e.po}â€` : null, jobs, allowNone: false });
            if (picked) done(picked);
          }, dataset: { pickJob: '1' } })) : null,
        e.status === 'filed' && e.billId ? ui.listGroup({}, ui.listRow({ icon: 'file-text', tone: 'blue', title: 'Open the bill', subtitle: jobLabel(store.get('jobs', e.jobId)), href: `#/purchasing/bills/${e.billId}`, onClick: () => close() })) : null,
        ui.listGroup({ header: 'From the email' }, facts.map(([k, v]) => ui.listRow({ title: k, value: v }))),
        e.lines.length ? ui.listGroup({ header: `${e.lines.length} line${e.lines.length === 1 ? '' : 's'}`, footer: e.warnings.join(' ') || null },
          e.lines.slice(0, 50).map((l) => ui.listRow({ title: l.description || l.partNo || 'Item', subtitle: [l.partNo, `${l.qty}${l.uom ? ` ${l.uom}` : ''}`].filter(Boolean).join(' Â· '), value: money(l.amountCents) }))) : null,
        e.attachments.length || e.hasOriginal ? ui.listGroup({ header: 'Files' },
          e.attachments.map((a) => ui.listRow({ icon: 'download', tone: 'gray', title: a.filename, subtitle: a.contentType, onClick: () => download(ui, e.id, a.n, a.filename, a.contentType) })),
          e.hasOriginal ? ui.listRow({ icon: 'download', tone: 'gray', title: 'Original email (.eml)', onClick: () => download(ui, e.id, 'original', 'supplier-email.eml', 'message/rfc822') }) : null) : null,
        e.text ? h('details', { class: 'sm-text' }, h('summary', null, 'Email text'), h('pre', null, e.text)) : null,
        e.status !== 'filed' ? ui.listGroup({}, ui.listRow({ title: 'Not a supplier invoice', danger: true, onClick: async () => {
          try { await api.post(`${PATH}/${encodeURIComponent(e.id)}/dismiss`); close(); ui.toast('Taken off the list'); onChange?.(); } catch (err) { ui.toast(err.message, 'error'); }
        } })) : null);
    },
  });
  return sheet;
}

/**
 * Purchasing's "From email" block: emails waiting for a job (one row each; tap to file), and the row
 * with the company's address. Returns a node that fills itself in; empty in the demo and offline.
 */
export function supplierMailSection(ctx, { onChange } = {}) {
  const { ui, store } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'sm-section', dataset: { supplierMail: 'section' } });
  if (!online(ctx)) return host;
  const money = moneyFormatter(store.settings());
  const draw = (items) => {
    ui.clear(host);
    const waiting = items.filter((i) => ['needs_job', 'unreadable', 'received'].includes(i.status));
    host.append(ui.listGroup({
      header: waiting.length ? 'From email' : null,
      footer: waiting.length ? 'Supplier invoices that came in by email and need a job. Tap one to file it.' : null,
    },
    waiting.map((i) => {
      const top = i.suggestions[0] ? store.get('jobs', i.suggestions[0].jobId) : null;
      return ui.listRow({
        icon: i.status === 'unreadable' ? 'alert' : 'file-text', tone: i.status === 'unreadable' ? 'red' : 'amber',
        title: [i.supplier || i.from.name || 'Supplier', i.number].filter(Boolean).join(' '),
        subtitle: [i.po ? `PO ${i.po}` : 'No PO', top ? `${top.number || top.title}?` : null, i.date].filter(Boolean).join(' Â· '),
        value: i.totalCents == null ? null : money(i.totalCents),
        badge: i.status === 'received' ? ui.badge('Readingâ€¦', 'info') : null,
        onClick: () => openEmailSheet(ctx, i.id, { onChange: () => { load(); onChange?.(); } }),
        dataset: { supplierEmail: i.id },
      });
    }),
    ui.listRow({ icon: 'mail', tone: 'teal', title: 'Supplier invoices by email', subtitle: 'Your address for EECOL and other suppliers', onClick: () => openAddressSheet(ctx), dataset: { supplierMail: 'address' } })));
  };
  const load = async () => {
    try { draw((await api.get(`${PATH}?view=inbox`)).items || []); } catch { draw([]); }
  };
  draw([]);
  load();
  return host;
}
