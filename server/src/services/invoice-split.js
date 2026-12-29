// Several supplier invoices in one file, or in one email (docs/office/supplier-invoices.md): a month of
// invoices saved as one PDF, a workbook with a sheet for each invoice, or a list with an invoice number on
// every row. Splits only on what is printed (different invoice numbers), never on a guess.
import { readDocument, readPurchaseList, rowsText } from '../../../electrical-app/js/lib/invoice-table.js';
import { splitPages } from '../../../electrical-app/js/lib/invoice-fields.js';

export const MAX_PARTS = 400;
const idOf = (n) => String(n || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
const textOf = (rows) => rowsText(rows).slice(0, 200_000);
const pagesText = (p) => (p.length === 1 ? `page ${p[0]}` : `pages ${p[0]} to ${p[p.length - 1]}`);

/**
 * What attachmentTexts read -> one entry per invoice, or null when the file holds one invoice (or nobody can tell).
 * @param {{ source: string, text: string, rows?: object[], att?: number, pageRows?: object[][], sheet?: string, made?: string|null }[]} files
 * Pages past the reader's limit are one more entry, `unread`, so nobody thinks they are in.
 * @returns {{ att: number, label: string, pages?: number[], sheet?: string, unread?: boolean, texts: object[] }[] | null}
 */
export function invoiceParts(files, { layouts = null } = {}) {
  const parts = [];
  const read = (f, rows) => readDocument({ text: textOf(rows), rows, layouts, hints: { made: f.made } });
  const add = (f, rows, doc, where) => parts.push({ att: f.att, number: idOf(doc.number), ...where, texts: [{ source: f.source, text: textOf(rows), rows, ...(f.made ? { made: f.made } : {}) }] });
  const lists = [];
  for (const f of files || []) {
    if (!f.rows?.length || f.att == null) continue;
    const groups = f.pageRows?.length > 1 ? splitPages(f.pageRows) : null;
    if (groups?.length > 1) {
      for (const pages of groups) { const rows = pages.flatMap((n) => f.pageRows[n - 1]); add(f, rows, read(f, rows), { pages, label: pagesText(pages) }); }
      continue;
    }
    const list = f.sheet != null ? readPurchaseList(f.rows, layouts) : null;
    if (list && new Set(list.rows.map((l) => idOf(l.invoiceNumber)).filter(Boolean)).size > 1) { lists.push({ f, list }); continue; }
    const doc = read(f, f.rows);
    if ((doc.docType || 'invoice') === 'invoice' && doc.number && (doc.lines.length || doc.totalCents != null)) add(f, f.rows, doc, f.sheet ? { sheet: f.sheet, label: f.sheet } : { label: '' });
  }
  if (parts.length < 2 && lists.length === 1) return fromList(lists[0]);
  // The same invoice as a PDF and as a sheet is one invoice.
  const seen = new Set();
  const own = parts.filter((p) => { if (!p.number) return true; const again = seen.has(p.number); seen.add(p.number); return !again; });
  if (own.length < 2 || seen.size < 2) return null;
  const rest = (files || []).filter((f) => f.pages > f.pagesRead && own.some((p) => p.att === f.att)).map((f) => {
    const pages = Array.from({ length: f.pages - f.pagesRead }, (_, i) => f.pagesRead + i + 1);
    return { att: f.att, pages, label: `${pagesText(pages)}, not read`, unread: true, texts: [] };
  });
  return [...own.slice(0, MAX_PARTS), ...rest];
}

/** "Invoice number" is a column: one invoice for each number in it, with the headings above its rows. */
function fromList({ f, list }) {
  const head = f.rows.slice(0, list.headerIndex + list.headerSpan);
  const by = new Map();
  list.rows.forEach((l, i) => {
    const id = idOf(l.invoiceNumber);
    if (!id) return;
    if (!by.has(id)) by.set(id, { number: l.invoiceNumber, rows: [] });
    const to = list.at[i + 1] ?? f.rows.length;
    for (let n = list.at[i]; n < to; n++) if (list.used.has(n)) by.get(id).rows.push(f.rows[n]);
  });
  if (by.size < 2) return null;
  return [...by.values()].slice(0, MAX_PARTS).map((g) => {
    const rows = [...head, ...g.rows];
    return { att: f.att, label: String(g.number).slice(0, 40), sheet: f.sheet, only: String(g.number).slice(0, 40), texts: [{ source: f.source, text: textOf(rows), rows }] };
  });
}
