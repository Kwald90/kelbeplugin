// Parts & prices: Setup (#/parts/setup) and bringing in past purchases (#/parts/import).
// Setup: the ways invoices get in (email, a folder), the company's own AI account for scans, the layouts
// remembered from "which column is which", spreadsheets brought in, and invoices taken off the list.
import { api, request } from '../session.js';
import { switchRow } from './admin-ui.js';
import { askAi } from './ai-consent.js';
import { parseCSV, decodeText, looksLikeXlsx, readWorkbook } from './csv.js';
import { COLUMN_ROLES, headKey } from './invoice-table.js';
import { card, details, note, plural } from './money-ui.js';
import { historyRecords, fmtUnitPrice } from './parts.js';
import { historyRows, importsOf, onlyHere, readHistorySheets, sameLists } from './parts-history.js';
import { SCRIPT_NAME, allowFolder, canWatch, folderScript, folderStatus, onFolder, pickFolder, stopFolder } from './parts-folder.js';
import { BOOK, allowCopy, canCopy, copyNow, copyStatus, onCopy, pickCopy, stopCopy } from './parts-copy.js';
import { chooseFiles } from './parts-inbox-ui.js';
import { SI, SM, canEdit, forgetSetup, online, dateRange, planHas, qtyText, searchSheet, setup, shortDate, vendorNames } from './parts-ui.js';
import { vendorChoices, vendorName } from './purchasing.js';
import { parseDate } from './supplier-mail.js';
import { openAddressSheet } from './supplier-mail-ui.js';

export const AI_NAMES = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini' };
const AI = [
  { id: 'anthropic', name: 'Claude', by: 'Anthropic', secret: 'anthropic.api_key', starts: 'sk-ant-', where: 'console.anthropic.com > API keys', terms: 'Anthropic keeps what it reads for up to 30 days, and doesn’t train on it.' },
  { id: 'openai', name: 'ChatGPT', by: 'OpenAI', secret: 'openai.api_key', starts: 'sk-', where: 'platform.openai.com > API keys', terms: 'OpenAI doesn’t train on what its API reads.' },
  { id: 'gemini', name: 'Gemini', by: 'Google', secret: 'gemini.api_key', starts: 'AIza', where: 'aistudio.google.com > Get API key', terms: 'On Google’s free tier, people at Google may read what you send. Turn billing on in Google AI Studio to stop that.' },
];
const isAdmin = (ctx) => ['owner', 'admin'].includes(ctx.auth.current?.()?.role);
const tenantId = (ctx) => ctx.app?.session?.me?.tenant?.id || null;
const syncNow = async (ctx) => { try { await (ctx.app?.sync || globalThis.kelbe?.sync)?.syncNow?.(); } catch { /* next cycle */ } };

/** Save the parts settings and get them to the server, which reads them. */
async function savePartsSettings(ctx, patch) {
  ctx.store.saveSettings({ parts: { ...(ctx.store.settings().parts || {}), ...patch } });
  await syncNow(ctx); forgetSetup();
}

// ---- AI accounts ------------------------------------------------------------------------------------------

/** Connect the company's own Claude, ChatGPT or Gemini account. onConnected() after a key that works. */
export function aiAccountsSheet(ctx, { onConnected } = {}) {
  const { ui } = ctx;
  if (!isAdmin(ctx)) {
    ui.openSheet({ title: 'Reading with AI', body: note(ui, 'Scans and photos are read by your company’s own Claude, ChatGPT or Gemini account. Ask an owner or admin to connect one in Parts & prices > Setup. Until then you can type the invoice in.') });
    return;
  }
  const s = ui.openSheet({
    title: 'Whose AI should read it?', subtitle: 'Your own account, billed to you by them',
    body: ui.listGroup({ footer: 'A page costs a few cents. Fishtape adds nothing and stops at your monthly limit.' }, AI.map((p) => ui.listRow({ icon: 'zap', tone: 'amber', title: p.name, subtitle: p.by, dataset: { ai: p.id }, onClick: () => { s.close(); keySheet(ctx, p, onConnected); } }))),
  });
}

function keySheet(ctx, p, onConnected) {
  const { ui } = ctx;
  const { h } = ui;
  const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', name: 'key', placeholder: `${p.starts}…` });
  const status = h('p', { class: 'pt-left', role: 'status' });
  const go = ui.button('Connect', { variant: 'primary', onClick: async () => {
    const key = input.value.trim();
    if (!key) { status.textContent = 'Paste the key first.'; status.classList.add('is-bad'); return; }
    go.disabled = true; status.classList.remove('is-bad'); status.textContent = `Checking it with ${p.by}`;
    try {
      await api.put(`/api/v1/integrations/${p.id}`, { secrets: { [p.secret]: key } });
      const t = await api.post(`/api/v1/integrations/${p.id}/test`);
      if (!t.ok) throw new Error(t.message);
      input.value = '';
      await savePartsSettings(ctx, { aiProvider: p.id });
      sheet.close(); ui.toast(`${p.name} is connected`, 'success'); onConnected?.();
    } catch (e) { status.classList.add('is-bad'); status.textContent = e.message || 'Couldn’t connect.'; go.disabled = false; }
  } });
  const sheet = ui.openSheet({
    title: `Connect ${p.name}`, subtitle: `Your own ${p.by} account`,
    body: h('div', { class: 'stack' },
      h('ol', { class: 'pt-steps' }, h('li', null, `Go to ${p.where} and sign in.`), h('li', null, 'Make a new key and copy it.'), h('li', null, 'Paste it here.')),
      h('label', { class: 'field' }, h('span', null, 'Key'), input), status,
      h('p', { class: 'ios-group-footer' }, `Only invoices you ask it to read are sent. ${p.terms} The key is stored encrypted and never shown again.`)),
    actions: [go], initialFocus: 'input',
  });
}

// ---- setup --------------------------------------------------------------------------------------------------

export function renderSetup(root, ctx) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const host = h('div');
  root.append(ui.page({ title: 'Setup', subtitle: 'How invoices get in and who reads them', back: { href: '#/parts', label: 'Parts & prices' }, className: 'is-reading' }, host));
  let s = null, error = null, removed = null, gone = false;

  const folderGroup = () => {
    const f = folderStatus(), admin = s?.canManageKeys, keys = s?.folderKeys || [];
    const rows = [];
    if (canWatch()) {
      if (f.state === 'off') rows.push(ui.listRow({ icon: 'folder', tone: 'blue', title: 'Watch a folder from this browser', subtitle: 'Works while Fishtape is open on this computer', multiline: true, onClick: watch, dataset: { folder: 'pick' } }));
      else rows.push(ui.listRow({ icon: 'folder', tone: f.state === 'watching' ? 'green' : 'amber', title: f.name, multiline: true, badge: ui.badge({ watching: 'Watching', paused: 'Paused', error: 'Stopped' }[f.state], f.state === 'watching' ? 'success' : 'warning'),
        subtitle: f.message || (f.state === 'paused' ? 'The browser wants your OK again after a restart.' : [f.last ? `Looked ${ui.fmtTime(new Date(f.last))}` : 'Looking', f.sent ? `${plural(f.sent, 'file')} added` : null].filter(Boolean).join(' · ')) }),
      f.state === 'paused' ? ui.listRow({ title: 'Allow the folder again', onClick: async () => { if (!(await allowFolder())) ui.toast('The browser said no. Pick the folder again.', 'warning', 4000); }, chevron: false }) : null,
      ui.listRow({ title: 'Stop watching', danger: true, onClick: async () => { await stopFolder(); ui.toast('Stopped. The files stay where they are.'); } }));
    }
    rows.push(...keys.map((k) => ui.listRow({ icon: 'key', tone: 'gray', title: k.name, subtitle: [k.hint, k.lastUsedAt ? `last used ${ui.fmtDateTime(k.lastUsedAt)}` : 'not used yet', k.files ? `${plural(k.files, 'file')} added` : null].filter(Boolean).join(' · '), accessory: admin ? ui.button('Stop', { size: 'sm', onClick: () => stopKey(k) }) : null, chevron: false })));
    if (admin) rows.push(ui.listRow({ icon: 'download', tone: 'teal', title: 'Windows helper', subtitle: 'Watches a folder even when Fishtape is closed', multiline: true, onClick: helper, dataset: { folder: 'helper' } }));
    return ui.listGroup({ header: 'From a folder', footer: 'Save or scan invoices into the folder and they show up in Parts & prices. Files are only read, never moved or deleted.' }, rows.length ? rows : ui.listRow({ title: 'Use Chrome or Edge on a computer to watch a folder.' }));
  };
  /** A copy of everything on the company's own drive. */
  const copyGroup = () => {
    const c = copyStatus(), rows = [];
    if (!canCopy()) return null;
    if (c.state === 'off') rows.push(ui.listRow({ icon: 'download', tone: 'green', title: 'Pick a folder or a portable drive', subtitle: 'Every invoice’s original, sorted by year and supplier, and one Excel workbook', multiline: true, onClick: async () => { try { if (await pickCopy(ctx, tenantId(ctx))) ui.toast('Copying to your drive', 'success'); } catch { ui.toast('The browser wouldn’t open that folder. Make a new folder on the drive and pick that.', 'error', 5000); } }, dataset: { copy: 'pick' } }));
    else {
      rows.push(ui.listRow({ icon: 'folder', tone: c.state === 'on' || c.state === 'copying' ? 'green' : 'amber', title: c.name, multiline: true, badge: ui.badge({ on: 'Up to date', copying: 'Copying', paused: 'Paused', error: 'Stopped' }[c.state], c.state === 'on' || c.state === 'copying' ? 'success' : 'warning'),
        subtitle: c.message || (c.state === 'copying' ? (c.total ? `${c.files} of ${plural(c.total, 'new invoice')}` : 'Looking for what is new') : c.state === 'paused' ? 'The browser wants your OK again after a restart.' : c.last ? `Copied ${ui.fmtDateTime(new Date(c.last).toISOString())}` : 'Not copied yet'), dataset: { copy: c.state } }),
      c.state === 'paused' ? ui.listRow({ title: 'Allow the folder again', chevron: false, onClick: async () => { if (!(await allowCopy(ctx))) ui.toast('The browser said no. Pick the folder again.', 'warning', 4000); } }) : c.state !== 'copying' ? ui.listRow({ title: 'Copy now', chevron: false, onClick: () => copyNow(ctx), dataset: { copy: 'now' } }) : null,
      ui.listRow({ title: 'Stop copying', danger: true, onClick: async () => { await stopCopy(); ui.toast('Stopped. The copies stay on the drive.'); } }));
    }
    return ui.listGroup({ header: 'A copy on your own drive', footer: `While Fishtape is open on this computer, new invoices and “${BOOK}” are kept there. Read them without internet, with or without Fishtape.` }, rows);
  };
  async function watch() {
    try {
      const ok = await pickFolder(tenantId(ctx), { ask: async (n) => { const a = await searchSheet(ui, { title: `${plural(n, 'file')} already in there`, search: () => [{ id: 'all', title: 'Add them too', subtitle: 'Ones Fishtape already has are skipped', icon: 'plus', tone: 'green' }, { id: 'new', title: 'Only new files from now on', icon: 'clock', tone: 'blue' }] }); return a === null ? null : a === 'all'; } });
      if (ok) ui.toast('Watching the folder', 'success');
    } catch { ui.toast('The browser wouldn’t open that folder. Try one inside Documents.', 'error', 4500); }
  }
  async function stopKey(k) {
    if (!(await ui.confirmDialog(`The computer using “${k.name}” stops sending invoices.`, { title: 'Stop this key?', okLabel: 'Stop it' }))) return;
    try { await api.del(`${SI}/folder-keys/${k.id}`); await load(); ui.toast('Stopped'); } catch (e) { ui.toast(e.message, 'error'); }
  }
  function helper() {
    ui.formSheet({
      title: 'Windows helper', submitLabel: 'Make a key',
      fields: [{ label: 'Name this computer', name: 'name', value: 'Office computer', required: true, span: true, hint: 'So you know which one to stop later' }],
      onSubmit: async (v) => {
        const name = String(v.name || '').trim();
        if (!name) { ui.toast('Give it a name', 'error'); return false; }
        api.post(`${SI}/folder-keys`, { name }).then((k) => { load(); showKey(k); }, (e) => ui.toast(e.message, 'error', 5000));
        return undefined;
      },
    });
  }
  function showKey(k) {
    const code = h('code', { class: 'sm-address', dataset: { folderKey: '1' } }, k.key);
    ui.openSheet({
      title: 'Set it up on that computer', subtitle: 'This key is shown once', detent: 'large',
      body: h('div', { class: 'stack' },
        h('div', { class: 'sm-address-box' }, code, ui.button('Copy', { icon: 'copy', size: 'sm', onClick: async () => { try { await navigator.clipboard.writeText(k.key); ui.toast('Key copied', 'success'); } catch { ui.toast('Select the key and copy it.', 'warning'); } } })),
        h('ol', { class: 'pt-steps' }, h('li', null, 'Download the helper on that Windows computer.'), h('li', null, 'Right-click it and choose Run with PowerShell.'), h('li', null, 'Pick the folder, paste the key, press Enter. That’s all.')),
        ui.button('Download the helper', { icon: 'download', onClick: () => ui.download(SCRIPT_NAME, folderScript(location.origin), 'text/plain;charset=utf-8') }),
        h('p', { class: 'ios-group-footer' }, 'The key can only add invoices. It can’t open or change anything in Fishtape, and you can stop it here any time.')),
    });
  }

  const aiGroup = () => {
    const connected = AI.filter((p) => s.ai.connected.includes(p.id)), admin = isAdmin(ctx);
    return ui.listGroup({ header: 'Reading scans and photos', footer: 'PDFs from a supplier’s computer and spreadsheets are read without AI. Scans and photos need your own AI account, billed to you by them.' },
      connected.map((p) => ui.listRow({ icon: 'zap', tone: 'amber', title: p.name, badge: s.ai.provider === p.id ? ui.badge('In use', 'success') : null, accessory: s.ai.provider !== p.id && ctx.auth.can('settings') ? ui.button('Use this', { size: 'sm', onClick: async () => { await savePartsSettings(ctx, { aiProvider: p.id }); load(); } }) : null, chevron: false })),
      connected.length ? switchRow(ui, { title: 'Read scans by itself', subtitle: 'Off: you tap Read with AI on each one', checked: s.ai.auto, disabled: !ctx.auth.can('settings'), onChange: async (on) => { if (!on || await askAi(ui, s.ai.provider)) await savePartsSettings(ctx, { aiAuto: on }); load(); } }) : null,
      admin ? ui.listRow({ icon: connected.length ? 'plus' : 'zap', tone: connected.length ? 'gray' : 'amber', title: connected.length ? 'Connect another' : 'Connect Claude, ChatGPT or Gemini', onClick: () => aiAccountsSheet(ctx, { onConnected: load }), dataset: { ai: 'connect' } }) : connected.length ? null : ui.listRow({ title: 'Not connected', subtitle: 'An owner or admin can connect one' }),
      admin && connected.length ? ui.listRow({ title: 'Keys, limit and disconnect', subtitle: 'In Integrations', href: '#/integrations' }) : null);
  };

  /** One job an invoice, or one an item: how a new invoice opens. The office may change this one (server/src/auth/access.js). */
  const jobsGroup = () => ui.listGroup({ header: 'Jobs on invoices', footer: 'Either way you can switch on the invoice itself, and change jobs after filing.' },
    switchRow(ui, { title: 'Choose a job for each item', subtitle: 'New invoices open with a job button on every item. Off: one job for the whole invoice', checked: Boolean(store.settings().parts?.jobPerItem), disabled: !canEdit(ctx), onChange: (on) => savePartsSettings(ctx, { jobPerItem: on }), dataset: { setting: 'jobPerItem' } }),
    ctx.on('shelf') ? switchRow(ui, { title: 'Put the rest on the shelf', subtitle: 'Items you don’t put on a job go into shelf stock when you file the invoice', checked: Boolean(store.settings().parts?.shelf), disabled: !canEdit(ctx), onChange: (on) => savePartsSettings(ctx, { shelf: on }), dataset: { setting: 'shelf' } }) : null);

  const layoutsGroup = () => {
    if (!s.layouts.length) return null;
    const names = vendorNames(store);
    return ui.listGroup({ header: `Remembered layouts (${s.layouts.length})`, footer: 'What you said each column is. Forget one if it reads invoices wrong.' }, s.layouts.map((l) => ui.listRow({ icon: 'grid', tone: 'gray', title: names.get(l.vendorId) || 'Any supplier', subtitle: Object.keys(l.columns).join(', '), accessory: ui.button('Forget', { size: 'sm', onClick: async () => { try { await request('DELETE', `${SI}/layouts`, { signature: l.signature }); await load(); } catch (e) { ui.toast(e.message, 'error'); } } }), chevron: false })));
  };
  const importsGroup = () => {
    const list = importsOf(store.list('priceHistory'));
    return ui.listGroup({ header: 'Past purchases', footer: 'Prices from before you used Fishtape. They never change your bills or books.' },
      list.map((b) => ui.listRow({ icon: 'grid', tone: 'green', title: b.file, subtitle: `${plural(b.count, 'purchase')}, ${dateRange(ui, b.from, b.to)}`, accessory: canEdit(ctx) ? ui.button('Undo', { size: 'sm', onClick: () => undoImport(ctx, b) }) : null, chevron: false })),
      canEdit(ctx) ? ui.listRow({ icon: 'upload', tone: 'blue', title: 'Bring in a spreadsheet', subtitle: 'A supplier’s purchase history, or your own list', href: '#/parts/import', dataset: { importHistory: '1' } }) : null);
  };
  const filesGroup = () => ui.listGroup({ header: 'Files you added', footer: 'Take a whole file out again, or only some of its invoices.' }, ui.listRow({ icon: 'folder', tone: 'blue', title: 'All files', subtitle: 'PDFs, Excel files and scans, with what came out of each', href: '#/parts/files' }));
  const removedGroup = () => {
    if (!removed?.length) return null;
    return ui.listGroup({ header: `Taken off the list (${removed.length})` }, removed.slice(0, 30).map((i) => ui.listRow({ icon: 'trash', tone: 'gray', title: [i.supplier || i.subject || 'Invoice', i.number].filter(Boolean).join(' '), subtitle: `Came in ${ui.fmtDate(i.receivedAt.slice(0, 10))}`, accessory: ui.button('Put back', { size: 'sm', onClick: async () => { try { await api.post(`${SI}/${i.id}/restore`); nav(`#/parts/invoices/${i.id}`); } catch (e) { ui.toast(e.message, 'error', 4000); } } }), chevron: false })));
  };

  const draw = () => {
    if (gone) return;
    const kids = [];
    if (!online(ctx)) kids.push(note(ui, 'Sign in to your company to add invoices by email, folder or scan. The demo only keeps what is on this device.'));
    else if (error) kids.push(ui.empty({ icon: 'alert', compact: true, title: 'Can’t load the setup', text: error, action: ui.button('Try again', { onClick: load }) }));
    else if (!s) kids.push(h('div', { class: 'pt-skeleton' }, h('span'), h('span'), h('span')));
    else kids.push(
      ui.listGroup({ header: 'By email', footer: 'Ask each supplier to email your invoices here, or forward them yourself.' }, ui.listRow({ icon: 'mail', tone: 'teal', title: 'Your invoice address', onClick: () => openAddressSheet(ctx), dataset: { supplierMail: 'address' } })),
      folderGroup(), copyGroup(), aiGroup());
    kids.push(jobsGroup(), importsGroup());
    if (s) kids.push(filesGroup(), layoutsGroup(), removedGroup());
    ui.clear(host).append(...kids.filter(Boolean));
  };
  async function load() {
    if (!online(ctx)) { draw(); return; }
    try { s = await setup(true); error = null; } catch (e) { error = e.message || 'Can’t reach the server.'; }
    draw();
    try { removed = (await api.get(`${SM}?view=removed`)).items; draw(); } catch { /* the rest of the page is enough */ }
  }
  draw(); load();
  const offs = [onFolder(draw), onCopy(draw), store.on('priceHistory', draw)];
  return () => { gone = true; offs.forEach((f) => f()); };
}

export async function undoImport(ctx, b) {
  const { ui, store } = ctx;
  if (!(await ui.confirmDialog(`${plural(b.count, 'purchase')} from ${b.file} will be taken out of the price history.`, { title: 'Undo this import?', okLabel: 'Undo it' }))) return;
  for (const id of b.ids) store.remove('priceHistory', id);
  ui.toast('Import undone');
}

// ---- past purchases from a spreadsheet ------------------------------------------------------------------------

export function renderImport(root, ctx) {
  const { ui, store, nav } = ctx;
  const { h } = ui;
  const host = h('div');
  root.append(ui.page({ title: 'Bring in past purchases', subtitle: 'A supplier’s purchase history, or your own workbook', back: { href: '#/parts/setup', label: 'Setup' }, className: 'is-reading' }, host));
  let file = null, raw = null, sheets = null, vendorId = null, busy = false, off = new Set(), same = new Map(), extra = new Map(), noExtra = new Set(), addJobs = true, addVendors = true;
  const canJobs = () => ctx.on('jobs') && planHas(ctx, 'jobs') && ctx.auth.can('jobs');
  const layouts = {};
  const open = async (f) => {
    if (/\.xls$/i.test(f.name)) { ui.toast('That is the old Excel format. Open it in Excel, save it as .xlsx, and try again.', 'warning', 6000); return; }
    if (f.size > 25 * 1024 * 1024) { ui.toast('That file is over 25 MB. Split it by year.', 'error', 5000); return; }
    try {
      const buf = await f.arrayBuffer();
      raw = looksLikeXlsx(buf) ? await readWorkbook(buf) : [{ name: f.name, rows: parseCSV(decodeText(buf)) }];
      file = f; read();
    } catch (e) { ui.toast(e.message || 'Couldn’t read that file', 'error', 5000); }
  };
  const read = () => { sheets = readHistorySheets(raw, layouts); same = sameLists(sheets); extra = onlyHere(sheets, same); off = new Set(same.keys()); noExtra = new Set(); draw(); };
  /** What a repeated sheet adds while it is off and the sheet it repeats is on. */
  const extraOf = (i) => (off.has(i) && !off.has(same.get(i)) && extra.get(i)) || null;
  const lines = () => (sheets || []).flatMap((s, i) => (!off.has(i) ? s.lines : noExtra.has(i) ? [] : extraOf(i)?.lines || []));
  const matched = () => historyRows(lines(), { vendors: store.list('vendors'), jobs: store.list('jobs'), bills: store.list('bills', null, { omit: ['receipt'] }), history: store.list('priceHistory'), vendorId, near: ui.today() });
  /** The tabs with purchases in them, when there is more than one: which to bring in. */
  const sheetsGroup = () => {
    const lists = sheets.map((s, i) => ({ s, i })).filter(({ s }) => s.lines.length);
    if (lists.length < 2) return null;
    return ui.listGroup({ header: 'Sheets with purchases', footer: same.size ? 'A sheet that repeats another one is off, so nothing counts twice.' : null }, lists.map(({ s, i }) => switchRow(ui, { title: s.name, subtitle: same.has(i) ? `${extra.has(i) ? 'Mostly the' : 'The'} same purchases as “${sheets[same.get(i)].name}”` : plural(s.lines.length, 'line'), checked: !off.has(i), onChange: (on) => { if (on) off.delete(i); else off.add(i); draw(); }, dataset: { sheet: s.name } })));
  };

  /** Purchases that are only on a sheet that is otherwise a repeat: brought in unless someone says no. */
  const extraGroups = () => sheets.map((s, i) => {
    const x = extraOf(i), main = sheets[same.get(i)]?.name;
    if (!x) return null;
    const dates = x.lines.map((l) => parseDate(l.date, { near: ui.today() })).filter(Boolean).sort(), one = x.lines.length === 1;
    return h('div', null,
      x.lines.length ? ui.listGroup({ header: `Only on “${s.name}”`, footer: `${one ? 'This purchase is' : 'These purchases are'} not on “${main}”.` }, switchRow(ui, {
        title: `Bring in ${plural(x.lines.length, 'more purchase')}`, subtitle: [plural(x.invoices, 'invoice'), dates.length ? dateRange(ui, dates[0], dates.at(-1)) : null, ui.fmtMoney(x.lines.reduce((n, l) => n + (l.amountCents || 0), 0))].filter(Boolean).join(', '),
        checked: !noExtra.has(i), onChange: (on) => { if (on) noExtra.delete(i); else noExtra.add(i); draw(); }, dataset: { onlyHere: s.name } })) : null,
      x.differ ? note(ui, `${plural(x.differ, 'line')} on “${s.name}” ${x.differ === 1 ? 'has' : 'have'} the same invoice number as “${main}” but another part or amount. ${x.differ === 1 ? 'It was' : 'They were'} left out. Check which sheet is right.`, { tone: 'warning' }) : null,
      x.loose ? note(ui, `${plural(x.loose, 'line')} on “${s.name}” ${x.loose === 1 ? 'has' : 'have'} no invoice number and ${x.loose === 1 ? 'isn’t' : 'aren’t'} on “${main}”. ${x.loose === 1 ? 'It was' : 'They were'} left out. To bring ${x.loose === 1 ? 'it' : 'them'} in, add ${x.loose === 1 ? 'it' : 'them'} to “${main}”.`, { tone: 'warning' }) : null);
  }).filter(Boolean);

  function columnsCard(s) {
    const c = s.candidates[0];
    const cols = c.columns.map((x) => ({ ...x }));
    return ui.listGroup({ header: `Which column is which? ${raw.length > 1 ? s.name : ''}`, footer: 'It needs a date, a part or description, and a price or amount.', action: ui.button('Read it', { size: 'sm', variant: 'primary', onClick: () => {
      const has = (r) => cols.some((x) => x.role === r);
      if (!has('date')) { ui.toast('Say which column is the date', 'error'); return; }
      if (!has('partNo') && !has('description')) { ui.toast('Say which column is the part or description', 'error'); return; }
      if (!has('price') && !has('amount')) { ui.toast('Say which column is the price or amount', 'error'); return; }
      layouts[c.signature] = { columns: Object.fromEntries(cols.map((x) => [headKey(x.text), x.role || 'ignore'])) };
      read();
    } }) }, cols.map((x) => {
      const sel = h('select', { class: 'mx-inline', 'aria-label': `${x.text} is` }, h('option', { value: '' }, 'Leave out'), COLUMN_ROLES.filter((r) => r.id !== 'ignore').map((r) => h('option', { value: r.id, selected: r.id === x.role }, r.label)));
      sel.addEventListener('change', () => { x.role = sel.value || null; });
      return ui.listRow({ title: x.text, accessory: sel, chevron: false });
    }));
  }

  function draw() {
    ui.clear(host);
    if (!sheets) {
      host.append(h('section', { class: 'pt-drop is-solo' }, h('span', { class: 'pt-drop-ico', 'aria-hidden': 'true' }, ui.icon('grid', 26)), h('div', { class: 'pt-drop-text' }, h('h2', null, 'Choose the spreadsheet'), h('p', null, 'One row per item bought, with a date and a price. Your own Excel workbook works too, projects included.')),
        h('div', { class: 'pt-drop-actions' }, ui.button('Choose file', { variant: 'primary', icon: 'file-text', onClick: () => chooseFiles(ui, { accept: '.xlsx,.xlsm,.xls,.csv,.tsv,.txt', multiple: false, onFiles: ([f]) => open(f) }) }))));
      return;
    }
    const known = lines(), ask = sheets.filter((s) => s.needsColumns);
    if (!known.length && !off.size) {
      if (ask.length) { host.append(note(ui, `Found headings in ${file.name}, but not which one is the date.`, { tone: 'warning' }), ...ask.map(columnsCard)); } else host.append(ui.empty({ icon: 'grid', title: 'No list of purchases in this file', text: 'It needs a row of headings such as Date, Part number, Description, Quantity, Price.', action: ui.button('Choose another file', { onClick: () => { sheets = null; draw(); } }) }));
      return;
    }
    const r = matched(), projects = r.unknownJobs;
    const names = vendorNames(store), left = r.dropped, used = sheets.filter((_, i) => !off.has(i)), nothing = used.reduce((n, s) => n + (s.nothing || 0), 0);
    host.append(...[
      ui.listGroup({ header: file.name },
        ui.listRow({ title: 'Purchases', value: r.rows.length.toLocaleString() }),
        ui.listRow({ title: 'Total before tax', value: ui.fmtMoney(r.rows.reduce((n, x) => n + (x.amountCents || 0), 0)) }),
        r.from ? ui.listRow({ title: 'Dates', value: dateRange(ui, r.from, r.to) }) : null,
        r.vendorIds.length || r.unknownSuppliers.length ? ui.listRow({ title: 'Suppliers', value: [...r.vendorIds.map((id) => names.get(id)), ...r.unknownSuppliers].slice(0, 3).join(', ') + (r.vendorIds.length + r.unknownSuppliers.length > 3 ? ` and ${r.vendorIds.length + r.unknownSuppliers.length - 3} more` : '') }) : null,
        r.noSupplier || vendorId ? ui.listRow({ title: 'Bought from', value: vendorId ? names.get(vendorId) : 'Pick the supplier', onClick: pickVendor, dataset: { importVendor: '1' } }) : null,
        r.jobIds.length ? ui.listRow({ title: 'Matched to jobs', value: plural(r.jobIds.length, 'job') }) : null),
      sheetsGroup(),
      ...extraGroups(),
      ...used.filter((s) => s.projects?.differ).map((s) => note(ui, `In “${s.name}”, ${plural(s.projects.differ, 'line')} ${s.projects.differ === 1 ? 'shows' : 'show'} a different project in “${s.projects.column}” than “${s.projects.from}” gives ${s.projects.differ === 1 ? 'it' : 'them'}. Fishtape matched each line by its ID and used “${s.projects.from}”.`, { tone: 'warning' })),
      projects.length ? ui.listGroup({ header: `Projects in the file (${projects.length})`, footer: canJobs() ? (addJobs ? 'Each becomes a job with this name, with its purchases on it.' : 'Their purchases come in without a job.') : 'Jobs aren’t part of your plan, so these purchases come in without one.' },
        canJobs() ? switchRow(ui, { title: 'Add them as jobs', checked: addJobs, onChange: (on) => { addJobs = on; draw(); }, dataset: { addJobs: '1' } }) : null,
        projects.slice(0, 12).map((p) => ui.listRow({ icon: 'briefcase', tone: canJobs() && addJobs ? 'orange' : 'gray', title: p.name, subtitle: `${plural(p.count, 'purchase')}, last ${shortDate(ui, p.last)}`, value: ui.fmtMoney(p.cents), dataset: { project: p.name } })),
        projects.length > 12 ? ui.listRow({ title: `And ${projects.length - 12} more` }) : null) : null,
      r.unknownSuppliers.length ? ui.listGroup({ header: `New suppliers (${r.unknownSuppliers.length})` }, switchRow(ui, { title: 'Add them to your suppliers', subtitle: r.unknownSuppliers.slice(0, 6).join(', ') + (r.unknownSuppliers.length > 6 ? ` and ${r.unknownSuppliers.length - 6} more` : ''), checked: addVendors, onChange: (on) => { addVendors = on; draw(); }, dataset: { addVendors: '1' } })) : null,
      left.noDate + left.billed + left.repeated + nothing ? ui.listGroup({ header: 'Left out' },
        left.repeated ? ui.listRow({ title: 'Already brought in', value: left.repeated.toLocaleString() }) : null,
        left.billed ? ui.listRow({ title: 'Already filed as an invoice', value: left.billed.toLocaleString() }) : null,
        nothing ? ui.listRow({ title: 'Nothing shipped', subtitle: 'Ordered, with a quantity of 0', value: nothing.toLocaleString() }) : null,
        left.noDate ? ui.listRow({ title: 'No date', value: left.noDate.toLocaleString() }) : null) : null,
      ask.length ? details(ui, ask.length === 1 ? `Not read: the sheet “${ask[0].name}”, which has no date` : `Not read: ${ask.length} sheets with no date`, {}, ...ask.map(columnsCard)) : null,
      r.rows.length ? card(ui, { header: 'The first ones', footer: 'Check that part, quantity and price are in the right place.' }, h('div', { class: 'pt-sheet-wrap' }, h('table', { class: 'pt-sheet is-table' }, h('thead', null, h('tr', null, ['Date', 'Part', 'Description', 'Qty', 'Price', 'Amount'].map((t, n) => h('th', { scope: 'col', class: n > 2 ? 'num' : null }, t)))),
        h('tbody', null, r.rows.slice(0, 8).map((x) => h('tr', null, h('td', null, x.date), h('td', null, x.partNo || ''), h('td', { class: 'pt-wide' }, x.description), h('td', { class: 'num' }, qtyText(x.qty)), h('td', { class: 'num' }, x.price == null ? '' : `${fmtUnitPrice(x.price)}${x.per > 1 ? ` /${x.per}` : ''}`), h('td', { class: 'num' }, ui.fmtMoney(x.amountCents)))))))) : null,
      ui.actionBar({ label: r.rows.length ? `Bring in ${plural(r.rows.length, 'purchase')}` : 'Nothing new in here', icon: 'check', disabled: !r.rows.length || busy, onClick: () => run(r) }, { label: 'Other file', onClick: () => { sheets = null; draw(); } }),
    ].filter(Boolean));
  }
  async function pickVendor() {
    const id = await searchSheet(ui, { title: 'Which supplier?', placeholder: 'Supplier', emptyText: 'Add the supplier first, by filing an invoice from them.', search: (q) => vendorChoices(store.list('vendors'), vendorId).filter((v) => vendorName(v).toLowerCase().includes(q.toLowerCase())).map((v) => ({ id: v.id, title: vendorName(v), icon: 'truck', tone: 'blue' })) });
    if (id !== null) { vendorId = id; draw(); }
  }
  async function run(found) {
    let r = found;
    if (r.noSupplier && !vendorId && store.list('vendors').length && !(await ui.confirmDialog(`${plural(r.noSupplier, 'purchase')} don’t say which supplier. You can still see their prices, but not compare suppliers.`, { title: 'Bring them in without a supplier?', okLabel: 'Bring them in', danger: false }))) return;
    busy = true;
    const from = `From ${file.name}`.slice(0, 200), made = { jobs: 0, vendors: 0 };
    if (addVendors) for (const name of r.unknownSuppliers.slice(0, 200)) { store.add('vendors', { name: name.slice(0, 100), active: true, notes: from }); made.vendors++; }
    if (addJobs && canJobs()) {
      for (const p of r.unknownJobs.slice(0, 500)) { store.add('jobs', { number: store.nextNumber('job'), title: p.name, status: 'in-progress', clientId: null, address: '', crewIds: [], notes: from, estimateId: null, changeOrders: [] }); made.jobs++; }
    }
    // Read again, so every line finds the job and supplier just made.
    if (made.jobs || made.vendors) r = matched();
    const at = new Date().toISOString();
    for (const rec of historyRecords(r.rows, { batchId: `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, file: file.name, at })) store.add('priceHistory', rec);
    ui.toast([`${plural(r.rows.length, 'purchase')} brought in`, made.jobs ? `${plural(made.jobs, 'job')} added` : null].filter(Boolean).join(', '), 'success', 4000);
    nav('#/parts/overview');
  }
  draw();
  return undefined;
}
