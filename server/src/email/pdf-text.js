// Text of a supplier's PDF invoice, for services/supplier-mail.js. Uses the pdf.js the app already
// ships (electrical-app/vendor/pdfjs-4.10.38, the same copy the browser uses for Files), so no new
// dependency enters the server. Runs in the worker, never in the API process.
//
// A PDF from an email is untrusted: pdf.js runs with isEvalSupported off (no font code is compiled
// to JavaScript: the CVE-2024-4367 class), no fonts or files are fetched (disableFontFace,
// useSystemFonts off, no standard font URL), at most MAX_PAGES pages are read, the file must be
// under MAX_BYTES, and the whole read gives up after TIMEOUT_MS.
//
// The text is rebuilt line by line from each piece's position (rows of a table share a baseline),
// with a tab where a wide gap separates two pieces, so the invoice's table reads as rows.
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_PAGES = 8;
const TIMEOUT_MS = 20_000;
const PDFJS_DIR = new URL('../../../electrical-app/vendor/pdfjs-4.10.38/', import.meta.url);

let lib = null;
async function loadPdfJs() {
  if (lib) return lib;
  // pdf.js warns on load that it can't find a canvas package (only rendering needs one): keep the
  // worker's log clean.
  const warn = console.warn, log = console.log;
  console.warn = () => {}; console.log = () => {};
  try {
    lib = await import(new URL('pdf.min.js', PDFJS_DIR).href);
    lib.GlobalWorkerOptions.workerSrc = pathToFileURL(fileURLToPath(new URL('pdf.worker.min.js', PDFJS_DIR))).href;
  } finally { console.warn = warn; console.log = log; }
  return lib;
}

/** Pieces of text with their positions -> lines (top to bottom), cells separated by a tab. */
export function linesFromItems(items) {
  const rows = [];
  for (const it of items) {
    const str = String(it.str ?? '');
    if (!str.trim()) continue;
    const x = Number(it.transform?.[4]) || 0, y = Number(it.transform?.[5]) || 0;
    const w = Number(it.width) || str.length * 5;
    let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ str, x, w, cw: w / Math.max(1, str.length) });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    let out = '';
    let end = null;
    for (const it of r.items) {
      if (end != null) {
        const gap = it.x - end;
        out += gap > Math.max(6, it.cw * 2.2) ? '\t' : gap > it.cw * 0.25 ? ' ' : '';
      }
      out += it.str;
      end = it.x + it.w;
    }
    return out.replace(/ +/g, ' ').trim();
  }).filter(Boolean).join('\n');
}

/**
 * The text of a PDF, or '' when it has none or can't be read (a scan, a damaged or encrypted file).
 * Never throws.
 * @param {Uint8Array} bytes
 */
export async function pdfText(bytes, { maxPages = MAX_PAGES, timeoutMs = TIMEOUT_MS } = {}) {
  if (!bytes || !bytes.byteLength || bytes.byteLength > MAX_BYTES) return '';
  let doc = null;
  let timer;
  const work = (async () => {
    const pdfjs = await loadPdfJs();
    doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false,
      disableAutoFetch: true, disableStream: true, verbosity: 0, stopAtErrors: false,
    }).promise;
    const pages = [];
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      pages.push(linesFromItems(tc.items));
      page.cleanup();
    }
    return pages.join('\n\n').slice(0, 400_000);
  })();
  try {
    return await Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve(''), timeoutMs); })]);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
    work.catch(() => {}).finally(() => { doc?.destroy().catch(() => {}); });
  }
}
