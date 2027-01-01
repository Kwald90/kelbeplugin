// Parts & prices: one supplier invoice. Before filing (#/parts/invoices/:id) the page itself beside what
// was read, to correct, link to the price book and put on jobs, line by line. After filing
// (#/parts/bills/:id) the same lines from the bill, where jobs and links can still be changed.
import { api, apiFetch } from '../session.js';
import { loadPdfJs, release } from '../canvas/plansets-ui.js';
import { moneyFormatter } from './money.js';
import { jobLabel } from './job-focus.js';
import { isLocked, locksFrom, zoneFor } from './closing.js';
import { dueFromTerms, purchasingAllowed, vendorChoices, vendorName } from './purchasing.js';
import { COLUMN_ROLES, findHeader, headKey, headerCandidates, signatureOf, unpackRows } from './invoice-table.js';
import { KIND_TEXT, PER_LABEL, STOCK, TAX_KINDS, applyJob, byJob, check, draftFrom, editLine, newLine, openText, readingBody, settleJobs, toCadRate } from './parts-review.js';
import { lineName, normPart, partIndex, priceCheck, productNo, splitLine, supplierFamily, unitCost } from './parts.js';
import { sureJob } from './parts-inbox-ui.js';
import { NO_JOB, SI, SM, addItemSheet, billHref, jobHref, linkNumber, partHref, partsOf, pctText, pickItem, pickJob, pickLineJob, pull, qtyText, searchSheet, setup, shortDate, sources, suggestionsFor, usTotal, vendorNames } from './parts-ui.js';
import { aiAccountsSheet } from './parts-setup-ui.js';
import { askAi } from './ai-consent.js';
import { stockPo } from './supplier-mail.js';
import { paidHow, payOne, unpayOne } from './parts-pay-ui.js';
import { billShelfGroup, billToolsRow, shelfOn, shelfSwitch } from './parts-shelf-ui.js';
import { shelfable } from './shelf.js';

/** An amount in US dollars, as this app writes money. */
const usd = (money, cents) => `US ${money(cents)}`;
const AI = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini' };
const WIDE = '(min-width: 1100px)';

// ---- the page itself --------------------------------------------------------------------------------

/** The original, drawn: PDF pages, a picture, or a spreadsheet's rows. Returns { el, off }. */
function originalView(ctx, inv) {
  const { ui } = ctx;
  const { h } = ui;
  const body = h('div', { class: 'pt-paper-body', tabindex: '0', 'aria-label': 'The original invoice' });
  const file = inv.attachments.find((a) => a.contentType === 'application/pdf') || inv.attachments.find((a) => /^image\/(jpeg|png)$/.test(a.contentType)) || inv.attachments[0];
  let zoom = 1, pdf = null, gone = false, blobUrl = null, blob = null, drawing = 0;
  const canvases = [];
  const zoomTo = (z) => { zoom = Math.min(3, Math.max(0.6, z)); if (pdf) drawPdf(); else body.querySelector('img')?.style.setProperty('width', `${zoom * 100}%`); };
  const save = async () => { try { blob ||= await fetchFile(); ui.download(file.filename, blob, file.contentType); } catch (e) { ui.toast(e.message, 'error'); } };
  const bar = h('div', { class: 'pt-paper-bar' }, h('span', { class: 'pt-paper-name' }, file?.filename || 'Original'),
    h('span', { class: 'row' }, ui.button('', { icon: 'minus', size: 'sm', title: 'Smaller', onClick: () => zoomTo(zoom - 0.25) }), ui.button('', { icon: 'plus', size: 'sm', title: 'Larger', onClick: () => zoomTo(zoom + 0.25) }), file ? ui.button('', { icon: 'download', size: 'sm', title: 'Download the original', onClick: save }) : null));
  const el = h('section', { class: 'pt-paper', 'aria-label': 'Original' }, bar, body);

  async function fetchFile() {
    const res = await apiFetch(`${SM}/${inv.id}/files/${file.n}`, { method: 'GET', credentials: 'include', cache: 'no-store' });
    if (!res.ok) throw new Error('The original is no longer kept.');
    return res.blob();
  }
  const freeCanvases = () => { canvases.splice(0).forEach(release); };
  async function drawPdf() {
    const run = ++drawing;
    const width = Math.max(280, body.clientWidth - 2) * zoom, dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const frag = [];
    const old = canvases.splice(0);
    // One invoice out of a longer file: only its own pages.
    const mine = file.pages?.length ? file.pages.filter((n) => n <= pdf.numPages) : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    for (const [i, n] of mine.slice(0, 15).entries()) {
      const page = await pdf.getPage(n);
      if (gone || run !== drawing) { page.cleanup(); return; }
      const base = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: (width / base.width) * dpr });
      const c = h('canvas', { class: 'pt-paper-page', role: 'img', 'aria-label': `Page ${n} of ${pdf.numPages}` });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height); c.style.width = `${Math.round(vp.width / dpr)}px`;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      page.cleanup(); canvases.push(c); frag.push(c);
      if (i === 0) ui.clear(body);
      if (run === drawing) body.append(c);
    }
    old.forEach(release);
    if (mine.length > 15) body.append(h('p', { class: 'muted' }, `${mine.length - 15} more pages. Download the file to see them.`));
  }
  function drawSheet() {
    const rows = unpackRows(inv.tables[0]?.rows || []);
    const n = Math.max(1, ...rows.map((r) => r.cells.length));
    ui.clear(body).append(rows.length ? h('div', { class: 'pt-sheet-wrap' }, h('table', { class: 'pt-sheet' }, h('tbody', null, rows.slice(0, 200).map((r) => h('tr', null, r.cells.map((c) => h('td', null, c.s)), r.cells.length < n ? h('td', { colspan: n - r.cells.length }) : null)))))
      : h('pre', { class: 'pt-text' }, inv.text || 'No preview for this file. Download it to open it.'));
  }
  async function load() {
    if (!file) { drawSheet(); return; }
    if (!/pdf$|^image\//.test(file.contentType)) { drawSheet(); return; }
    body.append(h('div', { class: 'pt-skeleton is-page' }, h('span')));
    try {
      blob = await fetchFile();
      if (gone) return;
      if (file.contentType === 'application/pdf') {
        const lib = await loadPdfJs();
        pdf = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
        if (gone) { pdf.destroy(); return; }
        await drawPdf();
      } else { blobUrl = URL.createObjectURL(blob); ui.clear(body).append(h('img', { src: blobUrl, alt: 'The original invoice' })); }
    } catch (e) { if (!gone) ui.clear(body).append(ui.empty({ compact: true, icon: 'alert', title: 'Can’t show the original', text: e.message })); }
  }
  return { el, load, off: () => { gone = true; drawing++; freeCanvases(); pdf?.destroy().catch(() => {}); if (blobUrl) URL.revokeObjectURL(blobUrl); } };
}

// ---- lines, before and after filing ------------------------------------------------------------------

/**
 * The lines with their job and price-book chips. `o`: { lines, vendorId, invoiceJobId, parts, billId, date,
 * readOnly, us (amounts are in US dollars), rate (what they are worth in Canadian), perItem (a full-size job button on every line),
 * selected (Set of keys), onSelect, onJob(line), onSplit(line), onItem(line), onOpen(line), onWords(line) }.
 */
function linesList(ctx, o) {
  const { ui, store } = ctx;
  const { h } = ui;
  const cad = moneyFormatter(store.settings()), rate = o.rate === undefined ? 1 : o.rate;
  const money = (c) => (o.us ? usd(cad, c) : cad(c));
  const src = o.src, index = partIndex(src), names = vendorNames(store);
  const byKey = new Map(o.parts.map((p) => [p.key, p]));
  return h('ol', { class: 'pt-lines' }, o.lines.map((l, i) => {
    const material = !l.costType || l.costType === 'material';
    const r = material ? index.resolve(l, o.vendorId) : { key: null };
    const c = material ? unitCost(l) : null;
    const pc = r.key && c && rate && l.amountCents > 0 ? priceCheck(byKey.get(r.key), { dollars: c.dollars * rate, unit: c.unit, date: o.date || '', vendorId: o.vendorId, billId: o.billId }) : null;
    const item = r.itemId ? store.get('items', r.itemId) : null;
    const job = l.jobId ? store.get('jobs', l.jobId) : null, whole = o.invoiceJobId ? store.get('jobs', o.invoiceJobId) : null;
    const name = lineName(l);
    const bad = l.checked === false;
    const bare = o.onOpen && !o.readOnly && l.partNo && name === l.partNo; // only a number: say what it is
    return h('li', { class: ['pt-line', bad ? 'is-doubtful' : null, o.selected?.has(l.key) ? 'is-picked' : null], dataset: { line: String(i) } },
      o.onSelect ? h('label', { class: 'pt-tick' }, h('input', { type: 'checkbox', checked: o.selected.has(l.key), 'aria-label': `Select ${name}`, onChange: (e) => o.onSelect(l, e.target.checked) })) : null,
      h('div', { class: 'pt-line-main' },
        h(o.onOpen ? 'button' : 'div', { class: 'pt-line-top', type: o.onOpen ? 'button' : null, onClick: o.onOpen ? () => o.onOpen(l) : null },
          h('span', { class: 'pt-line-name' }, name),
          h('span', { class: 'pt-line-amt num' }, money(l.amountCents)),
          h('span', { class: 'pt-line-sub' }, [l.partNo, `${qtyText(l.qty)}${l.uom ? ` ${l.uom}` : ''}${l.price != null ? ` at $${Number(l.price).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${l.per > 1 ? ` ${PER_LABEL[l.per]}` : ''}` : ''}`].filter(Boolean).join(' · ')),
          bare ? h('span', { class: 'pt-line-add' }, ui.icon('edit', 14), 'Add a description') : null),
        bad ? h('p', { class: 'pt-line-warn' }, ui.icon('alert', 14), l.flags?.includes('math') ? 'Quantity times price isn’t the line total. Check it against the page.' : 'Part of this line couldn’t be read. Check it against the page.') : null,
        o.perItem ? h('button', { type: 'button', class: ['pt-line-job', job || whole ? 'is-set' : null], disabled: o.readOnly, onClick: () => o.onJob(l), 'aria-label': `Job for ${name}: ${jobLabel(job || whole) || NO_JOB}`, dataset: { lineJob: String(i) } }, ui.icon('briefcase', 16), h('span', null, jobLabel(job || whole) || (o.readOnly ? NO_JOB : 'Pick a job')), o.readOnly ? null : ui.icon('chevron-right', 16)) : null,
        h('div', { class: 'pt-chips' },
          o.onWords && !o.readOnly ? h('button', { type: 'button', class: 'pt-chip', onClick: () => o.onWords(l), 'aria-label': `Edit ${name}`, dataset: { lineWords: String(i) } }, ui.icon('edit', 14), h('span', null, 'Edit')) : null,
          o.perItem ? (o.onSplit && !o.readOnly && Math.abs(Number(l.qty) || 0) > 1 ? h('button', { type: 'button', class: 'pt-chip', onClick: () => o.onSplit(l), 'aria-label': `Split ${name} across jobs`, dataset: { lineSplit: String(i) } }, ui.icon('copy', 14), h('span', null, 'Split')) : null)
            : h('button', { type: 'button', class: ['pt-chip', l.jobId || o.invoiceJobId ? 'is-set' : null], disabled: o.readOnly, onClick: () => o.onJob(l), 'aria-label': `Job for ${name}: ${jobLabel(job || whole) || NO_JOB}`, dataset: { lineJob: String(i) } }, ui.icon('briefcase', 14), h('span', null, job ? job.number || job.title : whole ? `${whole.number || whole.title}` : 'No job')),
          material ? h('button', { type: 'button', class: ['pt-chip', item ? 'is-set' : null], disabled: o.readOnly, onClick: () => o.onItem(l, r, item), dataset: { lineItem: String(i) } }, ui.icon('box', 14), h('span', null, item ? item.sku || item.name : 'Not in price book')) : h('span', { class: 'pt-chip is-plain' }, l.costType === 'other' ? 'Charge' : l.costType),
          pc && pc.changePct != null ? (Math.abs(pc.changePct) >= 0.5 ? h('a', { class: ['pt-chip is-price', pc.changePct > 0 ? 'is-up' : 'is-down'], href: partHref(r.key) }, `${pc.changePct > 0 ? 'Up' : 'Down'} ${pctText(pc.changePct)} since ${shortDate(ui, pc.previous.date)}`) : h('a', { class: 'pt-chip is-plain', href: partHref(r.key) }, 'Same price as last time')) : material && c && !byKey.get(r.key)?.purchases.some((p) => p.billId !== o.billId) ? h('span', { class: 'pt-chip is-plain' }, 'First time bought') : null,
          pc?.cheaper ? h('a', { class: 'pt-chip is-price is-down', href: partHref(r.key) }, `${names.get(pc.cheaper.vendorId) || pc.cheaper.supplier}: ${pctText(pc.cheaper.savePct)} less`) : null)));
  }));
}

/** Put one line on several jobs. onDone(newLines). */
function splitSheet(ctx, line, invoiceJobId, onDone) {
  const { ui, store } = ctx;
  const { h } = ui;
  let shares = [{ qty: Number(line.qty) || 0, jobId: line.jobId || null }, { qty: 0, jobId: invoiceJobId ? STOCK : null }];
  const label = (j) => (j === STOCK ? NO_JOB : jobLabel(store.get('jobs', j || invoiceJobId)) || NO_JOB);
  const host = h('div'), left = h('p', { class: 'pt-left', role: 'status' });
  const total = Number(line.qty) || 0;
  const status = () => { const d = Math.round((total - shares.reduce((s, x) => s + (Number(x.qty) || 0), 0)) * 1000) / 1000; left.textContent = d === 0 ? `All ${qtyText(total)} placed` : d > 0 ? `${qtyText(d)} left to place` : `${qtyText(-d)} too many`; left.classList.toggle('is-bad', d !== 0); };
  const draw = () => {
    ui.clear(host).append(ui.listGroup({}, shares.map((s, n) => {
      const q = h('input', { class: 'mx-inline', type: 'number', step: 'any', inputmode: 'decimal', value: s.qty || '', placeholder: '0', 'aria-label': `Quantity ${n + 1}` });
      q.addEventListener('input', () => { s.qty = Number(q.value) || 0; status(); });
      return h('div', { class: 'pt-share' }, h('button', { type: 'button', class: 'pt-chip is-set', onClick: async () => { const j = await pickLineJob(ctx, { invoiceJobId, current: s.jobId }); if (j !== null) { s.jobId = j || null; draw(); } } }, ui.icon('briefcase', 14), h('span', null, label(s.jobId))), q,
        shares.length > 2 ? ui.button('', { icon: 'x', size: 'sm', variant: 'ghost', title: 'Remove', onClick: () => { shares.splice(n, 1); draw(); } }) : null);
    }), ui.listRow({ icon: 'plus', tone: 'gray', title: 'Another job', chevron: false, onClick: () => { shares.push({ qty: 0, jobId: invoiceJobId ? STOCK : null }); draw(); } })), left);
    status();
  };
  draw();
  const sheet = ui.openSheet({ title: 'Split across jobs', subtitle: `${lineName(line)}: ${qtyText(total)} ${line.uom || ''}`, body: host, actions: [ui.button('Split', { variant: 'primary', onClick: () => {
    try { onDone(splitLine(line, shares.filter((s) => Number(s.qty)))); sheet.close(); } catch (e) { ui.toast(e.message, 'error', 4000); }
  } })] });
  sheet.el?.classList?.add('pt-grouped');
}

/** Correct one line. onSave(line), onSplit(lines), onRemove(). */
function lineSheet(ctx, line, { invoiceJobId = null, onSave, onSplit, onRemove, isNew }) {
  const { ui } = ctx;
  const { h } = ui;
  let l = { ...line };
  const money = (c) => ui.centsToInput(c);
  const inputs = {};
  const status = h('p', { class: 'pt-left', role: 'status' });
  const mark = () => { status.textContent = l.checked === false ? 'Quantity times price isn’t the line total.' : 'The line adds up.'; status.classList.toggle('is-bad', l.checked === false); right.hidden = l.checked !== false; };
  const field = (label, name, attrs, get, opts = {}) => {
    const el = h('input', { name, value: l[name] == null ? '' : name === 'amountCents' ? money(l[name]) : l[name], ...attrs });
    el.addEventListener('input', () => {
      l = editLine(l, { [name]: get(el.value) });
      if (name !== 'amountCents' && inputs.amountCents !== document.activeElement) inputs.amountCents.value = money(l.amountCents);
      mark();
    });
    inputs[name] = el;
    return h('label', { class: ['field', opts.span ? 'span-2' : null] }, h('span', null, label), el);
  };
  const right = ui.button('It’s right as printed', { size: 'sm', onClick: () => { l = editLine(l, { checked: true }); mark(); } });
  const per = h('select', { name: 'per' }, Object.entries(PER_LABEL).map(([v, t]) => h('option', { value: v, selected: Number(v) === (l.per || 1) }, t)));
  per.addEventListener('change', () => { l = editLine(l, { per: Number(per.value) }); inputs.amountCents.value = money(l.amountCents); mark(); });
  const kind = h('select', { name: 'costType' }, [['material', 'Material'], ['equipment', 'Tool or equipment'], ['other', 'Charge (freight, reels, levy)'], ['subcontract', 'Subcontract']].map(([v, t]) => h('option', { value: v, selected: v === (l.costType || 'material') }, t)));
  kind.addEventListener('change', () => { l = { ...l, costType: kind.value }; });
  const numOf = (v) => (v.trim() === '' ? null : Number(v));
  const body = h('div', { class: 'stack' }, h('div', { class: 'form-grid' },
    field('Description', 'description', { type: 'text', maxlength: '300' }, (v) => v, { span: true }),
    field('Part number', 'partNo', { type: 'text', maxlength: '40', autocapitalize: 'characters' }, (v) => v || null),
    h('label', { class: 'field' }, h('span', null, 'What it is'), kind),
    field('Quantity', 'qty', { type: 'number', step: 'any', inputmode: 'decimal' }, (v) => numOf(v) ?? 0),
    field('Unit', 'uom', { type: 'text', maxlength: '8', placeholder: 'EA, FT, M' }, (v) => v.toUpperCase() || null),
    field('Price', 'price', { type: 'number', step: 'any', inputmode: 'decimal' }, numOf),
    h('label', { class: 'field' }, h('span', null, 'Price is'), per),
    field('Discount %', 'discountPct', { type: 'number', step: 'any', inputmode: 'decimal' }, (v) => numOf(v) || 0),
    field('Line total', 'amountCents', { type: 'number', step: '0.01', inputmode: 'decimal' }, (v) => ui.parseMoney(v) || 0)),
  h('div', { class: 'row' }, status, right),
  isNew ? null : ui.listGroup({}, ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Split across jobs', subtitle: 'Some for one job, some for another', onClick: () => { sheet.close(); splitSheet(ctx, l, invoiceJobId, onSplit); } }), ui.listRow({ title: 'Remove this line', danger: true, onClick: () => { sheet.close(); onRemove(); } })));
  mark();
  const sheet = ui.openSheet({ title: isNew ? 'Add a line' : 'Line', body, detent: 'large', actions: [ui.button(isNew ? 'Add' : 'Done', { variant: 'primary', onClick: () => { onSave(l); sheet.close(); } })] });
}

/** The words of a line that is already filed: its part number and description. onSave({ partNo, description }). */
function wordsSheet(ctx, line, onSave) {
  const { ui } = ctx, name = lineName(line);
  ui.formSheet({
    title: 'Part number and description', submitLabel: 'Save',
    fields: [
      { label: 'Part number', name: 'partNo', value: line.partNo || '', span: true, hint: 'Its prices are kept under this number, so use the one the supplier uses' },
      { label: 'Description', name: 'description', type: 'textarea', rows: 3, value: name === line.partNo || name === 'Item' ? '' : name, span: true },
    ],
    extra: ctx.ui.h('p', { class: 'muted' }, 'Quantity, price, total and job stay as they are.'),
    onSubmit: (v) => {
      const partNo = String(v.partNo || '').trim().slice(0, 40), words = String(v.description || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!partNo && !words) { ui.toast('Give it a number or a description', 'error'); return false; }
      onSave({ partNo: partNo || null, description: [partNo, words].filter(Boolean).join(' · ') });
      return true;
    },
  });
}

/** After "which item is it?": link, add or unlink. apply(itemId|null) keeps it on the line. */
async function itemFlow(ctx, line, vendorId, supplier, resolved, item, apply) {
  const { ui } = ctx;
  if (item) {
    const act = await searchSheet(ui, { title: item.name, subtitle: [item.sku, line.partNo].filter(Boolean).join(' · '), search: () => [
      { id: 'open', title: 'See its prices', subtitle: 'Every purchase, by supplier', icon: 'activity', tone: 'blue' }, { id: 'change', title: 'It’s a different item', icon: 'edit', tone: 'amber' }] });
    if (act === 'open') { ctx.nav(partHref(resolved.key)); return; }
    if (act !== 'change') return;
  }
  const id = await pickItem(ctx, line, { current: item?.id || null });
  if (id === null) return;
  const link = (itemId) => { apply(itemId); if (itemId && line.partNo) linkNumber(ctx, itemId, { vendorId, supplier, partNo: productNo(line), uom: line.uom }); };
  if (id === '__new') addItemSheet(ctx, { ...line, family: vendorId ? null : supplier ? supplierFamily({ id: `name:${normPart(supplier).slice(0, 40)}`, name: supplier }) : null }, vendorId, (it) => link(it.id));
  else { link(id || null); if (id) ui.toast(line.partNo ? 'Linked. It is recognised from now on.' : 'Linked', 'success'); }
}

// ---- which column is which ---------------------------------------------------------------------------

function columnsSheet(ctx, inv, onDone) {
  const { ui } = ctx;
  const { h } = ui;
  const found = [];
  inv.tables.forEach((t) => {
    const rows = unpackRows(t.rows);
    // The headings Fishtape reads by itself come first: they can stand on several rows.
    const own = findHeader(rows);
    if (own) found.push({ rows, index: own.index + own.span - 1, columns: own.columns, cells: own.columns });
    for (const c of headerCandidates(rows, 4)) if (!own || signatureOf(c.columns) !== own.signature) found.push({ rows, index: c.index, columns: c.columns, cells: rows[c.index].cells });
  });
  if (inv.layout) {
    const same = found.findIndex((f) => signatureOf(f.columns) === inv.layout.signature);
    const f = same >= 0 ? found.splice(same, 1)[0] : { rows: [], index: -1, cells: null, columns: [] };
    found.unshift({ ...f, columns: inv.layout.columns.map((c) => ({ ...c })), signature: inv.layout.signature });
  }
  if (!found.length) { ui.toast('No column headings were found on this one. Read it with AI, or type it in.', 'warning', 5000); return; }
  let at = 0;
  const host = h('div');
  const samples = (f, n) => {
    const cell = f.cells?.[n];
    if (!cell) return '';
    const out = [];
    for (const r of f.rows.slice(f.index + 1, f.index + 12)) {
      const c = r.cells.find((x) => Math.min(x.x2, cell.x2) - Math.max(x.x, cell.x) > 0) || r.cells.filter((x) => Math.abs(x.x2 - cell.x2) < 12 || Math.abs(x.x - cell.x) < 6)[0];
      if (c?.s && r.cells.length >= 3) out.push(c.s);
      if (out.length === 3) break;
    }
    return out.join(', ');
  };
  const draw = () => {
    const f = found[at];
    ui.clear(host).append(...[
      found.length > 1 ? h('label', { class: 'field' }, h('span', null, 'The row with the headings'), h('select', { onChange: (e) => { at = Number(e.target.value); draw(); } }, found.map((x, n) => h('option', { value: String(n), selected: n === at }, x.columns.map((c) => c.text).join(' | ').slice(0, 90))))) : null,
      ui.listGroup({ footer: 'Fishtape remembers this for every later invoice with the same headings.' }, f.columns.map((c, n) => {
        const sel = h('select', { class: 'mx-inline', 'aria-label': `${c.text} is` }, h('option', { value: '' }, 'Pick one'), COLUMN_ROLES.map((r) => h('option', { value: r.id, selected: r.id === c.role }, r.label)));
        sel.addEventListener('change', () => { c.role = sel.value || null; });
        return ui.listRow({ title: c.text, subtitle: samples(f, n) || null, accessory: sel, chevron: false });
      }))].filter(Boolean));
  };
  draw();
  const go = ui.button('Read it again', { variant: 'primary', onClick: async () => {
    const f = found[at], columns = {};
    for (const c of f.columns) { const k = headKey(c.text); if (k) columns[k] = c.role || 'ignore'; }
    go.disabled = true;
    try {
      const d = await api.post(`${SI}/${inv.id}/layout`, { signature: f.signature || signatureOf(f.columns), columns, vendorId: inv.vendorId || null });
      forget(); onDone(d);
      if (d.refused) ui.toast('Those columns read less of this page, so Fishtape used its own reading', 'info', 5000);
      else ui.toast(d.others ? `Read again, and ${d.others} other waiting invoice${d.others === 1 ? '' : 's'} too` : 'Read again', 'success', 3500);
    } catch (e) { ui.toast(e.message, 'error', 5000); go.disabled = false; }
  } });
  const forget = () => sheet.close();
  const sheet = ui.openSheet({ title: 'Which column is which?', subtitle: 'Match each heading once', detent: 'large', body: host, actions: [go] });
  sheet.el?.classList?.add('pt-grouped');
}

// ---- before filing ----------------------------------------------------------------------------------

export function renderInvoice(root, ctx, id) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const cad = moneyFormatter(store.settings()), money = (c) => (draft?.currency === 'USD' ? usd(cad, c) : cad(c));
  const host = h('div', { class: 'pt-review-host' }, h('div', { class: 'pt-skeleton' }, h('span'), h('span'), h('span')));
  const page = ui.page({ title: 'Supplier invoice', back: { href: '#/parts', label: 'Parts & prices' }, className: 'pt-review' }, host);
  root.append(page);
  const offs = [];
  let gone = false, filing = false, inv = null, draft = null, paper = null, dirty = false, saving = null, timer = null, poll = null, saveTries = 0, jobId, jobPicked = false, perItem, view = 'details', aiBusy = false, shelf = Boolean(store.settings().parts?.shelf);
  const selected = new Set();
  let bank = null; // the Bank of Canada's rate for this invoice's day: { day, rate, date } or { day, error }
  let parts = null, src = null;
  const refreshParts = () => { src = sources(store); parts = partsOf(ctx); };

  const heads = h('div'), jobHost = h('div'), shelfHost = h('div'), facts = h('div'), details = h('div', { class: 'pt-details' }), linesHost = h('div'), totals = h('div'), barHost = h('div', { class: 'pt-bar' }), saveNote = h('span', { class: 'pt-saved', role: 'status' });

  async function save() {
    clearTimeout(timer); timer = null;
    if (saving) await saving;
    if (!dirty || gone && !draft) return;
    dirty = false; saveNote.textContent = 'Saving';
    saving = (async () => {
      try {
        const body = readingBody(draft, jobPicked ? jobId : undefined);
        // A part, supplier or job added a moment ago has to reach the server before a reading that names it.
        const named = new Set([body.vendorId, body.jobId, ...body.lines.flatMap((l) => [l.itemId, l.jobId])].filter(Boolean));
        const waiting = () => store.queue.some((e) => named.has(e.id) && e.state !== 'rejected');
        for (let n = 0; n < 3 && waiting(); n++) await pull(ctx);
        const d = await api.put(`${SI}/${id}/reading`, body);
        inv = { ...inv, status: d.status, note: d.note, open: d.open, billId: d.billId, corrected: true, readBy: d.readBy, suggestions: suggestionsFor(ctx, d) };
        if (!draft.vendorId && d.vendorId) { draft.vendorId = d.vendorId; if (!gone) { drawFacts(); drawLines(); } }
        saveNote.textContent = 'Saved';
        saveTries = 0;
      } catch (e) {
        dirty = true; saveNote.textContent = 'Not saved';
        const again = !e.status || e.status === 429 || e.status >= 500; // the connection, not the invoice: keep trying
        if (!gone && !saveTries) ui.toast(again ? 'Couldn’t reach Fishtape. Trying again.' : e.message || 'Couldn’t save', 'error', 4000);
        if (!gone && again) timer = setTimeout(save, Math.min(60_000, 4000 * 2 ** saveTries++));
      }
      saving = null;
      if (!gone) drawHead();
    })();
    await saving;
  }
  const changed = () => { dirty = true; saveNote.textContent = 'Editing'; clearTimeout(timer); timer = setTimeout(save, 900); drawTotals(); drawHead(); drawBar(); };

  function take(d) { inv = { ...d, suggestions: suggestionsFor(ctx, d) }; draft = draftFrom(d); selected.clear(); dirty = false; if (jobId === undefined) { jobPicked = Boolean(d.pickedJob); jobId = d.pickedJob === 'none' ? null : d.pickedJob || sureJob(inv.suggestions); }
    if (perItem === undefined || draft.lines.some((l) => l.jobId)) perItem = draft.lines.some((l) => l.jobId) || Boolean(store.settings().parts?.jobPerItem);
    refreshParts(); }

  async function readAi() {
    let s;
    try { s = await setup(true); } catch (e) { ui.toast(e.message, 'error'); return; }
    if (!s.ai.provider) { aiAccountsSheet(ctx, { onConnected: readAi }); return; }
    if (!(await askAi(ui, s.ai.provider))) return;
    if (inv.corrected && inv.readBy === 'person' && !(await ui.confirmDialog('What you typed on this invoice will be replaced by what the AI reads.', { title: 'Read it with AI?', okLabel: 'Read it', danger: false }))) return;
    clearTimeout(timer); dirty = false; if (saving) await saving;
    aiBusy = true; drawHead();
    try { const d = await api.post(`${SI}/${id}/read-ai`); if (gone) return; aiBusy = false; take(d); drawAll(); ui.toast(`Read by ${AI[s.ai.provider]}. Check it against the page.`, 'success', 4000); }
    catch (e) { aiBusy = false; if (!gone) { drawHead(); ui.toast(e.message, 'error', 6000); } }
  }

  const fixColumns = () => columnsSheet(ctx, inv, (d) => { take(d); drawAll(); });

  // ---- the state, on top ----
  function drawHead() {
    if (!inv) return;
    const c = check(draft), dup = inv.status === 'duplicate';
    let card;
    if (aiBusy) card = ui.statusCard({ tone: 'info', icon: 'clock', eyebrow: 'Reading', title: 'Your AI account is reading it', meta: 'This can take a minute. You can leave this page.' });
    else if (dup) card = ui.statusCard({ tone: 'warning', icon: 'copy', eyebrow: 'Already filed', title: 'This invoice came in before', meta: 'Same supplier, same invoice number.', action: inv.billId && store.get('bills', inv.billId) ? ui.button('Open the filed one', { href: billHref(inv.billId) }) : null, secondary: ui.button('Remove this copy', { variant: 'ghost', onClick: dismiss }) });
    else if (c.open[0] === 'kind') card = ui.statusCard({ tone: 'warning', icon: 'file-text', eyebrow: 'Needs a look', title: KIND_TEXT[draft.docType] || openText('kind', draft, c), meta: 'File the invoice when it comes, so the same parts aren’t counted twice.', action: ui.button('Take it off the list', { variant: 'primary', onClick: dismiss }), secondary: ui.button('It is the invoice', { onClick: () => { draft.docType = 'invoice'; changed(); } }) });
    else if (!c.open.length) card = ui.statusCard({ tone: 'success', icon: 'check', eyebrow: 'Ready to file', title: `${money(draft.totalCents)} adds up`, meta: draft.totalWorkedOut ? `The file has no total. This is what its ${draft.lines.length} line${draft.lines.length === 1 ? '' : 's'} and the tax come to.` : `${draft.lines.length} line${draft.lines.length === 1 ? '' : 's'} and the tax match the printed total.` });
    else {
      const empty = inv.status === 'unreadable' && !draft.lines.length;
      const table = empty && inv.tables.length > 0, picture = empty && !table; // a sheet or table with headings nobody knows, or no text at all
      card = ui.statusCard({
        tone: 'warning', icon: picture ? 'image' : 'alert', eyebrow: 'Needs a look', title: table ? 'Say which column is which' : picture ? 'This one has to be read by AI or typed in' : openText(c.open[0], draft, c),
        meta: table ? 'Its headings are new here. You only do this once.' : picture ? 'It’s a picture, so there is no text in the file.' : c.open.slice(1).map((k) => `${openText(k, draft, c)}.`).join(' ') || (c.open[0] === 'totals' && c.openCents ? `${money(Math.abs(c.openCents))} ${c.openCents > 0 ? 'is on the total but not on the lines' : 'more on the lines than on the total'}.` : null),
        action: table ? ui.button('Match the columns', { variant: 'primary', onClick: fixColumns }) : inv.readBy !== 'ai' && (picture || c.open.includes('lines') || c.open.includes('check') || c.open.includes('totals')) && inv.attachments.length ? ui.button('Read with AI', { variant: 'primary', icon: 'zap', onClick: readAi }) : null,
        secondary: !table && inv.tables.length && (c.open.includes('lines') || c.open.includes('check') || c.open.includes('totals')) ? ui.button('Fix the columns', { onClick: fixColumns }) : null });
    }
    ui.clear(heads).append(card);
    drawBar();
  }

  // ---- who, when, which job ----
  function drawFacts() {
    const input = (name, attrs, get = (v) => v) => {
      const el = h('input', { class: 'mx-inline pt-fact', name, value: draft[name] ?? '', ...attrs });
      el.addEventListener(attrs.type === 'date' ? 'change' : 'input', () => { draft[name] = get(el.value) || null; changed(); });
      return el;
    };
    const v = store.get('vendors', draft.vendorId);
    drawJob();
    ui.clear(facts).append(...[
      ui.listGroup({ header: 'Invoice', className: 'pt-facts' },
        ui.listRow({ title: 'Supplier', value: v ? vendorName(v) : draft.supplier ? `${draft.supplier} (new)` : 'Pick one', onClick: pickSupplier, dataset: { fact: 'supplier' } }),
        ui.listRow({ title: 'Invoice number', accessory: input('number', { type: 'text', maxlength: '40', 'aria-label': 'Invoice number' }), chevron: false }),
        ui.listRow({ title: 'Date', accessory: input('date', { type: 'date', 'aria-label': 'Invoice date' }), chevron: false }),
        draft.dateOr && draft.date ? ui.listRow({ title: 'The date could be read two ways', subtitle: 'Check it against the page', multiline: true, chevron: false, dataset: { fact: 'date-or' }, accessory: h('span', { class: 'row pt-nowrap' }, [draft.date, draft.dateOr].map((d) => ui.button(shortDate(ui, d), { size: 'sm', onClick: () => { draft.date = d; draft.dateOr = null; drawFacts(); changed(); } }))) }) : null,
        ui.listRow({ title: 'Due', subtitle: !draft.dueDate && dueFromTerms(draft.terms, draft.date) ? `${shortDate(ui, dueFromTerms(draft.terms, draft.date))}, from the terms on it` : null, accessory: input('dueDate', { type: 'date', 'aria-label': 'Due date' }), chevron: false }),
        ui.listRow({ title: 'PO on it', accessory: input('po', { type: 'text', maxlength: '80', 'aria-label': 'PO', placeholder: 'None' }), chevron: false })),
      draft.currency === 'USD' ? rateGroup() : null,
    ].filter(Boolean));
  }
  /** One job for the invoice, or a job for each item. First on the page: it is the one thing only a person knows. */
  function drawJob() {
    const job = store.get('jobs', jobId);
    const sug = inv.suggestions.map((s) => ({ ...s, job: store.get('jobs', s.jobId) })).filter((s) => s.job && s.jobId !== jobId).slice(0, 3);
    const why = job ? inv.suggestions.find((s) => s.jobId === jobId)?.reason : draft.po && !sug.length ? (stockPo(draft.po) ? `PO ${draft.po}` : `Nothing matched PO ${draft.po}`) : null;
    const pick = async () => { const j = await pickJob(ctx, { title: perItem ? 'Job for the rest' : 'Which job?', current: jobId || '', subtitle: draft.po ? `PO ${draft.po}` : null }); if (j !== null) setJob(j || null); };
    const used = byJob(draft.lines, jobId);
    const seg = ui.segmented([{ id: 'one', label: 'One job' }, { id: 'each', label: 'Choose per item' }], perItem ? 'each' : 'one', (v) => setPerItem(v === 'each', seg), { label: 'Jobs on this invoice', className: 'pt-jobs-seg' });
    ui.clear(jobHost).append(h('section', { class: 'pt-jobs', 'aria-label': 'Jobs on this invoice' }, h('div', { class: 'ios-group-header' }, h('h2', null, 'Job')), seg,
      perItem
        ? ui.listGroup({ footer: 'Pick a job on each item below, or tick several and put them on a job together. Tax is shared by amount.' },
          used.length > 1 ? used.map((x) => ui.listRow({ title: jobLabel(store.get('jobs', x.jobId)) || NO_JOB, subtitle: `${x.lines} item${x.lines === 1 ? '' : 's'}`, value: money(x.cents), chevron: false, dataset: { jobShare: x.jobId || 'none' } })) : null,
          ui.listRow({ icon: 'briefcase', tone: job ? 'orange' : 'gray', title: 'Items without a job of their own', subtitle: [jobLabel(job) || NO_JOB, job ? why : null].filter(Boolean).join(' · '), onClick: pick, dataset: { fact: 'job' } }))
        : ui.listGroup({ footer: 'For every item on this invoice.' }, ui.listRow({ icon: 'briefcase', tone: job ? 'orange' : 'gray', title: job ? jobLabel(job) : NO_JOB, subtitle: why, onClick: pick, dataset: { fact: 'job' } }),
          sug.map((s) => ui.listRow({ title: jobLabel(s.job), subtitle: s.reason, accessory: ui.button('Use', { size: 'sm', onClick: () => setJob(s.jobId) }), chevron: false })))));
  }
  /** Under the job: the items without one can go on the shelf. */
  const drawShelf = () => ui.clear(shelfHost).append(shelfSwitch(ctx, { lines: draft.lines, jobId, on: shelf, onChange: (v) => { shelf = v; drawShelf(); } }) || '');
  async function setPerItem(on, seg) {
    if (on === perItem) return;
    if (!on && draft.lines.some((l) => l.jobId)) {
      const j = await pickJob(ctx, { title: 'Which job gets every item?', subtitle: 'The jobs picked on single items are taken off', current: byJob(draft.lines, jobId)[0]?.jobId || '' });
      if (j === null) { seg.set('each'); return; }
      perItem = false; jobId = j || null; jobPicked = true;
      place(); setLines(applyJob(draft.lines, null));
      return;
    }
    perItem = on; selected.clear(); place(); drawJob(); drawLines(); drawBar();
    jobHost.querySelector('.segment[aria-checked="true"]')?.focus({ preventScroll: true });
  }
  /** Per item, the items come right after the jobs. */
  const place = () => details.replaceChildren(...(perItem ? [jobHost, shelfHost, linesHost, facts, totals] : [jobHost, shelfHost, facts, linesHost, totals]));
  // ---- US dollars ----
  /** The rate, and the Bank of Canada's for that day as something to tap. The bill is kept in Canadian dollars. */
  function rateGroup() {
    const worth = h('span', { role: 'status' });
    const tell = () => { const r = toCadRate(draft); worth.textContent = r && draft.totalCents != null ? `Filed as ${cad(Math.round(draft.totalCents * r))} in Canadian dollars.` : 'Fishtape keeps every bill and price in Canadian dollars.'; };
    const el = h('input', { class: 'mx-inline pt-fact', name: 'rate', type: 'number', step: '0.0001', min: '0.5', max: '3', inputmode: 'decimal', value: draft.rate ?? '', placeholder: '1.0000', 'aria-label': 'Canadian dollars for one US dollar' });
    el.addEventListener('input', () => { const v = Number(el.value); draft.rate = v >= 0.5 && v <= 3 ? v : null; tell(); drawLines(); changed(); });
    tell();
    if (draft.date && bank?.day !== draft.date) {
      const day = draft.date; bank = { day };
      api.get(`${SI}/rate?date=${day}`).then((r) => { bank = { day, ...r }; }, (e) => { bank = { day, error: e.message }; }).then(() => { if (!gone && draft.date === day && document.activeElement?.name !== 'rate') drawFacts(); });
    }
    return h('div', { dataset: { fact: 'rate' } }, ui.listGroup({ header: 'US dollars', footer: worth },
      ui.listRow({ title: 'Exchange rate', subtitle: 'Canadian dollars for one US dollar', accessory: el, chevron: false }),
      bank?.rate && draft.rate !== bank.rate ? ui.listRow({ title: `Bank of Canada: ${bank.rate}`, subtitle: `Published for ${shortDate(ui, bank.date)}. Your card may have charged a bit more.`, multiline: true, chevron: false, accessory: ui.button('Use', { size: 'sm', onClick: () => { draft.rate = bank.rate; drawFacts(); drawLines(); changed(); } }) }) : null,
      bank?.error ? ui.listRow({ title: bank.error, chevron: false, multiline: true }) : null));
  }
  const setCurrency = (c) => { draft.currency = c; if (c !== 'USD') draft.rate = null; drawFacts(); drawLines(); changed(); };
  const setJob = (j) => { jobId = j; jobPicked = true; drawFacts(); drawLines(); if (draft.lines.length && !aiBusy) changed(); else drawBar(); };
  async function pickSupplier() {
    const list = vendorChoices(store.list('vendors'), draft.vendorId);
    const id2 = await searchSheet(ui, { title: 'Which supplier?', placeholder: 'Supplier', emptyText: 'Type the name to add it as new.', search: (q) => {
      const n = q.toLowerCase();
      const rows = list.filter((x) => vendorName(x).toLowerCase().includes(n)).map((x) => ({ id: x.id, title: vendorName(x), subtitle: x.accountNumber ? `Account ${x.accountNumber}` : null, icon: 'truck', tone: 'blue' }));
      const fresh = q || (!draft.vendorId && draft.supplier) || '';
      if (fresh && !list.some((x) => vendorName(x).toLowerCase() === fresh.toLowerCase())) rows[q ? 'push' : 'unshift']({ id: `new:${fresh}`, title: `Add “${fresh}”`, subtitle: 'A new supplier, added when you file', icon: 'plus', tone: 'green' });
      return rows;
    } });
    if (id2 === null) return;
    if (id2.startsWith('new:')) { draft.vendorId = null; draft.supplier = id2.slice(4, 104); } else { draft.vendorId = id2; draft.supplier = vendorName(store.get('vendors', id2)); }
    drawFacts(); drawLines(); changed();
  }

  // ---- the lines ----
  const setLines = (lines) => {
    const s = settleJobs(lines, jobId);
    if (s.jobId !== (jobId || null)) { jobId = s.jobId; jobPicked = true; }
    draft.lines = s.lines;
    if (!perItem && s.lines.some((l) => l.jobId)) { perItem = true; place(); }
    drawFacts(); drawLines(); changed();
  };
  const splitTo = (l, ls) => setLine(l.key, ls.map((x, n) => ({ ...x, key: `${l.key}-${n}-${Date.now()}` })));
  const setLine = (key, next) => setLines(draft.lines.flatMap((l) => (l.key === key ? next : [l])));
  function drawLines() {
    drawShelf();
    const all = draft.lines.length && draft.lines.every((l) => selected.has(l.key));
    ui.clear(linesHost).append(h('section', { class: 'ios-group', 'aria-label': 'Lines' },
      h('div', { class: 'ios-group-header' }, h('h2', null, `Items (${draft.lines.length})`), draft.lines.length > 1 ? ui.button(all ? 'Select none' : 'Select all', { size: 'sm', variant: 'ghost', onClick: () => { if (all) selected.clear(); else draft.lines.forEach((l) => selected.add(l.key)); drawLines(); drawBar(); } }) : null),
      draft.lines.length ? linesList(ctx, { lines: draft.lines, vendorId: draft.vendorId, invoiceJobId: jobId, parts, src, date: draft.date, us: draft.currency === 'USD', rate: toCadRate(draft), perItem, selected,
        onSplit: (l) => splitSheet(ctx, l, jobId, (ls) => splitTo(l, ls)),
        onSelect: (l, on) => { if (on) selected.add(l.key); else selected.delete(l.key); drawLines(); drawBar(); },
        onJob: async (l) => { const j = await pickLineJob(ctx, { title: 'Job for this line', subtitle: lineName(l), invoiceJobId: jobId, current: l.jobId }); if (j !== null) setLine(l.key, [{ ...l, jobId: j || null }]); },
        onItem: (l, r, item) => itemFlow(ctx, l, draft.vendorId, draft.supplier, r, item, (itemId) => { refreshParts(); setLine(l.key, [{ ...l, itemId }]); }),
        onOpen: (l) => lineSheet(ctx, l, { invoiceJobId: jobId, onSave: (n) => setLine(l.key, [n]), onRemove: () => setLine(l.key, []), onSplit: (ls) => splitTo(l, ls) }) })
        : h('p', { class: 'pt-none' }, 'No lines yet.'),
      h('button', { type: 'button', class: 'pt-add', onClick: () => lineSheet(ctx, newLine(), { isNew: true, onSave: (n) => { draft.lines.push(n); drawLines(); changed(); } }) }, ui.icon('plus', 18), 'Add a line'),
      inv.backorders.length ? h('p', { class: 'ios-group-footer' }, `Back-ordered, not on this bill: ${inv.backorders.slice(0, 6).map((b) => b.partNo || b.description).join(', ')}${inv.backorders.length > 6 ? ` and ${inv.backorders.length - 6} more` : ''}.`) : null));
  }

  // ---- the totals ----
  let totalsStatus = null;
  function drawTotalsForm() {
    const cents = (label, value, on) => {
      const el = h('input', { class: 'mx-inline', type: 'number', step: '0.01', inputmode: 'decimal', value: value == null ? '' : ui.centsToInput(value), 'aria-label': label, placeholder: 'as printed' });
      el.addEventListener('input', () => { on(el.value.trim() === '' ? null : Math.round(Number(el.value) * 100)); changed(); });
      return el;
    };
    // What the charge is, in the supplier's words: freight, reel charges, duty.
    const chargeName = (x) => {
      const el = h('input', { class: 'mx-inline pt-charge', type: 'text', maxlength: '60', value: x.label, placeholder: 'What it is for', 'aria-label': 'What the charge is for', list: 'pt-charge-names', autocomplete: 'off' });
      el.addEventListener('input', () => {
        x.label = el.value.trim();
        const rowEl = el.closest('.ios-row'), name = x.label || 'Other', off = rowEl?.querySelector('button');
        rowEl?.querySelector('input[type=number]')?.setAttribute('aria-label', name);
        if (off) { off.title = `Remove ${name}`; if (off.hasAttribute('aria-label')) off.setAttribute('aria-label', off.title); }
        changed();
      });
      return el;
    };
    const addCharge = (label) => {
      draft.charges.push({ label, cents: 0 });
      drawTotalsForm(); changed();
      const name = [...totals.querySelectorAll('.pt-charge')].at(-1);
      if (label === 'Other') name?.select(); else name?.closest('.ios-row')?.querySelector('input[type=number]')?.focus();
    };
    totalsStatus = h('p', { class: 'pt-left', role: 'status' });
    ui.clear(totals).append(ui.listGroup({ header: 'As printed on the invoice' },
      ui.listRow({ title: 'Subtotal', accessory: cents('Subtotal', draft.subtotalCents, (v) => { draft.subtotalCents = v; }), chevron: false }),
      draft.charges.map((x, n) => ui.listRow({ leading: chargeName(x), title: '', accessory: h('span', { class: 'row pt-nowrap' }, cents(x.label || 'Other', x.cents, (v) => { x.cents = v || 0; }), ui.button('', { icon: 'x', size: 'sm', variant: 'ghost', title: `Remove ${x.label || 'Other'}`, onClick: () => { draft.charges.splice(n, 1); drawTotalsForm(); changed(); } })), chevron: false })),
      draft.taxes.map((x, n) => {
        const sel = h('select', { class: 'mx-inline', 'aria-label': 'Tax' }, TAX_KINDS.map((k) => h('option', { value: k, selected: k === x.id }, k)));
        sel.addEventListener('change', () => { x.id = sel.value; x.label = sel.value; changed(); });
        return ui.listRow({ leading: sel, title: '', accessory: h('span', { class: 'row pt-nowrap' }, cents(x.id, x.cents, (v) => { x.cents = v || 0; }), ui.button('', { icon: 'x', size: 'sm', variant: 'ghost', title: `Remove ${x.id}`, onClick: () => { draft.taxes.splice(n, 1); drawTotalsForm(); changed(); } })), chevron: false });
      }),
      ui.listRow({ title: 'Total', accessory: cents('Total', draft.totalCents, (v) => { draft.totalCents = v; }), chevron: false }),
      h('div', { class: 'pt-add-row' }, draft.taxes.length < 4 ? h('button', { type: 'button', class: 'pt-add', onClick: () => { const k = TAX_KINDS.find((t) => !draft.taxes.some((x) => x.id === t)); draft.taxes.push({ id: k, label: k, cents: 0 }); drawTotalsForm(); } }, ui.icon('plus', 18), 'Tax') : null,
        draft.charges.length < 10 ? ['Freight', 'Other'].map((k) => h('button', { type: 'button', class: 'pt-add', onClick: () => addCharge(k) }, ui.icon('plus', 18), k)) : null)),
      h('datalist', { id: 'pt-charge-names' }, ['Reel charges', 'Reel deposit', 'Cutting charge', 'Duty', 'Fuel surcharge', 'Environmental fee', 'Restocking fee'].map((v) => h('option', { value: v }))), totalsStatus);
    drawTotals();
  }
  function drawTotals() {
    if (!totalsStatus) return;
    const c = check(draft);
    totalsStatus.classList.toggle('is-bad', !c.addsUp);
    totalsStatus.textContent = c.addsUp ? `The lines come to ${money(c.linesCents)} and everything adds up.` : draft.totalCents == null ? `The lines come to ${money(c.linesCents)}. Type the total to check it.`
      : `The lines come to ${money(c.linesCents)}${draft.subtotalCents != null && !c.linesMatchSubtotal ? `, and the subtotal says ${money(draft.subtotalCents)}` : ''}. ${money(Math.abs(c.openCents))} ${c.openCents >= 0 ? 'missing' : 'too much'}.`;
  }

  // ---- filing ----
  function drawBar() {
    const c = check(draft);
    let bar;
    if (selected.size) bar = ui.actionBar({ label: `Put ${selected.size} item${selected.size === 1 ? '' : 's'} on a job`, icon: 'briefcase', onClick: async () => { const j = await pickLineJob(ctx, { title: `Job for ${selected.size} item${selected.size === 1 ? '' : 's'}`, invoiceJobId: jobId }); if (j === null) return; const next = applyJob(draft.lines, j || null, selected); selected.clear(); setLines(next); } }, { label: 'Clear', onClick: () => { selected.clear(); drawLines(); drawBar(); } });
    else bar = ui.actionBar({ label: c.open.length || inv.status === 'duplicate' ? 'File anyway' : 'File invoice', icon: 'check', onClick: file, variant: c.open.length ? 'secondary' : undefined });
    ui.clear(barHost).append(bar);
  }
  async function file() {
    if (filing) return;
    const c = check(draft);
    if (!draft.vendorId && !draft.supplier) { ui.toast('Pick the supplier first', 'error'); pickSupplier(); return; }
    if (!draft.lines.length && draft.totalCents == null) { ui.toast('Add a line or the total first', 'error'); return; }
    if (c.open.includes('rate')) { ui.toast('Set the exchange rate first', 'error'); facts.querySelector('[name=rate]')?.focus(); return; }
    const force = c.open.length > 0 || inv.status === 'duplicate';
    if (force && !(await ui.confirmDialog([inv.status === 'duplicate' ? 'An invoice with this number is already filed' : null, ...c.open.map((k) => openText(k, draft, c))].filter(Boolean).join('. ') + '.', { title: 'File it as it is?', okLabel: 'File it', danger: false }))) return;
    if (filing) return;
    filing = true;
    try { await fileNow(force); } finally { filing = false; }
  }
  async function fileNow(force) {
    if (saving) await saving;
    dirty = dirty || (inv.status === 'duplicate' && !inv.corrected);
    await save();
    if (dirty) return;
    try {
      const r = await api.post(`${SI}/${id}/file`, { jobId: jobId || null, vendorId: draft.vendorId || null, ...(force ? { force: true } : {}), ...(shelf && shelfOn(ctx) && draft.lines.some((l) => shelfable(l, { jobId })) ? { shelf: true } : {}) });
      await pull(ctx);
      const rest = await api.get(`${SM}?view=inbox`).then((x) => x.items.filter((i) => !i.reading && i.id !== id), () => []);
      ui.toast(rest.length ? `Filed. ${rest.length} more to check.` : 'Filed', 'success', 3500);
      if (gone) return; // they went somewhere else meanwhile: leave them there
      nav(rest.length ? `#/parts/invoices/${rest[0].id}` : store.get('bills', r.billId) ? billHref(r.billId) : '#/parts');
    } catch (e) { ui.toast(e.message, 'error', 6000); }
  }
  async function dismiss() {
    try { clearTimeout(timer); dirty = false; await api.post(`${SM}/${id}/dismiss`); ui.toast('Taken off the list'); if (!gone) nav('#/parts'); } catch (e) { ui.toast(e.message, 'error'); }
  }
  async function more() {
    const act = await searchSheet(ui, { title: 'This invoice', search: () => [
      inv.attachments.length ? { id: 'ai', title: 'Read with AI', subtitle: 'On your own Claude, ChatGPT or Gemini account', icon: 'zap', tone: 'amber' } : null,
      inv.tables.length ? { id: 'cols', title: 'Which column is which', subtitle: 'When items or prices landed in the wrong place', icon: 'grid', tone: 'blue' } : null,
      draft.currency === 'USD' ? { id: 'cad', title: 'It’s in Canadian dollars', subtitle: 'The amounts are not US dollars', icon: 'dollar', tone: 'green' } : { id: 'usd', title: 'It’s in US dollars', subtitle: 'Set the exchange rate and file it in Canadian', icon: 'dollar', tone: 'green' },
      inv.attachments.length || inv.tables.length ? { id: 'reset', title: inv.corrected ? 'Start over' : 'Read it again', subtitle: inv.corrected ? 'Drop the changes and read the file again' : 'From the file, with the newest reader', icon: 'undo', tone: 'gray' } : null,
      { id: 'dismiss', title: 'Not a supplier invoice', subtitle: 'Take it off the list', icon: 'trash', tone: 'red' }].filter(Boolean) });
    if (act === 'ai') readAi();
    if (act === 'cols') columnsSheet(ctx, inv, (d) => { take(d); drawAll(); });
    if (act === 'usd') setCurrency('USD');
    if (act === 'cad') setCurrency('CAD');
    if (act === 'dismiss') dismiss();
    if (act === 'reset') { clearTimeout(timer); dirty = false; if (saving) await saving; try { take(await api.del(`${SI}/${id}/reading`)); drawAll(); ui.toast('Read again', 'success'); } catch (e) { ui.toast(e.message, 'error'); } }
  }

  function drawAll() {
    paper?.off();
    paper = originalView(ctx, inv);
    const grid = h('div', { class: ['pt-two', `is-${view}`] }, paper.el, details);
    place();
    const seg = ui.segmented([{ id: 'details', label: 'What was read' }, { id: 'paper', label: 'The page' }], view, (v) => { view = v; grid.className = `pt-two is-${v}`; if (v === 'paper' && !loaded) { loaded = true; paper.load(); } }, { label: 'Show', className: 'pt-seg' });
    let loaded = false;
    const title = page.querySelector('.page-head h1');
    if (title) title.textContent = [inv.supplier || 'Supplier invoice', inv.number].filter(Boolean).join(' ');
    ui.clear(host).append(heads, h('div', { class: 'pt-toolbar' }, seg, h('span', { class: 'row pt-nowrap' }, saveNote, ui.button('More', { icon: 'more', size: 'sm', onClick: more }))), grid, barHost);
    drawFacts(); drawLines(); drawTotalsForm(); drawHead();
    if (matchMedia(WIDE).matches || view === 'paper') { loaded = true; paper.load(); }
  }

  async function load() {
    let d;
    try { d = await api.get(`${SM}/${encodeURIComponent(id)}`); } catch (e) { if (!gone) ui.clear(host).append(ui.empty({ icon: 'alert', title: e.status === 404 ? 'This invoice is not on the list' : 'Can’t load this invoice', text: e.status === 404 ? 'It may have been removed.' : e.message, action: ui.button('Back to the list', { href: '#/parts' }) })); return; }
    if (gone) return;
    if (d.status === 'filed' && d.billId) { if (!store.get('bills', d.billId)) await pull(ctx); if (!gone) location.replace(billHref(d.billId)); return; }
    if (d.status === 'split') { ui.toast(`${d.note || 'Several invoices in it.'} Each is on the list.`, 'success', 4000); location.replace('#/parts'); return; }
    if (d.reading) { ui.clear(host).append(ui.statusCard({ tone: 'info', icon: 'clock', eyebrow: 'Reading', title: d.subject || 'Reading this invoice', meta: 'This page fills in by itself.' })); poll = setTimeout(load, 1500); return; }
    take(d); drawAll();
  }
  load();
  offs.push(() => { gone = true; clearTimeout(poll); if (dirty) save(); clearTimeout(timer); paper?.off(); });
  return () => offs.forEach((f) => f());
}

/** Purchasing on for this company, role and plan (its bill screen has due dates and payment). */
const canOpenPurchasing = (ctx) => purchasingAllowed({ canInvoices: ctx.auth.can('invoices'), settings: ctx.store.settings(), entitlements: ctx.auth.synced ? ctx.app?.session?.me?.entitlements || null : null });

// ---- after filing -----------------------------------------------------------------------------------

export function renderBill(root, ctx, id) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const host = h('div');
  const first = store.get('bills', id);
  if (!first) { root.append(ui.page({ title: 'Invoice not found', back: { href: '#/parts', label: 'Parts & prices' } }, ui.empty({ icon: 'file-text', title: 'This invoice is not on this device', text: 'It may have been deleted, or it is still syncing.', action: ui.button('Parts & prices', { href: '#/parts' }) }))); return undefined; }
  const v0 = store.get('vendors', first.vendorId);
  root.append(ui.page({ title: [v0 ? vendorName(v0) : 'Invoice', first.number].filter(Boolean).join(' '), subtitle: shortDate(ui, first.date), back: { href: '#/parts', label: 'Parts & prices' }, className: 'pt-bill is-reading' }, host));
  const mailId = first.source?.supplierEmailId || null;
  let gone = false;
  const canPurchase = canOpenPurchasing(ctx);
  const selected = new Set();

  const draw = () => {
    const b = store.get('bills', id);
    if (!b) { nav('#/parts'); return; }
    const locked = isLocked(locksFrom(store.settings(), store.list('payrollRuns')), 'bills', b, { zone: zoneFor(store.settings().company?.province) });
    const ro = locked || b.status === 'void' || !ctx.auth.can('invoices');
    const src = sources(store), parts = partsOf(ctx);
    const lines = (b.lines || []).map((l, i) => ({ ...l, key: String(i) }));
    const tax = (b.taxes || []).reduce((s, t) => s + (t.cents || 0), 0), sum = lines.reduce((s, l) => s + (l.amountCents || 0), 0);
    const saveLines = (next, what) => {
      const s = settleJobs(next, b.jobId);
      store.update('bills', id, { ...(s.jobId !== (b.jobId || null) ? { jobId: s.jobId } : {}), lines: s.lines.map(({ key, ...l }) => { void key; return { ...l, billable: Boolean(l.jobId || s.jobId) }; }) }, { summary: `${b.number || 'Invoice'}: ${what}` });
    };
    if (ro || [...selected].some((k) => Number(k) >= lines.length)) selected.clear();
    const used = byJob(lines, b.jobId);
    const words = (l) => wordsSheet(ctx, l, (w) => {
      const now = store.get('bills', id);
      store.update('bills', id, { lines: now.lines.map((x, n) => (String(n) === l.key ? { ...x, ...w } : x)) }, { summary: `${now.number || 'Invoice'}: part number and description` });
      ui.toast('Saved', 'success');
    });
    const setJob = (l, j) => saveLines(lines.map((x) => (x.key === l.key ? { ...x, jobId: j || null } : x)), 'job of a line');
    ui.clear(host).append(...[
      b.status === 'void' ? ui.statusCard({ tone: 'neutral', icon: 'x', eyebrow: 'Void', title: 'This invoice doesn’t count', meta: 'Its prices and job costs are left out.', action: mailId ? ui.button('Put it back on the list', { onClick: putBack }) : null }) : null,
      locked ? ui.statusCard({ tone: 'neutral', icon: 'lock', eyebrow: 'Month closed', title: 'Read only', meta: 'It is in a closed period, so jobs and amounts can’t change here.' }) : null,
      ui.listGroup({ header: 'Invoice', footer: usTotal(b) ? 'It came in US dollars. The items and totals here are in Canadian dollars.' : null },
        ui.listRow({ title: 'Total', value: money(b.totalCents ?? sum + tax), subtitle: b.source?.currency === 'USD' ? `${usd(money, b.source.originalCents)} on the invoice, at ${b.source.rate}` : null }), ui.listRow({ title: 'Before tax', value: money(sum) }), (b.taxes || []).map((t) => ui.listRow({ title: t.label || t.id, value: money(t.cents) })),
        ui.listRow({ title: 'Status', subtitle: b.status === 'paid' ? [b.payment?.date ? shortDate(ui, b.payment.date) : null, paidHow(ui, b.payment)].filter(Boolean).join(' · ') || null : null, value: { open: 'To pay', paid: 'Paid', draft: 'Draft', void: 'Void' }[b.status] || b.status,
          accessory: !ctx.auth.can('invoices') || b.kind === 'receipt' ? null : b.status === 'open' ? ui.button('Mark paid', { size: 'sm', icon: 'check', onClick: () => payOne(ctx, id) }) : b.status === 'paid' && !b.payment?.paymentId ? ui.button('Mark unpaid', { size: 'sm', onClick: () => unpayOne(ctx, id) }) : null, chevron: false, dataset: { billStatus: b.status } }),
        b.status === 'open' ? ui.listRow({ title: 'Due', value: ro ? shortDate(ui, b.dueDate) : null, accessory: ro ? null : h('input', { class: 'mx-inline pt-fact', type: 'date', name: 'dueDate', value: b.dueDate || '', 'aria-label': 'Due date', onChange: (e) => store.update('bills', id, { dueDate: e.target.value || null }, { summary: `${b.number || 'Invoice'}: due date` }) }), chevron: false }) : null,
        ui.listRow({ title: used.length > 1 ? 'Job for the rest' : 'Job', value: jobLabel(store.get('jobs', b.jobId)) || NO_JOB, onClick: ro ? null : async () => { const j = await pickJob(ctx, { current: b.jobId || '' }); if (j !== null) store.update('bills', id, { jobId: j || null, lines: (b.lines || []).map((l) => ({ ...l, billable: Boolean(l.jobId || j) })) }, { summary: `${b.number || 'Invoice'}: job` }); } })),
      used.length > 1 ? ui.listGroup({ header: 'By job, before tax' }, used.map((x) => ui.listRow({ icon: 'briefcase', tone: x.jobId ? 'orange' : 'gray', title: jobLabel(store.get('jobs', x.jobId)) || NO_JOB, subtitle: `${x.lines} item${x.lines === 1 ? '' : 's'}`, value: money(x.cents), href: jobHref(x.jobId), dataset: { jobShare: x.jobId || 'none' } }))) : null,
      h('section', { class: 'ios-group', 'aria-label': 'Lines' }, h('div', { class: 'ios-group-header' }, h('h2', null, `Items (${lines.length})`), !ro && lines.length > 1 ? ui.button(selected.size === lines.length ? 'Select none' : 'Select all', { size: 'sm', variant: 'ghost', onClick: () => { if (selected.size === lines.length) selected.clear(); else lines.forEach((l) => selected.add(l.key)); draw(); } }) : null),
        linesList(ctx, { lines, vendorId: b.vendorId, invoiceJobId: b.jobId, parts, src, billId: b.id, date: b.date, readOnly: ro, perItem: true, ...(ro || lines.length < 2 ? {} : { selected, onSelect: (l, on) => { if (on) selected.add(l.key); else selected.delete(l.key); draw(); } }),
          onSplit: (l) => splitSheet(ctx, l, b.jobId, (ls) => { selected.clear(); saveLines(lines.flatMap((x) => (x.key === l.key ? ls : [x])), 'split across jobs'); }),
          onOpen: ro ? null : words, onWords: words,
          onJob: async (l) => { const j = await pickLineJob(ctx, { title: 'Job for this line', subtitle: lineName(l), invoiceJobId: b.jobId, current: l.jobId }); if (j !== null) setJob(l, j); },
          onItem: (l, r, item) => itemFlow(ctx, l, b.vendorId, null, r, item, (itemId) => { if (!ro) { const now = store.get('bills', id); store.update('bills', id, { lines: now.lines.map((x, n) => (String(n) === l.key ? { ...x, itemId } : x)) }, { summary: `${b.number || 'Invoice'}: price-book link` }); } }) }),
        ro ? null : h('p', { class: 'ios-group-footer' }, 'Pick a job on each item, or tick several and put them on a job together. Split puts part of an item on another job.')),
      billShelfGroup(ctx, b, { readOnly: ro }),
      ui.listGroup({},
        ro ? null : billToolsRow(ctx, b),
        mailId ? ui.listRow({ icon: 'file-text', tone: 'blue', title: 'See the original', onClick: openOriginal }) : null,
        canPurchase ? ui.listRow({ icon: 'dollar', tone: 'green', title: 'Open the bill in Purchasing', subtitle: 'Due date, payment and tax details', href: `#/purchasing/bills/${id}` }) : null,
        !ro ? ui.listRow({ title: 'Filed by mistake? Void it', danger: true, onClick: voidIt }) : null),
      selected.size ? h('div', { class: 'pt-bar' }, ui.actionBar({ label: `Put ${selected.size} item${selected.size === 1 ? '' : 's'} on a job`, icon: 'briefcase', onClick: async () => { const j = await pickLineJob(ctx, { title: `Job for ${selected.size} item${selected.size === 1 ? '' : 's'}`, invoiceJobId: b.jobId }); if (j === null) return; const next = applyJob(lines, j || null, new Set(selected)); selected.clear(); saveLines(next, 'jobs of some items'); draw(); } }, { label: 'Clear', onClick: () => { selected.clear(); draw(); } })) : null,
    ].filter(Boolean));
  };
  async function openOriginal() {
    let d;
    try { d = await api.get(`${SM}/${mailId}`); } catch (e) { ui.toast(e.message, 'error'); return; }
    const p = originalView(ctx, d);
    ui.openSheet({ title: 'Original', wide: true, detent: 'large', body: p.el, onClose: p.off });
    setTimeout(p.load, 60);
  }
  async function voidIt() {
    if (!(await ui.confirmDialog('Its prices, purchases and job costs stop counting. You can put the file back on the list and file it again.', { title: 'Void this invoice?', okLabel: 'Void it' }))) return;
    store.update('bills', id, { status: 'void' }, { summary: `${first.number || 'Invoice'} voided` });
    ui.toast('Voided');
  }
  async function putBack() {
    await pull(ctx);
    try { await api.post(`${SI}/${mailId}/restore`); if (!gone) nav(`#/parts/invoices/${mailId}`); } catch (e) { ui.toast(e.message, 'error', 5000); }
  }
  draw();
  const offs = ['bills', 'items', 'jobs'].map((c) => store.on(c, draw));
  return () => { gone = true; offs.forEach((f) => f()); };
}
