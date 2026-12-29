// Parts & prices: getting invoices in (drop, choose, scan, a watched folder) and the list of the ones to
// check. Files upload one after another in the background, three at a time, and go on when the person
// moves to another screen. The server reads them (services/supplier-invoices.js).
import { api, apiFetch } from '../session.js';
import { createPdf } from './pdf.js';
import { moneyFormatter } from './money.js';
import { jobLabel } from './job-focus.js';
import { SI, SM, online, pickJob, pull, shortDate, suggestionsFor } from './parts-ui.js';
import { removeInvoices } from './parts-files-ui.js';
import { shelfOn } from './parts-shelf-ui.js';

const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPT = '.pdf,.xlsx,.xlsm,.csv,.tsv,.txt,.jpg,.jpeg,.png,.heic,application/pdf,image/*,text/csv';
const TAKES = /\.(pdf|xlsx|xlsm|xls|csv|tsv|txt|html?|jpe?g|png|heic|heif|webp)$/i;

// ---- the upload queue -------------------------------------------------------------------------------

const Q = { items: [], active: 0, subs: new Set(), seq: 0 };
const tell = () => { for (const f of Q.subs) f(); };
export const queueItems = () => Q.items;
export function onQueue(fn) { Q.subs.add(fn); return () => Q.subs.delete(fn); }
export function clearDone() { Q.items = Q.items.filter((i) => ['waiting', 'sending'].includes(i.status)); tell(); }

/** Queue files. `source`: upload | scan. Resolves when each of them is sent or refused: [{ status, message }]. */
export function addFiles(files, { source = 'upload' } = {}) {
  const jobs = [...files].map((file) => new Promise((resolve) => { Q.items.push({ id: ++Q.seq, file, name: file.name || 'invoice', source, status: 'waiting', message: null, resolve }); }));
  tell(); pump();
  return Promise.all(jobs);
}
export function retry(id) { const i = Q.items.find((x) => x.id === id); if (i) { i.status = 'waiting'; i.message = null; tell(); pump(); } }

function pump() {
  while (Q.active < 3) {
    const it = Q.items.find((i) => i.status === 'waiting');
    if (!it) return;
    it.status = 'sending'; Q.active++; tell();
    send(it).then((r) => Object.assign(it, r), (e) => Object.assign(it, { status: 'error', message: e?.message || 'Couldn’t send it.' }))
      .finally(() => { Q.active--; if (it.status !== 'error') it.file = null; it.resolve?.(it); it.resolve = null; tell(); pump(); });
  }
}

async function send(it) {
  const { blob, name } = await prepare(it.file, it.name);
  if (blob.size > MAX_BYTES) return { status: 'error', message: 'Bigger than 10 MB. Split it, or scan it at a lower quality.' };
  let res;
  try {
    res = await apiFetch(SI, { method: 'POST', credentials: 'include', cache: 'no-store', body: blob, headers: { Accept: 'application/json', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name).slice(0, 600), 'x-source': it.source, 'X-Fishtape': '1' } });
  } catch { return { status: 'error', message: 'No connection. Try again when you’re online.' }; }
  const j = await res.json().catch(() => null);
  if (!res.ok) return { status: 'error', message: j?.error?.message || `The server said no (${res.status}).` };
  return { status: j.duplicate ? 'duplicate' : 'sent', invoiceId: j.invoice?.id, message: j.duplicate ? (j.invoice?.status === 'filed' ? 'Already filed' : j.invoice?.status === 'split' ? 'Every invoice in it is on the list or filed' : 'Already on the list') : null };
}

/** iPhone photos (HEIC) and very large pictures become a JPEG a reader can use; other files go as they are. */
async function prepare(file, name) {
  const image = /^image\//.test(file.type) || /\.(heic|heif|webp|jpe?g|png)$/i.test(name);
  if (!image || (/\.(jpe?g|png)$/i.test(name) && file.size < 3 * 1024 * 1024)) return { blob: file, name };
  try {
    const c = await toCanvas(file, 2600);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
    c.width = 0; c.height = 0;
    return { blob, name: name.replace(/\.[^.]+$/, '') + '.jpg' };
  } catch { throw new Error('This device can’t open that picture. Send it as a JPEG or PDF.'); }
}

async function toCanvas(file, max) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/** Files of a drop, folders included. */
async function filesOfDrop(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (e, depth) => {
    if (out.length >= 500 || e.name.startsWith('.')) return;
    if (e.isFile) { out.push(await new Promise((r, j) => e.file(r, j))); return; }
    if (depth > 5) return;
    const reader = e.createReader();
    for (;;) { const batch = await new Promise((r, j) => reader.readEntries(r, j)); if (!batch.length) break; for (const x of batch) await walk(x, depth + 1); }
  };
  for (const e of entries) await walk(e, 0);
  return out;
}

export function chooseFiles(ui, { onFiles, accept = ACCEPT, capture = false, multiple = true }) {
  const input = ui.h('input', { type: 'file', accept, multiple, class: 'pt-file', tabindex: '-1', 'aria-hidden': 'true' });
  if (capture) input.setAttribute('capture', 'environment');
  input.addEventListener('change', () => { const f = [...input.files]; input.remove(); if (f.length) onFiles(f); });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
}

function take(ctx, files, source) {
  const ok = files.filter((f) => TAKES.test(f.name) || /^(image\/|application\/pdf|text\/)/.test(f.type));
  if (ok.length < files.length) ctx.ui.toast(`${files.length - ok.length} file${files.length - ok.length === 1 ? ' isn’t' : 's aren’t'} a PDF, spreadsheet or picture, so ${files.length - ok.length === 1 ? 'it was' : 'they were'} left out.`, 'warning', 5000);
  if (ok.length) addFiles(ok, { source });
}

/** Photos of a paper invoice, page by page, sent as one PDF. */
export function scanSheet(ctx) {
  const { ui } = ctx;
  const { h } = ui;
  const pages = [];
  const strip = h('div', { class: 'pt-scan-pages' });
  const sendBtn = ui.button('Send', { variant: 'primary', icon: 'upload', disabled: true, onClick: finish });
  const draw = () => {
    ui.clear(strip);
    pages.forEach((p, i) => strip.append(h('figure', { class: 'pt-scan-page' }, h('img', { src: p.dataUrl, alt: `Page ${i + 1}` }), h('figcaption', null, `Page ${i + 1}`),
      h('button', { type: 'button', class: 'pt-scan-x', 'aria-label': `Remove page ${i + 1}`, onClick: () => { pages.splice(i, 1); draw(); } }, ui.icon('x', 16)))));
    if (!pages.length) strip.append(ui.empty({ compact: true, icon: 'image', title: 'No pages yet', text: 'Lay the invoice flat in good light and fill the frame with it.' }));
    sendBtn.disabled = !pages.length;
  };
  const add = (capture) => chooseFiles(ui, { accept: 'image/*', capture, onFiles: async (files) => {
    for (const f of files.slice(0, 20 - pages.length)) {
      try { const c = await toCanvas(f, 2200); pages.push({ dataUrl: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height }); c.width = 0; c.height = 0; } catch { ui.toast('Couldn’t open that photo', 'error'); }
      draw();
    }
  } });
  function finish() {
    const doc = createPdf({ size: 'letter', title: 'Scanned invoice' });
    for (const p of pages) {
      doc.addPage();
      const k = Math.min(doc.width / p.w, doc.height / p.h);
      doc.image(doc.addJpeg(p.dataUrl), (doc.width - p.w * k) / 2, (doc.height - p.h * k) / 2, p.w * k, p.h * k);
    }
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    addFiles([new File([doc.toBytes()], `Scan ${ui.today()} ${two(d.getHours())}.${two(d.getMinutes())}.pdf`, { type: 'application/pdf' })], { source: 'scan' });
    sheet.close();
    ui.toast(`${pages.length} page${pages.length === 1 ? '' : 's'} sent`, 'success');
  }
  draw();
  const sheet = ui.openSheet({
    title: 'Scan an invoice', subtitle: 'One invoice at a time, every page of it', detent: 'large',
    body: h('div', { class: 'stack' }, strip, h('div', { class: 'row pt-scan-add' }, ui.button('Take a photo', { icon: 'image', onClick: () => add(true) }), ui.button('Pick photos', { icon: 'upload', variant: 'ghost', onClick: () => add(false) }))),
    actions: [sendBtn],
  });
}

/** The drop zone. The whole page takes a drop while it is on screen. Returns { el, off }. */
export function dropZone(ctx) {
  const { ui } = ctx;
  const { h } = ui;
  const on = online(ctx);
  const zone = h('section', { class: ['pt-drop', on ? null : 'is-off'], 'aria-label': 'Add supplier invoices', dataset: { drop: '1' } },
    h('span', { class: 'pt-drop-ico', 'aria-hidden': 'true' }, ui.icon('upload', 26)),
    h('div', { class: 'pt-drop-text' }, h('h2', null, h('span', { class: 'pt-desk' }, 'Drop supplier invoices here'), h('span', { class: 'pt-phone' }, 'Add a supplier invoice')),
      h('p', null, on ? 'PDF, Excel, CSV or a photo, from any supplier. Many files, or many invoices in one file, is fine.' : 'Sign in to your company to add invoices. The demo only shows the ones it came with.')),
    on ? h('div', { class: 'pt-drop-actions' }, ui.button('Choose files', { variant: 'primary', icon: 'file-text', onClick: () => chooseFiles(ui, { onFiles: (f) => take(ctx, f, 'upload') }) }), ui.button('Scan', { icon: 'image', onClick: () => scanSheet(ctx) })) : null);
  if (!on) return { el: zone, off: () => {} };
  let depth = 0;
  const files = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const enter = (e) => { if (!files(e)) return; e.preventDefault(); depth++; zone.classList.add('is-over'); };
  const over = (e) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const leave = (e) => { if (files(e) && --depth <= 0) { depth = 0; zone.classList.remove('is-over'); } };
  const drop = async (e) => {
    if (!files(e)) return;
    e.preventDefault(); depth = 0; zone.classList.remove('is-over');
    try { take(ctx, await filesOfDrop(e.dataTransfer), 'upload'); } catch { ui.toast('Couldn’t read that drop. Use Choose files.', 'error'); }
  };
  const paste = (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) { e.preventDefault(); take(ctx, f, 'upload'); } };
  const evs = [['dragenter', enter], ['dragover', over], ['dragleave', leave], ['drop', drop], ['paste', paste]];
  evs.forEach(([n, f]) => document.addEventListener(n, f));
  return { el: zone, off: () => evs.forEach(([n, f]) => document.removeEventListener(n, f)) };
}

/** What is being sent, and what was refused. */
function queueNode(ctx) {
  const { ui } = ctx;
  const { h } = ui;
  const items = queueItems().filter((i) => i.status !== 'sent');
  if (!items.length) return null;
  const busy = items.filter((i) => ['waiting', 'sending'].includes(i.status)).length;
  const label = { waiting: 'Waiting', sending: 'Sending', duplicate: 'Already here', error: 'Not added' };
  return ui.listGroup({ header: busy ? `Sending ${busy} file${busy === 1 ? '' : 's'}` : 'Not added', className: 'pt-queue', action: busy ? null : h('button', { type: 'button', class: 'pt-text-btn', onClick: clearDone }, 'Clear') },
    items.slice(0, 12).map((i) => ui.listRow({
      icon: i.status === 'error' ? 'alert' : i.status === 'duplicate' ? 'copy' : 'upload', tone: i.status === 'error' ? 'red' : 'gray', title: i.name, subtitle: i.message, multiline: i.status === 'error', badge: ui.badge(label[i.status], i.status === 'error' ? 'danger' : i.status === 'duplicate' ? 'neutral' : 'info'),
      ...(i.status === 'duplicate' && i.invoiceId ? { href: `#/parts/invoices/${i.invoiceId}` } : {}), accessory: i.status === 'error' && i.file ? ui.button('Try again', { size: 'sm', onClick: () => retry(i.id) }) : null })),
    items.length > 12 ? ui.listRow({ title: `${items.length - 12} more` }) : null);
}

// ---- the list to check ------------------------------------------------------------------------------

const SOURCE = { email: 'by email', scan: 'scanned', folder: 'from the folder' };
/** The job an invoice names clearly (the rule matchJob uses), else null. */
export const sureJob = (s = []) => (s[0]?.score >= 0.85 && !(s[1]?.score > s[0].score - 0.15) ? s[0].jobId : null);
const isReady = (i) => i.status === 'needs_job' && !i.reading && !i.open.length;

/**
 * Everything waiting for a person: { el, off, refresh }. Loads by itself, polls while something is being
 * read, and again when the queue sends a file. onCount(n) hears how many there are.
 */
export function inbox(ctx, { onCount } = {}) {
  const { ui, store } = ctx;
  const { h } = ui;
  const host = h('div', { dataset: { inbox: '1' } });
  const queueHost = h('div');
  const el = h('div', null, queueHost, host);
  if (!online(ctx)) return { el, off: () => {}, refresh: () => {} };
  const money = moneyFormatter(store.settings());
  let items = null, error = null, timer = null, gone = false, loading = null;

  // Ticking several to take them off together.
  let picking = false;
  const ticked = new Set(), bar = h('div');
  el.append(bar);
  const stop = () => { picking = false; ticked.clear(); draw(); };
  const tickable = (i) => h('div', { class: 'pt-pickrow' }, h('label', { class: 'pt-tick' }, h('input', { type: 'checkbox', checked: ticked.has(i.id), 'aria-label': `Select ${i.number || i.subject || 'invoice'}`, onChange: (e) => { if (e.target.checked) ticked.add(i.id); else ticked.delete(i.id); drawBar(); } })), row(i));
  const show = (list) => list.map(picking ? tickable : row);
  function drawBar() {
    ui.clear(bar);
    if (!picking) return;
    const n = ticked.size;
    bar.append(h('div', { class: 'pt-bar' }, n ? ui.actionBar({ label: `Remove ${n}`, icon: 'trash', variant: 'danger solid', onClick: async () => { if (await removeInvoices(ctx, { ids: [...ticked] }, { count: n })) { picking = false; ticked.clear(); await load(); } } }, { label: 'Cancel', onClick: stop }) : ui.actionBar({ label: 'Cancel', variant: 'secondary', onClick: stop })));
  }
  const tools = () => h('div', { class: 'pt-listtools' },
    picking ? ui.button(items.length && items.every((i) => ticked.has(i.id)) ? 'Select none' : `Select all ${items.length}`, { size: 'sm', onClick: () => { if (items.every((i) => ticked.has(i.id))) ticked.clear(); else items.forEach((i) => ticked.add(i.id)); draw(); } }) : items.length > 1 ? ui.button('Select', { size: 'sm', icon: 'check', onClick: () => { picking = true; draw(); } }) : null,
    ui.button('Files', { size: 'sm', icon: 'folder', href: '#/parts/files', title: 'The files you added, and taking one out again' }));

  const row = (i) => {
    const picked = i.pickedJob ? store.get('jobs', i.pickedJob) : null, top = picked || (i.suggestions[0] && !i.pickedJob ? store.get('jobs', i.suggestions[0].jobId) : null);
    const ready = isReady(i);
    return ui.listRow({
      icon: i.reading ? 'clock' : i.status === 'unreadable' ? 'alert' : i.credit ? 'undo' : 'file-text', tone: i.reading ? 'gray' : ready ? 'green' : i.status === 'unreadable' ? 'red' : 'amber',
      title: [i.supplier || i.from.name || (i.source === 'email' ? 'Supplier email' : i.subject), i.number].filter(Boolean).join(' '),
      subtitle: i.reading ? i.subject : [ready ? (picked ? `For ${picked.number || picked.title}` : top ? `Looks like ${top.number || top.title}` : `${i.lineCount} item${i.lineCount === 1 ? '' : 's'}`) : i.note, i.date ? shortDate(ui, i.date) : null, SOURCE[i.source]].filter(Boolean).join(' · '),
      value: i.totalCents == null ? null : `${i.currency === 'USD' ? 'US ' : ''}${money(i.totalCents)}`, badge: i.reading ? ui.badge('Reading', 'info') : ready ? ui.badge('Ready', 'success') : ui.badge('Check', 'warning'),
      href: `#/parts/invoices/${i.id}`, dataset: { invoice: i.id }, multiline: picking,
      swipe: picking ? [] : [{ label: 'Remove', icon: 'trash', tone: 'danger', onClick: () => remove(i) }],
    });
  };
  async function remove(i) {
    try { await api.post(`${SM}/${i.id}/dismiss`); ui.toast('Taken off the list. Setup has it if you need it back.'); load(); } catch (e) { ui.toast(e.message, 'error'); }
  }
  function draw() {
    ui.clear(queueHost); const q = queueNode(ctx); if (q) queueHost.append(q);
    ui.clear(host);
    if (error && !items) { host.append(ui.empty({ compact: true, icon: 'alert', title: 'Can’t load the invoices', text: error, action: ui.button('Try again', { onClick: load }) })); return; }
    if (!items) { host.append(h('div', { class: 'pt-skeleton', 'aria-label': 'Loading' }, h('span'), h('span'), h('span'))); return; }
    for (const id of ticked) if (!items.some((i) => i.id === id)) ticked.delete(id);
    if (items.length < 1) picking = false;
    host.append(tools());
    const reading = items.filter((i) => i.reading), ready = items.filter(isReady), check = items.filter((i) => !i.reading && !isReady(i));
    if (reading.length) host.append(ui.listGroup({ header: `Being read (${reading.length})` }, show(reading)));
    if (check.length) host.append(ui.listGroup({ header: `Need a look (${check.length})` }, show(check)));
    if (ready.length) host.append(ui.listGroup({ header: `Ready to file (${ready.length})`, footer: 'The amounts add up on these. Open one to look, or file them together.', action: ready.length > 1 && !picking ? ui.button(`File all ${ready.length}`, { size: 'sm', onClick: () => fileAllSheet(ctx, ready, load) }) : null }, show(ready)));
    drawBar();
    if (!items.length) host.append(ui.empty({ compact: true, icon: 'check', title: 'Nothing to check', text: 'New invoices show here until you file them.' }));
  }
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try { items = ((await api.get(`${SM}?view=inbox`)).items || []).map((i) => ({ ...i, suggestions: suggestionsFor(ctx, i) })); error = null; } catch (e) { error = e.message || 'Can’t reach the server.'; }
      loading = null;
      if (gone) return;
      onCount?.(items?.length || 0); draw();
      clearTimeout(timer);
      timer = setTimeout(load, items?.some((i) => i.reading) ? 2000 : 60_000);
    })();
    return loading;
  }
  let sent = queueItems().filter((i) => i.status === 'sent').length;
  const offQ = onQueue(() => { const n = queueItems().filter((i) => i.status === 'sent').length; if (n !== sent) { sent = n; load(); } else draw(); });
  const wake = () => { if (document.visibilityState === 'visible') load(); };
  document.addEventListener('visibilitychange', wake);
  draw(); load();
  return { el, refresh: load, off: () => { gone = true; clearTimeout(timer); offQ(); document.removeEventListener('visibilitychange', wake); } };
}

/** File several at once: each with the job its PO named, or the one picked here. */
function fileAllSheet(ctx, list, onDone) {
  const { ui, store } = ctx;
  const { h } = ui;
  const rows = list.map((i) => ({ i, jobId: i.pickedJob === 'none' ? null : i.pickedJob || sureJob(i.suggestions), maybe: i.suggestions[0] && !i.pickedJob ? store.get('jobs', i.suggestions[0].jobId) : null, state: null }));
  const host = h('div');
  const go = ui.button(`File ${rows.length}`, { variant: 'primary', icon: 'check', onClick: run });
  const money = moneyFormatter(store.settings());
  const draw = () => ui.clear(host).append(ui.listGroup({ footer: 'Tap one to change its job. Without a job it goes to stock and shop, and you can move single items later.' }, rows.map((r) => ui.listRow({
    title: [r.i.supplier, r.i.number].filter(Boolean).join(' '), subtitle: r.state?.message || (r.jobId ? jobLabel(store.get('jobs', r.jobId)) : r.maybe ? `Stock and shop, or ${jobLabel(r.maybe)}?` : 'Stock and shop'), value: `${r.i.currency === 'USD' ? 'US ' : ''}${money(r.i.totalCents)}`, badge: r.state ? ui.badge(r.state.ok ? 'Filed' : 'Not filed', r.state.ok ? 'success' : 'danger') : null,
    onClick: r.state?.ok ? null : async () => { const j = await pickJob(ctx, { title: `${r.i.supplier || 'Invoice'} ${r.i.number || ''}`, current: r.jobId }); if (j !== null) { r.jobId = j || null; r.maybe = null; draw(); } } }))));
  async function run() {
    go.disabled = true;
    let done = 0;
    for (const r of rows) {
      if (r.state?.ok) continue;
      try { await api.post(`${SI}/${r.i.id}/file`, { jobId: r.jobId, ...(!r.jobId && shelfOn(ctx) && store.settings().parts?.shelf ? { shelf: true } : {}) }); r.state = { ok: true }; done++; } catch (e) { r.state = { ok: false, message: e.message }; }
      draw();
    }
    await pull(ctx); onDone?.();
    const bad = rows.filter((r) => !r.state?.ok).length;
    ui.toast(bad ? `${done} filed, ${bad} not` : `${done} invoice${done === 1 ? '' : 's'} filed`, bad ? 'warning' : 'success', 4000);
    if (!bad) sheet.close(); else go.disabled = false;
  }
  draw();
  const sheet = ui.openSheet({ title: `File ${rows.length} invoices`, detent: 'large', body: host, actions: [go] });
  sheet.el?.classList?.add('pt-grouped');
}
