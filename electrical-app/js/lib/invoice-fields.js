// What is printed around the item table of a supplier's invoice, read by where it stands on the page
// (docs/office/supplier-invoices.md). No template per supplier and no AI: a label has its value beside
// it or under it, an address block belongs to whoever is named above it, and the letterhead is what is
// left. Rows are the ones lib/invoice-table.js uses: [{ y?, cells: [{ s, x, x2, parts? }] }].
//
//   senderRows(rows)            the rows without the bill-to and ship-to blocks (whose names are not the supplier's)
//   gridFields(rows, o)         { number, date, dueDate, po, orderNumber, account, terms } by label
//   letterhead(rows, o)         the supplier's name, for one nobody has a record of
//   dateOrder(rows)             'dmy' | 'mdy' when the page itself shows which way its dates go
//   currencyOf(rows)            'USD' | 'CAD' | null, only when it is printed
//   docTypeOf(rows)             'invoice' | 'order' | 'quote' | 'packing' | 'statement'
//   splitPages(pages)           pages -> one list of page numbers per invoice
//
// Pure: no DOM, no network. File content is untrusted: text in, plain data out, every string is cut.
import { parseDate } from './supplier-mail.js';

const cut = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const labelKey = (s) => cut(s, 80).toLowerCase().replace(/[’']/g, '').replace(/\./g, '').replace(/p\s?\/\s?o\b/g, 'po').replace(/[:\s]+$/g, '').replace(/\s*#\s*/g, ' # ').replace(/\s+/g, ' ').trim();
/** How far down the page each row is; a sheet has no positions, so its rows count as 12 apart. */
const tops = (rows) => { const has = rows.some((r) => r.y != null); return rows.map((r, i) => (has ? r.y ?? 0 : i * 12)); };

// ---- labels ---------------------------------------------------------------------------------------

const N = '(?: ?(?:#|no|num|number|nbr|id))';
// [field, how sure the label is (3 says it outright), pattern]. The whole cell has to be the label.
const LABELS = [
  ['number', 3, new RegExp(`^(?:tax |sales |our )?(?:invoice|inv|facture|credit memo|credit note|document|doc)${N}$`)],
  ['number', 2, /^(?:invoice|facture|credit memo|credit note)$/],
  ['number', 1, /^(?:no|#|number|num)$/],
  ['dueDate', 3, /^(?:(?:payment )?due(?: date)?|date due|pay by)$/],
  ['date', 3, /^(?:(?:invoice|inv|billing|bill|document|doc|issue) date|date (?:of issue|of invoice|issued|invoiced)|invoiced(?: on)?)$/],
  ['date', 2, /^(?:date|dated)$/],
  ['date', 1, /^(?:(?:order|ship|shipped|sale|transaction|ordered) date|date (?:ordered|shipped)|order placed)$/],
  ['po', 3, new RegExp(`^(?:customers? |cust |your |client )?(?:po|purchase order)${N}?$`)],
  ['po', 2, new RegExp(`^(?:customers? |cust |your )(?:order|ref|reference)${N}?$`)],
  ['orderNumber', 3, new RegExp(`^(?:sales |our |web |shop )?order${N}$|^(?:sales|web) order$|^so${N}$|^confirmation${N}$`)],
  ['account', 3, new RegExp(`^(?:customer|cust|account|acct|client)${N}$|^(?:account|acct)$`)],
  ['terms', 3, /^(?:termes ?- ?)?(?:(?:payment|pmt) )?terms$/],
  // French, as printed on Canadian invoices.
  ['number', 3, /^(?:no|n°|numero|numéro) (?:de |de la )?facture$/],
  ['date', 3, /^date (?:de |de la )?(?:facture|facturation)$/],
  ['dueDate', 3, /^(?:date d[ e]?échéance|date d ?echeance|échéance|echeance)$/],
  ['po', 3, /^(?:(?:no|n°|numero|numéro) de )?(?:commande (?:du |de votre )?client|bon de commande|votre commande)$/],
  ['orderNumber', 3, /^(?:no|n°|numero|numéro) de (?:notre )?commande$/],
  ['account', 3, /^(?:no|n°|numero|numéro) (?:de |du )(?:client|compte)$/],
  ['terms', 3, /^(?:conditions|modalités|modalites)(?: de paiement)?$/],
  ['other', 3, new RegExp(`^(?:page|ship(?:ping)? (?:via|method|date)|shipped via|via|freight(?: charges| terms)?|sales ?(?:person|rep)|salesman|rep|branch|bill(?:ed)? to|sold to|ship(?:ped)? to|deliver(?:ed)? to|mail payments to|remit(?: payments?)? to|written by|ordered by|phone|fax|tel|email|amount due|balance due|total|subtotal|currency|tracking${N}?|warehouse|job(?: name|${N})?)$`)],
];
/** What a cell is a label for: { field, rank } or null. */
export function labelOf(s) {
  // "INVOICE NO / NO DE FACTURE": both languages in one label. The halves that are known have to agree.
  if (/\s\/\s/.test(String(s))) {
    const halves = cut(s, 120).split(/\s\/\s/).map(labelOf).filter(Boolean);
    return halves.length && halves.every((h) => h.field === halves[0].field) ? halves.reduce((a, b) => (b.rank > a.rank ? b : a)) : null;
  }
  const k = labelKey(s);
  if (!k || k.length > 40) return null;
  for (const [field, rank, re] of LABELS) if (re.test(k)) return { field, rank };
  return null;
}

const DATEISH = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|[a-zéû]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[-\s][a-zéû]{3,9}[-\s,]+\d{2,4}/i;
/** Written the way invoice numbers are: "1040", "3/123456", "WP 0123456", "IN-0451234". Not a date, a phone or money. */
export function numberIn(s) {
  const t = cut(s, 60).replace(/^[#:\s]+/, '');
  if (!/^(?:[A-Z]{1,5}[ -]?)?[A-Z0-9][A-Z0-9\-/]{1,24}$/i.test(t) || !/\d{2,}/.test(t)) return null;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$|^\d{4}-\d{2}-\d{2}$|^\(?\d{3}\)?[- ]\d{3}-\d{4}$|^\d+ (?:of|\/) \d+$/i.test(t)) return null;
  return t.slice(0, 40);
}
/** Written on the PO line but not a PO: how it was paid, or that nobody gave one. */
const NOT_A_PO = /^(?:visa|m\/?c|master ?card|amex|american express|debit|cash|cod|credit card|card|cheque|check|verbal|n\/?a|none|-+)$/i;

const VALUE = {
  number: numberIn, orderNumber: numberIn, account: numberIn,
  date: (s) => (DATEISH.test(s) && cut(s, 80).length <= 40 ? cut(s, 40) : null),
  dueDate: (s) => (DATEISH.test(s) && cut(s, 80).length <= 40 ? cut(s, 40) : null),
  po: (s) => { const t = cut(s, 80); return t && /[a-z0-9]/i.test(t) && !NOT_A_PO.test(t) ? t : null; },
  // The heading of the next box is not the terms.
  terms: (s) => (/\d|\bnet|\b(?:due|upon|receipt|end|months?|days?|cod|cash|card|credit|prepaid|comptant)\b|c\.o\.d/i.test(s) ? cut(s, 60) || null : null),
};

/**
 * Labelled fields by position: the value is the next cell on the row, or the cell under the label. The
 * label that says it most plainly wins, then the first on the page. Values are as printed.
 * @param {{ from?: number, to?: number }} [o] only these rows
 */
export function gridFields(rows, { from = 0, to = rows.length } = {}) {
  const y = tops(rows), sheet = !rows.some((r) => r.y != null), best = {};
  const take = (field, rank, value, how) => { if (value && (!best[field] || rank > best[field].rank)) best[field] = { value, rank, how }; };
  for (let i = Math.max(0, from); i < Math.min(rows.length, to); i++) {
    const cells = rows[i].cells;
    for (let n = 0; n < cells.length; n++) {
      const c = cells[n];
      // "Invoice No: 12345" in one cell.
      const inline = /^([^:#]{2,30}[:#])\s*(\S.*)$/.exec(c.s);
      if (inline) { const l = labelOf(inline[1].replace(/#$/, ' #')); if (l && VALUE[l.field]) { take(l.field, l.rank, VALUE[l.field](inline[2]), 'inline'); continue; } }
      const l = labelOf(c.s);
      if (!l || !VALUE[l.field]) continue;
      // A bare "No." is the invoice's number only in a strip with the date or the page beside it.
      if (l.field === 'number' && l.rank === 1 && !cells.some((o) => o !== c && /^(?:date|page|invoice date)$/.test(labelKey(o.s)))) continue;
      const beside = cells[n + 1];
      if (beside && (sheet ? beside.x - c.x <= 500 : beside.x - c.x2 <= 170) && !labelOf(beside.s)) {
        const v = VALUE[l.field](beside.s);
        if (v) { take(l.field, l.rank, v, 'beside'); continue; }
      }
      for (let k = i + 1; k < Math.min(rows.length, i + 4) && y[k] - y[i] <= 32; k++) {
        const under = rows[k].cells.filter((o) => Math.min(o.x2, c.x2) - Math.max(o.x, c.x) > -14).sort((a, b) => Math.abs((a.x + a.x2) - (c.x + c.x2)) - Math.abs((b.x + b.x2) - (c.x + c.x2)))[0];
        if (!under) continue;
        if (labelOf(under.s)) break;
        const v = VALUE[l.field](under.s);
        if (v) take(l.field, l.rank, v, 'under');
        break;
      }
    }
    // Sentences: "Your Order # 123456 (placed on March 3, 2021)".
    const text = cells.map((c) => c.s).join('  ');
    const inv = /\b(?:invoice|inv)\s*(?:#|no\.?|number)\s*:?\s*([A-Z0-9][A-Z0-9\-/]{2,24})\b/i.exec(text);
    if (inv) take('number', 2, numberIn(inv[1]), 'text');
    // "TERMS FOR PROMPT PAYMENT 2% 10TH FOLLOW NET30"
    const due = /\bterms\b(?: for prompt payment)?[\s:]*(.{0,60}?\bnet\s*(?:\d{1,3}|eon?m)\b)/i.exec(text);
    if (due) take('terms', 2, cut(due[1], 60), 'text');
    const ord = /\border\s*(?:#|no\.?|number)\s*:?\s*([A-Z0-9][A-Z0-9\-/]{2,24})\b/i.exec(text);
    if (ord) take('orderNumber', 2, numberIn(ord[1]), 'text');
    const placed = /\b(?:placed|ordered|invoiced|issued)\s+on\s+([A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
    if (placed) take('date', 1, placed[1], 'text');
  }
  return best;
}

// ---- dates ------------------------------------------------------------------------------------------

/** Which way the page writes its dates, from one that can only be read one way (31/12/2024). Null when none says. */
export function dateOrder(rows) {
  let dmy = 0, mdy = 0;
  for (const r of rows) for (const c of r.cells) for (const m of c.s.matchAll(/(?<![\d/.-])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d/.-])/g)) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b >= 1 && b <= 12) dmy++; else if (b > 12 && a >= 1 && a <= 12) mdy++;
  }
  return dmy && !mdy ? 'dmy' : mdy && !dmy ? 'mdy' : null;
}

const weekend = (iso) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
/**
 * A printed date as YYYY-MM-DD: { date, other } where `other` is set when it could honestly be either
 * (03/04/2022). What settles it, in order: another date on the page that reads only one way, the day the
 * file was made (when that is within six weeks), and that shops don't invoice on a weekend.
 */
export function settleDate(printed, { order = null, made = null } = {}) {
  const first = parseDate(printed);
  const m = /(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(String(printed || ''));
  if (!first || !m || /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(printed)) return { date: first, other: null };
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  const mdy = parseDate(`${y}-${m[1]}-${m[2]}`), dmy = parseDate(`${y}-${m[2]}-${m[1]}`);
  if (!mdy || !dmy || mdy === dmy) return { date: mdy || dmy, other: null };
  if (order) return { date: order === 'dmy' ? dmy : mdy, other: null };
  if (made && /^\d{4}-\d{2}-\d{2}/.test(made)) {
    const a = daysApart(mdy, made.slice(0, 10)), b = daysApart(dmy, made.slice(0, 10));
    if (Math.min(a, b) <= 42 && Math.abs(a - b) > 5) return { date: a < b ? mdy : dmy, other: null };
  }
  if (weekend(mdy) !== weekend(dmy)) return weekend(mdy) ? { date: dmy, other: mdy } : { date: mdy, other: dmy };
  return { date: mdy, other: dmy };
}

// ---- whose invoice it is -----------------------------------------------------------------------------

const THEIRS = /^(?:bill(?:ed)?|sold|ship(?:ped)?|deliver(?:ed)?|invoice[d]?|charge) ?to\b|^(?:customer|client|consignee|delivery address|shipping address|billing address|bill address)$/;

/** Cells of the bill-to and ship-to blocks: a Set of cells, and the names on their first lines. */
function customerCells(rows) {
  const y = tops(rows), mine = new Set(), names = new Set();
  for (let i = 0; i < Math.min(rows.length, 400); i++) {
    rows[i].cells.forEach((c, n) => {
      const k = labelKey(c.s);
      if (!THEIRS.test(k) || k.length > 60) return;
      mine.add(c);
      const inline = /to\s*:\s*(\S.*)$/i.exec(c.s);
      if (inline) names.add(inline[1].toLowerCase());
      const right = rows[i].cells[n + 1]?.x ?? c.x + 270;
      let at = y[i], taken = 0;
      for (let j = i + 1; j < rows.length && taken < 7 && y[j] - at <= 45; j++) {
        const under = rows[j].cells.filter((o) => o.x >= c.x - 14 && o.x < right - 4);
        if (!under.length) continue;
        if (under.some((o) => labelOf(o.s) || THEIRS.test(labelKey(o.s)))) break;
        under.forEach((o) => mine.add(o));
        if (!taken) names.add(under[0].s.toLowerCase());
        taken++; at = y[j];
      }
    });
  }
  return { mine, names };
}

/** The rows without the customer's own name and address, so a ship-to is never taken for the supplier. */
export function senderRows(rows) {
  const { mine } = customerCells(rows);
  return mine.size ? rows.map((r) => ({ ...r, cells: r.cells.filter((c) => !mine.has(c)) })) : rows;
}
export const plainText = (rows) => rows.filter((r) => r.cells.length).map((r) => r.cells.map((c) => c.s).join('\t')).join('\n');

const COMPANY = /\b(?:inc|incorporated|ltd|limited|ltee|ltée|corp|corporation|llc|llp|company|co-op|enterprises|industries|supply|supplies|wholesale|wholesalers|distributors?|distribution|electric|electrical|hardware|lumber|rentals?|services?|plumbing|heating|contracting|automation|controls)\b\.?/i;
const NOT_A_NAME = /^(?:invoice|credit|statement|quote|quotation|order|packing|page|date|tel|phone|fax|toll|email|e-mail|www|http|gst|hst|pst|po box|p\.?o\.? ?box|box|thank|terms|customer|copy|original|duplicate|account|remit|mail|pay|sold|ship|bill|see|please)\b/i;
const ADDRESS = /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|^\d+[\w-]* .*\b(?:st|street|ave|avenue|rd|road|blvd|boul|drive|dr|hwy|highway|way|se|sw|ne|nw|lane|crescent)\b|\b\d{5}(?:-\d{4})?$|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}|@|\bwww\.|https?:/i;
const nameKey = (s) => String(s || '').toLowerCase().replace(/\b(?:inc|ltd|limited|corp|co|llc|company)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
/** "ACME ELECTRIC SUPPLY LTD." -> "Acme Electric Supply Ltd". Mixed case is left as the supplier writes it. */
function tidyName(s) {
  const t = cut(s, 100).replace(/[\s,;:|*-]+$/g, '').replace(/^[\s,;:|*-]+/g, '');
  return (t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : t).slice(0, 80);
}

/**
 * The supplier's name off the page, for one that isn't known yet: who to pay ("Remit payment to: ..."), a
 * line at the top with Ltd, Inc or Supply in it, else the first words of the page. `own`: names that are the
 * company's own. A guess for a person to confirm, never used to file anything by itself.
 */
export function letterhead(rows, { own = [], until = rows.length } = {}) {
  const { mine, names } = customerCells(rows);
  const ours = [...own.map(nameKey), ...[...names].map(nameKey)].filter((n) => n.length >= 3);
  const isOurs = (s) => { const k = nameKey(s); return ours.some((o) => k === o || (o.length > 5 && k.includes(o))); };
  const found = [];
  const add = (s, score) => {
    const t = cut(s, 100);
    if (t.length < 3 || !/[a-z]{2}/i.test(t) || NOT_A_NAME.test(t) || ADDRESS.test(t) || isOurs(t) || labelOf(t) || t.split(' ').length > 8) return;
    found.push({ name: tidyName(t), score });
  };
  rows.slice(0, Math.min(until, 60)).forEach((r, i) => {
    for (const c of r.cells) {
      if (mine.has(c)) continue;
      const pay = /^(?:please )?(?:remit|mail|send|make)(?: all)? ?(?:payments?|cheques?|checks?)?(?: payable)? to\s*:?\s*(.*)$/i.exec(c.s);
      if (pay) {
        if (pay[1]) add(pay[1], 9);
        else { const under = rows.slice(i + 1, i + 3).flatMap((x) => x.cells).find((o) => !mine.has(o) && Math.min(o.x2, c.x2) - Math.max(o.x, c.x) > 0); if (under) add(under.s, 9); }
        continue;
      }
      if (i < 15 && COMPANY.test(c.s)) add(c.s, 7 - i * 0.2);
    }
  });
  // In a spreadsheet, a row of four or more cells is headings or an item, never a letterhead.
  const sheet = !rows.some((r) => r.y != null);
  const first = rows.slice(0, 4).filter((r) => !sheet || r.cells.length < 4).flatMap((r) => r.cells).find((c) => !mine.has(c) && c.s.length >= 3);
  if (first) add(first.s, 3);
  found.sort((a, b) => b.score - a.score);
  return found[0]?.name || null;
}

// ---- what kind of document, and in what money -------------------------------------------------------

const USD = /\b(?:us|u\.s\.)\s*(?:dollars?|funds?|currency|\$)|\busd\b|\bamerican dollars?\b/i;
const CAD = /\b(?:cad|cdn|canadian)\b\.?\s*(?:dollars?|funds?|currency|\$)|\bcurrency\s*:?\s*cad\b|\btotal\s*\(?cad\)?/i;
/** The money it is in, only when the page says so. */
export function currencyOf(rows) {
  const text = plainText(rows);
  if (CAD.test(text)) return 'CAD';
  return USD.test(text) ? 'USD' : null;
}

/** An order confirmation has the same table as an invoice, so say which one it is. */
export function docTypeOf(rows) {
  const titles = rows.slice(0, 40).flatMap((r) => r.cells.map((c) => labelKey(c.s)));
  if (titles.some((t) => /^(?:tax |sales |commercial )?invoice$|^facture$|^invoice (?:#|no|number|date)$|^credit (?:memo|note|invoice)$/.test(t))) return 'invoice';
  const text = plainText(rows.slice(0, 60));
  if (/\binvoice\s*(?:#|no\b|number|:)/i.test(text)) return 'invoice';
  if (titles.some((t) => /^(?:packing (?:slip|list)|delivery (?:slip|note)|pick(?:ing)? (?:slip|list|ticket))$/.test(t))) return 'packing';
  if (titles.some((t) => /^(?:quote|quotation|price quote|sales quote|estimate|proposal)$/.test(t)) || /\bquot(?:e|ation)\s*(?:#|no\b|number)/i.test(text)) return 'quote';
  if (titles.some((t) => /^(?:statement|statement of account|account statement)$/.test(t))) return 'statement';
  if (/\border (?:confirmation|acknowledge?ment)\b|\bconfirmation of your (?:recent )?order\b/i.test(text)) return 'order';
  return 'invoice';
}

// ---- several invoices in one file ------------------------------------------------------------------------

const PAGE_OF = /\bpage\b[^\d]{0,12}(\d{1,3})\s*(?:of|\/|de)\s*(\d{1,3})\b/i;
/** "1 of 3" on a page, beside or under the word Page: { n, of } or null. */
export function pageOf(rows) {
  const m = PAGE_OF.exec(plainText(rows));
  if (m) return { n: Number(m[1]), of: Number(m[2]) };
  const y = tops(rows);
  for (let i = 0; i < rows.length; i++) for (const c of rows[i].cells) {
    if (labelKey(c.s) !== 'page') continue;
    for (let k = i; k < rows.length && y[k] - y[i] <= 32; k++) {
      const hit = rows[k].cells.map((o) => (Math.min(o.x2, c.x2) - Math.max(o.x, c.x) > -14 ? /^(\d{1,3})\s*(?:of|\/|de)\s*(\d{1,3})$/i.exec(o.s) : null)).find(Boolean);
      if (hit) return { n: Number(hit[1]), of: Number(hit[2]) };
    }
  }
  return null;
}

/**
 * Pages of one PDF -> the pages of each invoice in it: [[1], [2, 3, 4]]. A new invoice starts where the
 * invoice number changes, or at a "Page 1" after another invoice's last page. A page that says neither
 * stays with the one before it. Never splits on a guess: one invoice in, one list out.
 * @param {{ cells: object[] }[][]} pages rows of each page
 */
export function splitPages(pages) {
  const out = [];
  let number = null;
  pages.forEach((rows, i) => {
    const got = gridFields(rows).number, own = got && got.rank >= 1 ? String(got.value).toUpperCase() : null, p = pageOf(rows);
    const changed = own && number && own !== number;
    const restarts = p?.n === 1 && i > 0 && own !== number && own != null;
    if (!out.length || changed || restarts) out.push([i + 1]); else out[out.length - 1].push(i + 1);
    if (own) number = own; else if (!out[out.length - 1].length) number = null;
  });
  return out;
}
