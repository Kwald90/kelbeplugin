// Small PDFs for tests: text placed at exact positions, so tables have real left- and right-aligned
// columns, stacked headings and empty cells like a wholesaler's invoice. All content is made up.
import { deflateSync } from 'node:zlib';

// Helvetica advance widths (per 1000 em) for the characters invoices use, so right alignment is exact.
const W = { ' ': 278, '.': 278, ',': 278, ':': 278, ';': 278, '/': 278, '-': 333, '(': 333, ')': 333, '"': 355, "'": 191, '#': 556, $: 556, '%': 889, '&': 667, '*': 389, '+': 584 };
const UP = { A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611 };
const LOW = { a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500 };
export const textWidth = (s, size) => [...String(s)].reduce((n, c) => n + (W[c] ?? UP[c] ?? LOW[c] ?? 556), 0) * size / 1000;
const esc = (s) => String(s).replace(/[\\()]/g, (c) => `\\${c}`);

/**
 * pages: [[{ s, x, y, right?, size? }]] with y from the top of a Letter page; `right` ends the text at x.
 * An empty page list entry makes a page with a drawing and no text (a scan, for the reader).
 */
export function pdfFromPages(pages) {
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const font = 3;
  objs.push(null, null, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  const kids = [];
  for (const items of pages) {
    const ops = items.length ? ['BT'] : ['0.9 g 50 50 500 650 re f'];
    for (const it of items) {
      const size = it.size || 9;
      const x = it.right ? it.x - textWidth(it.s, size) : it.x;
      ops.push(`/F1 ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${(792 - it.y).toFixed(2)} Tm (${esc(it.s)}) Tj`);
    }
    if (items.length) ops.push('ET');
    const z = deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
    const content = add(Buffer.concat([Buffer.from(`<< /Length ${z.length} /Filter /FlateDecode >>\nstream\n`), z, Buffer.from('\nendstream')]));
    kids.push(add(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`)));
  }
  objs[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');
  objs[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  let out = Buffer.from('%PDF-1.4\n');
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]); });
  const xref = out.length;
  return Buffer.concat([out, Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)]);
}

/**
 * An invoice laid out by columns. `cols`: [{ head: 'QTY SHIP' | ['QTY', 'SHIP'], x, right }]; `rows`: string[][]
 * ('' leaves the cell empty; a row given as { note, col } is a wrapped line under that column);
 * `top` and `bottom`: [[text, x, right?], ...] rows above and below. Breaks to a new page (headings repeated).
 */
export const invoicePdf = (spec) => pdfFromPages(invoicePages(spec));
/** The pages of it, to put several invoices in one PDF. */
export function invoicePages({ top = [], cols, rows, bottom = [], perPage = 40 }) {
  const pages = [];
  let page, y;
  const put = (s, x, right, size) => page.push({ s, x, y, right, size });
  const heads = () => {
    const tall = cols.some((c) => Array.isArray(c.head));
    if (tall) { for (const c of cols) if (Array.isArray(c.head)) put(c.head[0], c.x, c.right); y += 10; }
    for (const c of cols) put(Array.isArray(c.head) ? c.head[1] : c.head, c.x, c.right);
    y += 16;
  };
  const start = () => { page = []; pages.push(page); y = 50; };
  start();
  for (const line of top) { for (const [s, x, right, size] of line) put(s, x, right, size); y += 14; }
  y += 8; heads();
  let n = 0;
  for (const r of rows) {
    if (n && n % perPage === 0) { put(`Page ${pages.length}`, 540); start(); put('Continued', 40); y += 20; heads(); }
    if (Array.isArray(r)) r.forEach((s, i) => { if (s !== '' && s != null) put(s, cols[i].x, cols[i].right); });
    else put(r.note, cols[r.col].x, cols[r.col].right);
    y += 13; n++;
  }
  y += 10;
  for (const line of bottom) { for (const [s, x, right] of line) put(s, x, right); y += 14; }
  return pages;
}
