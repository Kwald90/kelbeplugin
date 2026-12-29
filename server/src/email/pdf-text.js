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
import { overprinted } from '../../../electrical-app/js/lib/invoice-table.js';

export const MAX_BYTES = 10 * 1024 * 1024; // as large as a file may be (MAX_FILE_BYTES)
export const MAX_PAGES = 400; // a year of invoices saved as one PDF; 160 pages take about two seconds
const TIMEOUT_MS = 90_000;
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

/**
 * Pieces of text with their positions -> rows (top to bottom), each a list of cells { s, x, x2 }: pieces
 * close together are one cell (kept in `parts` too), a wide gap starts the next; `y` grows down the page. The positions are what puts a number under the
 * right heading when a cell in between is empty (lib/invoice-table.js).
 */
export function rowsFromItems(items) {
  const rows = [];
  for (const it of items) {
    const str = String(it.str ?? '');
    if (!str.trim()) continue;
    const x = Number(it.transform?.[4]) || 0, y = Number(it.transform?.[5]) || 0;
    const w = Number(it.width) || str.length * 5;
    let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    // Bold made by printing the same words twice in the same place: once is enough.
    if (row.items.some((o) => overprinted({ s: o.str, x: o.x }, { s: str, x }))) continue;
    row.items.push({ str, x, w, cw: w / Math.max(1, str.length) });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let end = null;
    for (const it of r.items) {
      const gap = end == null ? Infinity : it.x - end;
      const cur = cells[cells.length - 1];
      if (!cur || gap > Math.max(6, it.cw * 2.2)) cells.push({ s: it.str, x: it.x, x2: it.x + it.w, parts: [{ s: it.str.trim(), x: it.x, x2: it.x + it.w }] });
      else { cur.parts.push({ s: it.str.trim(), x: it.x, x2: it.x + it.w }); cur.s += (gap > it.cw * 0.25 ? ' ' : '') + it.str; cur.x2 = Math.max(cur.x2, it.x + it.w); }
      end = it.x + it.w;
    }
    return { y: 0 - r.y, cells: cells.map(({ parts, ...c }) => ({ ...c, s: c.s.replace(/ +/g, ' ').trim(), ...(parts.length > 1 ? { parts } : {}) })).filter((c) => c.s) };
  }).filter((r) => r.cells.length);
}

const rowsToText = (rows) => rows.map((r) => r.cells.map((c) => c.s).join('\t')).join('\n');
/** The same as text: one line per row, cells separated by a tab. */
export const linesFromItems = (items) => rowsToText(rowsFromItems(items));

/**
 * The text of a PDF, or '' when it has none or can't be read (a scan, a damaged or encrypted file).
 * Never throws.
 * @param {Uint8Array} bytes
 */
export async function pdfText(bytes, opts = {}) {
  return (await pdfRead(bytes, opts)).text;
}

const NOTHING = Object.freeze({ text: '', rows: [], pageRows: [], pages: 0, pagesRead: 0, made: null });

/** The day a PDF says it was made ("D:20250514093000-05'00'"), or null. */
const madeOn = (info) => { const m = /^D:(\d{4})(\d{2})(\d{2})/.exec(String(info?.CreationDate || '')); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

/**
 * The text and the positioned rows of a PDF: { text, rows, pageRows, pages, pagesRead, made }. `pageRows` has each
 * page's own rows; `made` is the day the file says it was made. Never throws; empty when unreadable.
 */
export async function pdfRead(bytes, { maxPages = MAX_PAGES, timeoutMs = TIMEOUT_MS } = {}) {
  if (!bytes || !bytes.byteLength || bytes.byteLength > MAX_BYTES) return { ...NOTHING };
  let doc = null;
  let timer;
  const work = (async () => {
    const pdfjs = await loadPdfJs();
    doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false,
      disableAutoFetch: true, disableStream: true, verbosity: 0, stopAtErrors: false,
    }).promise;
    const pages = [];
    const rows = [];
    const pageRows = [];
    const made = madeOn((await doc.getMetadata().catch(() => null))?.info);
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const r = rowsFromItems(tc.items);
      rows.push(...r);
      pageRows.push(r);
      pages.push(rowsToText(r));
      page.cleanup();
    }
    return { text: pages.join('\n\n').slice(0, 400_000), rows, pageRows, pages: doc.numPages, pagesRead: pages.length, made };
  })();
  try {
    return await Promise.race([work, new Promise((resolve) => { timer = setTimeout(() => resolve({ ...NOTHING }), timeoutMs); })]);
  } catch {
    return { ...NOTHING };
  } finally {
    clearTimeout(timer);
    work.catch(() => {}).finally(() => { doc?.destroy().catch(() => {}); });
  }
}
