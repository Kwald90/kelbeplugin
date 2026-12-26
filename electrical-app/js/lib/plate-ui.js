// Reading a tool's rating plate from a photo (docs/modules/toolbox.md): the iPhone app reads the print and
// the barcodes, on the phone itself; a browser that knows barcodes reads those; anywhere else the photo is
// kept and the number is typed. Nothing is sent to anybody to be read.
import { readsLabels, readLabelImage } from './native.js';
import { downscaleImage, pickImages } from './safety-capture.js';
import { readToolLabel } from './toolbox.js';

const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
const loadImage = async (dataUrl) => { const img = new Image(); img.src = dataUrl; await img.decode(); return img; };

/** { lines, codes } found in a picture. */
async function look(dataUrl) {
  if (readsLabels()) return readLabelImage(dataUrl);
  if (!('BarcodeDetector' in globalThis)) return { lines: [], codes: [] };
  const known = await globalThis.BarcodeDetector.getSupportedFormats?.() || [];
  const formats = ['qr_code', 'data_matrix', 'code_128', 'code_39', 'code_93', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'pdf417'].filter((f) => known.includes(f));
  const found = await new globalThis.BarcodeDetector(formats.length ? { formats } : undefined).detect(await loadImage(dataUrl));
  return { lines: [], codes: found.map((c) => ({ value: c.rawValue, format: c.format })) };
}

/** Take a photo of the plate. Resolves { photo, serial, serials, model, make, upc }, or null when nothing was taken. */
export async function readPlate(ctx) {
  const [file] = await pickImages({ multiple: false });
  if (!file) return null;
  let small;
  try { small = await downscaleImage(file); } catch { ctx.ui.toast('That picture couldn’t be read. Try again.', 'error'); return null; }
  const photo = { id: newId(), dataUrl: small.dataUrl, caption: 'Rating plate', takenAt: new Date().toISOString(), width: small.width, height: small.height };
  let seen = { lines: [], codes: [] };
  try { seen = await look(small.dataUrl); } catch (e) { console.warn('Reading the plate failed', e); }
  const got = readToolLabel(seen);
  if (got.serials.length > 1) got.serial = await choose(ctx, got.serials) || '';
  return { photo, ...got };
}

/** More than one number could be the serial: ask. */
function choose({ ui }, serials) {
  return new Promise((resolve) => {
    let picked = '';
    const s = ui.openSheet({ title: 'Which one is the serial number?', body: ui.listGroup({}, serials.map((v) => ui.listRow({ icon: 'id-card', tone: 'blue', title: v, chevron: false, dataset: { serialPick: v }, onClick: () => { picked = v; s.close(); } })), ui.listRow({ icon: 'x', tone: 'gray', title: 'None of these', chevron: false, onClick: () => s.close() })), onClose: () => resolve(picked) });
    s.el?.classList?.add('pt-grouped');
  });
}
