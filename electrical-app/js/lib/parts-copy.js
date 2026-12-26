// Parts & prices: keep a copy on the company's own drive (docs/office/supplier-invoices.md). In Chrome or
// Edge on a computer the person picks a folder once, on a portable drive say, and while Fishtape is open
// it puts there:
//   Invoices/<year>/<supplier>/<date> <supplier> <number>.pdf     every filed invoice's original
//   Parts and prices.xlsx                                          every purchase, part, project and supplier
// Files with the same name written by an earlier copy are replaced; nothing else in the folder is touched
// and nothing is ever deleted. The folder's handle stays on this device, for this company only.
import { apiFetch, api } from '../session.js';
import { kvGet, kvSet, canWatch } from './parts-folder.js';
import { jobLabel } from './job-focus.js';
import { buildParts, jobTotals, shelfUses, unitLabel } from './parts.js';
import { shelfRows, spotLabel } from './shelf.js';
import { overview, spendLines } from './parts-overview.js';
import { SM, sources, vendorNames } from './parts-ui.js';
import { buildXlsx } from './xlsx.js';

const KEY = 'copy', FLAG = 'ft.copy', WAIT = 15_000;
export const BOOK = 'Parts and prices.xlsx';
export const canCopy = canWatch;

const C = { tenant: null, state: 'off', name: null, last: null, files: 0, total: 0, message: null, busy: false, timer: null, off: null, subs: new Set() };
const tell = () => { for (const f of C.subs) f(); };
/** { state: off | on | copying | paused | error, name, last, files, total, message } */
export const copyStatus = () => ({ state: C.busy ? 'copying' : C.state, name: C.name, last: C.last, files: C.files, total: C.total, message: C.message });
export function onCopy(fn) { C.subs.add(fn); return () => C.subs.delete(fn); }
export const copyPicked = () => { try { return Boolean(localStorage.getItem(FLAG)); } catch { return false; } };

/** A name Windows, exFAT and macOS all take. */
export function safeName(s, fallback = 'Unnamed', max = 80) {
  // eslint-disable-next-line no-control-regex
  const t = String(s ?? '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[. ]+$/, '');
  return !t || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(t) ? fallback : t;
}
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'text/csv': 'csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.ms-excel.sheet.macroEnabled.12': 'xlsm' };
/** Where one invoice goes: [year, supplier] and the file name without its ending. */
export function placeOf(bill, supplier) {
  const s = safeName(supplier, 'Unknown supplier', 60), date = /^\d{4}-\d{2}-\d{2}$/.test(bill.date || '') ? bill.date : '';
  return { dirs: [date ? date.slice(0, 4) : 'No date', s], base: safeName([date, s, bill.number].filter(Boolean).join(' '), 'Invoice', 120) };
}
export const endingOf = (file) => EXT[file.contentType] || (/\.([a-z0-9]{2,4})$/i.exec(file.filename || '')?.[1] || 'bin').toLowerCase();

/** The workbook: sheets anyone can open in Excel, sorted and with headings. */
export function copyBook(store, today) {
  const src = sources(store), names = vendorNames(store), jobs = new Map(store.list('jobs').map((j) => [j.id, jobLabel(j)]));
  const parts = buildParts({ ...src, today }), all = overview(null, { all: spendLines(src) });
  const stock = shelfRows({ items: src.items }), took = shelfUses(src).reverse();
  const cents = (c) => Math.round(c) / 100, who = (x) => names.get(x.vendorId) || x.supplier || '';
  const head = { font: { bold: true }, fill: '#e8e8ed' };
  const sheet = (name, cols, heads, rows) => ({ name, cols, rows: [{ cells: heads.map((v) => ({ v, s: head })) }, ...rows.map((r) => ({ cells: r.map((v) => (v == null || v === '' ? null : { v })) }))] });
  const buys = parts.flatMap((p) => p.purchases.map((x) => ({ ...x, part: p.name }))).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return buildXlsx({ sheets: [
    sheet('Purchases', [12, 24, 16, 18, 44, 10, 8, 12, 12, 30], ['Date', 'Supplier', 'Invoice', 'Part number', 'Description', 'Quantity', 'Unit', 'Price', 'Amount', 'Project'], buys.map((x) => [x.date, who(x), x.number, x.partNo, x.name || x.part, x.qty, unitLabel(x.unit), Math.round(x.dollars * 10_000) / 10_000, cents(x.amountCents), jobs.get(x.jobId) || ''])),
    sheet('Parts', [44, 20, 8, 12, 12, 12, 14, 24, 12, 14], ['Part', 'Part number', 'Unit', 'Last price', 'Lowest', 'Highest', 'Last bought', 'Last supplier', 'Quantity', 'Spent'], parts.map((p) => [p.name, p.partNos[0], unitLabel(p.unit), p.last?.price, p.low, p.high, p.last?.date, p.last ? who(p.last) : '', p.qty, cents(p.spentCents)])),
    sheet('Projects', [40, 14, 14, 10, 14, 14], ['Project', 'First purchase', 'Last purchase', 'Items', 'Before tax', 'With tax'], all.jobs.map((j) => [jobs.get(j.jobId) || 'A deleted job', j.first, j.last, j.lines, cents(j.cents), cents(jobTotals(j.jobId, src).totalCents)])),
    sheet('Suppliers', [32, 12, 14, 14], ['Supplier', 'Invoices', 'Last invoice', 'Before tax'], all.suppliers.map((s) => [who(s) || 'Not known', s.invoices, s.last, cents(s.cents)])),
    ...(stock.length ? [sheet('Shelf stock', [44, 12, 10, 14, 30, 14], ['Item', 'On the shelf', 'Unit', 'Worth', 'Where', 'Reorder below'], stock.map((r) => [r.item.name, r.qty, r.item.unit, cents(r.worthCents), Object.entries(r.item.spots || {}).map(([id, s]) => [store.get('locations', id)?.name, spotLabel(s)].filter(Boolean).join(' ')).join(', '), r.item.reorderPoint || '']))] : []),
    ...(took.length ? [sheet('Taken from the shelf', [12, 44, 10, 10, 14, 40], ['Date', 'Item', 'Quantity', 'Unit', 'Cost', 'Project'], took.map((u) => [u.date, u.name, u.qty, u.unit, cents(u.cents), jobs.get(u.jobId) || '']))] : []),
  ] });
}

async function put(dir, name, data) {
  const f = await dir.getFileHandle(name, { create: true });
  const w = await f.createWritable();
  try { await w.write(data); await w.close(); } catch (e) { await w.abort?.().catch(() => {}); throw e; }
}

/** Copy what is new since last time. One at a time; a drive that is unplugged is told, not an error in the app. */
export async function copyNow(ctx) {
  clearTimeout(C.timer);
  if (C.busy || !['on', 'error'].includes(C.state)) return false;
  C.busy = true; C.message = null; C.files = 0; C.total = 0; tell();
  const { store, ui } = ctx;
  try {
    const v = await kvGet(KEY);
    if (!v?.handle || v.tenant !== C.tenant) { C.state = 'off'; return false; }
    if ((await v.handle.queryPermission({ mode: 'readwrite' })) !== 'granted') { C.state = 'paused'; return false; }
    const names = vendorNames(store), done = { ...(v.done || {}) };
    const bills = store.list('bills', (b) => ['open', 'paid'].includes(b.status) && b.source?.supplierEmailId, { omit: ['receipt'] });
    const want = bills.map((b) => ({ b, at: placeOf(b, names.get(b.vendorId)) })).filter(({ b, at }) => done[b.id] !== `${at.dirs.join('/')}/${at.base}`);
    C.total = want.length; tell();
    const root = await v.handle.getDirectoryHandle('Invoices', { create: true });
    const keep = async () => { const now = await kvGet(KEY); if (now?.tenant === C.tenant) await kvSet(KEY, { ...now, done, last: C.last }); };
    let missed = 0;
    for (const { b, at } of want) {
      if (C.state === 'off') return false;
      let d;
      try { d = await api.get(`${SM}/${b.source.supplierEmailId}`); } catch (e) { if (e?.status === 404) { done[b.id] = `${at.dirs.join('/')}/${at.base}`; continue; } if (!navigator.onLine || !e?.status) throw Object.assign(new Error('offline'), { offline: true }); missed++; continue; }
      let dir = root;
      for (const n of at.dirs) dir = await dir.getDirectoryHandle(n, { create: true });
      let ok = true;
      for (const [i, a] of (d.attachments || []).entries()) {
        const res = await apiFetch(`${SM}/${d.id}/files/${a.n}`, { method: 'GET', credentials: 'include', cache: 'no-store' });
        if (!res.ok) { if (res.status !== 404) ok = false; continue; }
        await put(dir, `${at.base}${i ? ` (${i + 1})` : ''}.${endingOf(a)}`, await res.blob());
      }
      if (ok) { done[b.id] = `${at.dirs.join('/')}/${at.base}`; C.files++; } else missed++;
      if (C.files % 10 === 0) await keep();
      tell();
    }
    await put(v.handle, BOOK, new Blob([copyBook(store, ui.today())]));
    C.last = Date.now(); C.state = 'on';
    C.message = missed ? `${missed} couldn’t be fetched. They are tried again next time.` : null;
    await keep();
    return true;
  } catch (e) {
    if (e?.name === 'NotAllowedError') C.state = 'paused';
    else if (e?.offline) C.message = 'Offline. It carries on when you are back.';
    else {
      C.state = 'error';
      C.message = e?.name === 'NotFoundError' ? 'The drive or folder isn’t there. Plug it in, then copy again.' : e?.name === 'QuotaExceededError' ? 'The drive is full.' : e?.name === 'NoModificationAllowedError' ? 'A file is open in Excel. Close it, then copy again.' : 'Couldn’t write to the folder. Check the drive, then copy again.';
    }
    return false;
  } finally { C.busy = false; tell(); }
}

const listen = (ctx) => {
  C.off?.();
  const offs = ['bills', 'priceHistory', 'stockMoves'].map((c) => ctx.store.on(c, () => { clearTimeout(C.timer); if (C.state === 'on') C.timer = setTimeout(() => copyNow(ctx), WAIT); }));
  C.off = () => { offs.forEach((f) => f()); clearTimeout(C.timer); C.off = null; };
};

/** Carry on where this device left off, for this company. */
export async function resumeCopy(ctx, tenant) {
  if (!canCopy() || !tenant || (C.tenant === tenant && C.state !== 'off')) return;
  const v = await kvGet(KEY);
  if (!v?.handle || v.tenant !== tenant) return;
  Object.assign(C, { tenant, name: v.handle.name, last: v.last || null });
  C.state = (await v.handle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt')) === 'granted' ? 'on' : 'paused';
  tell(); listen(ctx);
  if (C.state === 'on') copyNow(ctx);
}
/** Pick the folder (a tap is needed), and make the first copy. */
export async function pickCopy(ctx, tenant) {
  let handle;
  try { handle = await globalThis.showDirectoryPicker({ id: 'fishtape-copy', mode: 'readwrite' }); } catch (e) { if (e?.name === 'AbortError') return false; throw e; }
  await kvSet(KEY, { tenant, handle, done: {}, last: null });
  try { localStorage.setItem(FLAG, '1'); } catch { /* private mode */ }
  Object.assign(C, { tenant, name: handle.name, state: 'on', last: null, message: null });
  listen(ctx); tell(); copyNow(ctx);
  return true;
}
/** After a tap: the browser's OK again, then copy. */
export async function allowCopy(ctx) {
  const v = await kvGet(KEY);
  if (!v?.handle) return false;
  const ok = (await v.handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied')) === 'granted';
  if (ok) { C.state = 'on'; C.message = null; tell(); copyNow(ctx); }
  return ok;
}
export async function stopCopy() {
  C.off?.();
  await kvSet(KEY, null).catch(() => {});
  try { localStorage.removeItem(FLAG); } catch { /* private mode */ }
  Object.assign(C, { state: 'off', name: null, last: null, message: null }); tell();
}
