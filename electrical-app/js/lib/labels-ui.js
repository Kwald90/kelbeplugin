// Labels for shelves, items and tools (docs/modules/shelf.md): a page of QR stickers to print, and the
// same link on an NFC tag. Any phone's camera reads the QR; the link opens the item or the tool here.
import { BRAND } from '../brand.js';
import { isNativeApp } from './native.js';
import { qrSvgNode } from './qr.js';

/** The full address of a screen, as a label carries it. */
export function linkTo(hash) {
  let base = BRAND.appOrigin || '';
  if (!base && typeof location !== 'undefined' && location.origin && location.origin !== 'null') base = location.origin;
  return `${String(base || '').replace(/\/+$/, '')}/${String(hash).replace(/^\/+/, '')}`;
}

/** One sticker: { path, big, name, sub }. `big` is what you read from across the aisle ("2-2-A"). */
const sticker = (h, x) => h('div', { class: 'inv-label shf-label', dataset: { label: x.id || '' } }, qrSvgNode(linkTo(x.path), { label: x.name }),
  h('div', { class: 'inv-label-txt' }, x.big ? h('div', { class: 'shf-label-big' }, x.big) : null, h('div', { class: 'inv-label-name' }, x.name), x.sub ? h('div', { class: 'inv-label-sub' }, x.sub) : null));

/**
 * The print page: pick which ones, see them, print. `rows` [{ id, path, big, name, sub, group }];
 * `only` starts with just that one.
 */
export function labelsPage(root, ctx, { title, back, rows, only = null, groups = [], empty }) {
  const { ui } = ctx;
  const { h } = ui;
  let group = only ? '__one' : '', big = false;
  const grid = h('div', { class: 'inv-labels' }), count = h('p', { class: 'ios-group-footer no-print' });
  const shown = () => (group === '__one' ? rows.filter((r) => r.id === only) : group ? rows.filter((r) => r.group === group) : rows);
  const draw = () => {
    const list = shown();
    grid.classList.toggle('is-big', big);
    count.textContent = `${list.length} label${list.length === 1 ? '' : 's'}. Print on plain paper or a sheet of stickers.`;
    ui.clear(grid).append(...(list.length ? list.map((r) => sticker(h, r)) : [ui.empty(empty)]));
  };
  const which = h('select', { class: 'mx-inline', 'aria-label': 'Which labels' }, [...(only ? [['__one', 'Just this one']] : []), ['', 'All of them'], ...groups.map((g) => [g, g])].map(([v, l]) => h('option', { value: v, selected: v === group }, l)));
  which.addEventListener('change', () => { group = which.value; draw(); });
  root.append(ui.page({ title, subtitle: 'Point any phone’s camera at one and it opens here.', back, className: 'inv-labels-page' },
    h('div', { class: 'no-print' }, ui.listGroup({}, ui.listRow({ title: 'Which ones', accessory: which, chevron: false })),
      ui.segmented([{ id: 's', label: 'Small stickers' }, { id: 'b', label: 'Big shelf tags' }], 's', (v) => { big = v === 'b'; draw(); }, { label: 'Size', className: 'mx-seg' })),
    count, grid, ui.actionBar({ label: 'Print', icon: 'printer', onClick: () => window.print() })));
  draw();
}

/** Put the link on an NFC tag: Android Chrome writes it here; an iPhone needs a tag app, so it gets the link to copy. */
export function tagSheet(ctx, { path, name }) {
  const { ui } = ctx;
  const { h } = ui;
  const url = linkTo(path), can = !isNativeApp() && 'NDEFReader' in globalThis;
  const status = h('p', { class: 'fd-hint', role: 'status' });
  const stop = new AbortController();
  const write = async () => {
    status.textContent = 'Hold the back of the phone on the tag…';
    try { await new globalThis.NDEFReader().write({ records: [{ recordType: 'url', data: url }] }, { signal: stop.signal }); status.textContent = `Written. A tap on the tag opens ${name}.`; ui.haptic('success'); } catch (e) { if (e.name !== 'AbortError') status.textContent = e.name === 'NotAllowedError' ? 'The browser was not allowed to use NFC. Allow it and try again.' : `The tag wasn’t written: ${e.message}`; }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(url); ui.toast('Link copied', 'success'); } catch { status.textContent = url; } };
  const s = ui.openSheet({ title: 'NFC tag', subtitle: name, body: h('div', { class: 'stack' },
    h('p', { class: 'fd-hint' }, can ? 'Any blank NFC sticker works. Once it is written, a tap with any phone opens this.' : 'Put this link on a blank NFC sticker with a free tag writing app (NFC Tools is one). After that, a tap with any phone opens this. In Chrome on Android, this page can write the tag by itself.'), status),
  onClose: () => stop.abort(), actions: [ui.button('Copy the link', { icon: 'copy', variant: can ? 'secondary' : 'primary', onClick: copy }), can ? ui.button('Write a tag', { variant: 'primary', onClick: write }) : null].filter(Boolean) });
  return s;
}
