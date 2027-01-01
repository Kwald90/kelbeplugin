// Reads the item table of any supplier's invoice without a template per supplier
// (docs/office/supplier-invoices.md). The table's own headings say which column is which; the
// arithmetic (quantity x price / unit = amount) says whether each line was read right. Works on a
// PDF (cells with their positions, server/src/email/pdf-text.js), an Excel sheet or a CSV (cells by
// column). When a supplier's headings can't be recognised, a person says once which column is which
// and that answer is kept for every later invoice with the same headings ("layouts").
//
//   pageRows / sheetRows          cells from a PDF page or a sheet -> rows: [{ cells: [{ s, x, x2 }] }]
//   findHeader(rows, layouts)     the heading row and what each column is
//   readTable(rows, layouts)      -> { header, lines, skipped, signature } or null
//   solveLine(raw)                quantity, price, per (1, 100, 1000) and amount that agree
//   readDocument({ text, rows })  text + table -> one reading, the same shape as supplier-mail.js
//
// Pure: no DOM, no network. File content is untrusted: text in, plain data out, every string and
// list is cut to a length, and nothing is evaluated.
import { chargeLine, checkTotals, detectSupplier, parseDate, parseSupplierText, MAX_LINES } from './supplier-mail.js';
import { currencyOf, dateOrder, docTypeOf, gridFields, labelOf, letterhead, plainText, senderRows, settleDate } from './invoice-fields.js';

export const MAX_ROWS = 4000;
const MAX_COLS = 60;

/** What a column can hold. `num` columns only take numbers. Order is the order in the column picker. */
export const COLUMN_ROLES = Object.freeze([
  { id: 'partNo', label: 'Part number' },
  { id: 'description', label: 'Description' },
  { id: 'qty', label: 'Quantity', num: true },
  { id: 'shipped', label: 'Quantity shipped', num: true },
  { id: 'ordered', label: 'Quantity ordered', num: true },
  { id: 'backordered', label: 'Quantity back-ordered', num: true },
  { id: 'uom', label: 'Unit (EA, FT, M)' },
  { id: 'price', label: 'Your price', num: true },
  { id: 'per', label: 'Price is per (E, C, M)' },
  { id: 'discount', label: 'Discount %', num: true },
  { id: 'amount', label: 'Line total', num: true },
  { id: 'mfrNo', label: 'Manufacturer number' },
  { id: 'upc', label: 'UPC / barcode' },
  { id: 'lineNo', label: 'Line number' },
  { id: 'list', label: 'List price (not used)', num: true },
  { id: 'date', label: 'Date' },
  { id: 'invoiceNumber', label: 'Invoice number' },
  { id: 'po', label: 'PO' },
  { id: 'job', label: 'Job / project' },
  { id: 'supplier', label: 'Supplier' },
  { id: 'ignore', label: 'Ignore this column' },
]);
export const ROLE_BY_ID = Object.fromEntries(COLUMN_ROLES.map((r) => [r.id, r]));
const isNum = (role) => Boolean(ROLE_BY_ID[role]?.num);

/** Heading text as a key: lower case, no accents, letters, digits, # % / kept. */
export const headKey = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9#%/]+/g, ' ').trim().slice(0, 60);

// First match wins, so the narrow headings come before the broad ones.
const HEADINGS = [
  ['backordered', /^(?:b ?\/? ?o|bo|b ?\/? ?o qty|qty b ?\/? ?o|(?:en rupture de )?stock b ?\/? ?o|back ?order(?:ed)?(?: qty| quantity)?|(?:qty|quantity) back ?order(?:ed)?|en souffrance)$/],
  ['invoiceNumber', /^(?:invoice|inv|facture)(?: ?(?:#|no|num|number|nbr))?$|^document (?:#|no|number)$/],
  ['date', /^(?:(?:invoice|inv|order|purchase|ship|bill) )?date$|^date (?:of )?(?:invoice|purchase|purchased|ordered|shipped)$/],
  ['po', /^(?:customer |cust |your )?(?:p ?o|purchase order)(?: ?(?:#|no|num|number))?$/],
  ['job', /^(?:job|project|projet|job\/project)(?: ?(?:#|no|name|number))?$/],
  ['lineNo', /^(?:ln|line|lin|ligne|seq|#|item seq|p ?o line)(?: ?(?:#|no|num|number))?$/],
  ['list', /\b(?:list|msrp|retail|suggested|catalog(?:ue)? price|book price|trade price)\b/],
  ['discount', /^(?:disc|discount|disc %|% disc|discount %|rebate|escompte)$/],
  ['shipped', /^(?:ship|shipped|shp|shpd|expedie|livre|(?:qty|quantity|qte|quant) (?:ship|shipped|shp|shpd|inv|invoiced|billed|delivered)|(?:qte|quantite) (?:expediee?|livree?|facturee?)|(?:ship|shipped|shp|invoiced|billed|delivered) (?:qty|quantity))$/],
  ['ordered', /^(?:ord|ordered|commandee?|order qty|order quantity|(?:qty|quantity|qte|quant) (?:ord|ordered|order)|(?:qte|quantite) commandee?|(?:ord|ordered) (?:qty|quantity))$/],
  ['qty', /^(?:qty|quantity|quan|quant|qte|quantite|units|pcs|pieces|count)$/],
  ['per', /^(?:per|price per|price (?:uom|um|u\/m|unit|code|basis)|p\/?u|pricing (?:unit|uom)|unit code|uop)$/],
  ['uom', /^(?:u ?\/? ?m|uom|uofm|u of m|unit(?: of (?:measure|issue|sale))?|units? meas(?:ure)?|unite(?: de mesure)?|sell(?:ing)? (?:uom|unit)|measure)$/],
  ['amount', /^(?:ext|extd|extended|extension|amount|amt|montant|line (?:total|amount)|total(?: price| amount| cost)?|(?:ext|extd|extended) (?:price|amount|amt|cost|total)|net (?:amount|amt|total)|item total|price ext(?:ended)?|value)$/],
  ['price', /^(?:(?:unit|net|your|sell|selling|customer|my|each|cust|invoice|unit net|net unit|contract) ?(?:price|cost|prc)|price|cost|rate|prix|prix unitaire|unit ?\$|price ?\/ ?unit|price each|cost each|unit)$/],
  ['mfrNo', /^(?:mfr|mfg|manufacturer|manuf|vendor|oem)(?: ?(?:#|no|num|number|part|part ?#|part no|part number|cat|cat ?#|cat no|catalog|catalogue|item|code))+$|^model(?: ?(?:#|no|number))?$/],
  ['upc', /^(?:upc|ean|barcode|bar code|gtin)(?: ?(?:#|no|code|number))?$/],
  ['partNo', /^(?:item part ?(?:#|no|num|number)|numero de piece(?: d article)?|(?:part|item|product|prod|material|stock|cat|catalog|catalogue|order|article|supplier|our|your|supplier part|customer part)(?: ?\/ ?(?:part|item|product))? ?(?:#|no|num|number|nbr|code|id)|part|item|product|sku|code|catalog|catalogue|material|article|item ?\/ ?part|supplier part|item sku|product sku|no de produit|numero)$/],
  ['description', /\b(?:desc|description|details?|designation|item name|product name|name|particulars)\b/],
  ['supplier', /^(?:supplier|vendor|distributor|wholesaler|fournisseur|store|purchased from|bought from)(?: name)?$/],
];

/** What a heading says its column is, or null. */
export function roleOf(heading) {
  const k = headKey(heading).replace(/^\/ ?| ?\/$/g, ''); // "UNIT PRICE /": the other language is on the next row
  if (!k) return null;
  for (const [role, re] of HEADINGS) if (re.test(k)) return role;
  // "UNIT PRICE / PRIX UNITAIRE": both languages in one heading, when every half that is known says the same.
  if (/\s\/\s/.test(String(heading))) {
    const halves = [...new Set(String(heading).split(/\s\/\s/).map(roleOf).filter(Boolean))];
    if (halves.length === 1) return halves[0];
  }
  // "Item Description", "Net Price (CAD)", "Qty Shipped (EA)": try again without what is in brackets.
  // "PartNumber", "LineTotal", "InvoiceDate": a heading written as one word, as in someone's own workbook.
  for (const again of [String(heading).replace(/\([^)]*\)|\bcad\b|\$/gi, ' '), String(heading).replace(/([a-z])([A-Z])/g, '$1 $2')].map(headKey)) {
    if (again && again !== k) for (const [role, re] of HEADINGS) if (re.test(again)) return role;
  }
  return null;
}

// ---- cells --------------------------------------------------------------------------------------

const cut = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Sheet rows (string[][]) as positioned cells: every column is 100 wide. */
export function sheetRows(rows) {
  return (rows || []).slice(0, MAX_ROWS).map((r) => ({
    cells: (r || []).slice(0, MAX_COLS).map((s, i) => ({ s: cut(s, 1000), x: i * 100, x2: i * 100 + 80 })).filter((c) => c.s !== ''),
  })).filter((r) => r.cells.length);
}

const MAX_PARTS = 40;
/** The same words printed again in the same place, which is how some invoices make their bold: "4040 SQDSQD". */
export const overprinted = (a, b) => a.s.trim() === b.s.trim() && Math.abs(a.x - b.x) <= 2;
/** A stored cell without the second printing (rows kept from before pdf-text.js dropped it). */
function once(cell) {
  if (!cell.parts) return cell;
  const parts = [];
  for (const p of cell.parts) if (!parts.some((o) => overprinted(o, p))) parts.push(p);
  if (parts.length === cell.parts.length) return cell;
  const s = parts.reduce((t, p, i) => `${t}${i && p.x - parts[i - 1].x2 > 0.5 ? ' ' : ''}${p.s}`, '');
  return { x: cell.x, x2: Math.max(...parts.map((p) => p.x2)), s: cut(s, 400), ...(parts.length > 1 ? { parts } : {}) };
}
const packCell = (c) => [Math.round(c.x), Math.round(c.x2), cut(c.s, 400), ...(c.parts?.length > 1 ? [c.parts.slice(0, MAX_PARTS).map(packCell)] : [])];
const unpackCell = (c) => ({ x: Number(c?.[0]) || 0, x2: Number(c?.[1]) || 0, s: cut(c?.[2], 400), ...(Array.isArray(c?.[3]) ? { parts: c[3].slice(0, MAX_PARTS).map((p) => ({ x: Number(p?.[0]) || 0, x2: Number(p?.[1]) || 0, s: cut(p?.[2], 400) })).filter((p) => p.s) } : {}) });
/** Rows as they are stored with a document ([y, [x, x2, text, parts?], ...] per row), and back. */
export const packRows = (rows) => (rows || []).slice(0, MAX_ROWS).map((r) => [r.y == null ? null : Math.round(r.y), ...r.cells.slice(0, MAX_COLS).map(packCell)]);
export const unpackRows = (packed) => (Array.isArray(packed) ? packed : []).slice(0, MAX_ROWS)
  .map((r) => ({ ...(typeof r?.[0] === 'number' ? { y: r[0] } : {}), cells: (Array.isArray(r) ? r.slice(1) : []).slice(0, MAX_COLS).map(unpackCell).filter((c) => c.s).map(once) }))
  .filter((r) => r.cells.length);

const TOTAL_WORDS = /\b(?:sub ?-?total|total|gst|hst|pst|rst|qst|tps|tvq|tax(?:es)?|amount due|balance due|freight|shipping)\b/i;
/**
 * On a sheet, a totals label in a cell of its own with its amount in the last one, whatever stands to the left:
 * "01/10/26 | 182.28 | 3.31 | MUST BE MADE WITHIN 30 DAYS. | GST | 8.29". The items end here.
 */
const TOTAL_CELL = /^(?:total goods|sub ?-?total|(?:gst|hst|pst|rst|qst)(?: ?\/ ?(?:gst|hst|pst))?|(?:invoice |grand )?total)\s*:?$/i;
const totalsBeside = (r) => r.y == null && r.cells.length >= 2 && TOTAL_CELL.test(r.cells.at(-2).s) && /^-?\$?[\d,]+(?:\.\d+)?$/.test(r.cells.at(-1).s);

/** Rows as text, one line per row with tabs. A bare number beside "Total" gets its cents ("240" -> "240.00"). */
export function rowsText(rows) {
  return rows.map((r) => {
    const beside = totalsBeside(r), total = beside || (r.cells.some((c) => TOTAL_WORDS.test(c.s) && !/^\d/.test(c.s)) && r.cells.length <= 6);
    return r.cells.map((c, i) => (total && (!beside || i === r.cells.length - 1) && /^-?\$?[\d,]+(?:\.\d+)?$/.test(c.s) ? Number(c.s.replace(/[$,]/g, '')).toFixed(2) : c.s)).join('\t');
  }).join('\n');
}

// ---- numbers ------------------------------------------------------------------------------------

/** "1,189.00" "$62.50/C" "(4.10)" "12.5-" "2 EA" -> { n, unit, decimals } or null when it isn't a number. */
export function readNumber(s) {
  s = String(s ?? '').replace(/\/\s*\)$/, ')'); // "($55.0000/)": a credit priced per nothing
  const m = /^\(?\s*(-)?\s*(?:CA|CAD)?\s*\$?\s*(-)?\s*(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?\s*\)?\s*(-|CR)?\s*(?:\/|per\s+)?\s*([A-Za-z]{1,5}|1000|100)?\.?$/i.exec(String(s ?? '').trim());
  if (!m || (m[3] == null && m[4] == null)) return null;
  const neg = Boolean(m[1] || m[2] || m[5] || /^\(.*\)$/.test(String(s).trim()));
  const n = Number(`${(m[3] || '0').replace(/,/g, '')}.${m[4] || '0'}`);
  return { n: neg ? -n : n, unit: m[6] ? m[6].toUpperCase() : null, decimals: (m[4] || '').length };
}

const PER = { E: 1, EA: 1, EACH: 1, PC: 1, PCS: 1, 1: 1, MT: 1, KM: 1000, KFT: 1000, C: 100, HU: 100, CF: 100, CFT: 100, CM: 100, 100: 100, M: 1000, TH: 1000, MF: 1000, MFT: 1000, 1000: 1000 };
/** How many pieces a price covers, from the "per" column or a price suffix; null when it doesn't say. */
export const perOf = (u) => PER[String(u ?? '').trim().toUpperCase()] ?? null;

/**
 * Work a line out from what was printed. Tries every quantity column and price unit until quantity x
 * price / per is the printed amount; that is `checked`. Otherwise the line is kept with `flags`
 * saying what a person should look at.
 * @param {{ qty?: number|null, shipped?: number|null, ordered?: number|null, backordered?: number|null,
 *   price?: number|null, decimals?: number, per?: number|null, uom?: string|null, discount?: number|null, amount?: number|null }} raw
 */
export function solveLine(raw) {
  const { price = null, decimals = 2, uom = null, discount = null, amount = null } = raw;
  const flags = [];
  const seen = new Set();
  const qtys = [raw.shipped, raw.qty, raw.ordered].filter((q) => q != null && q !== 0 && !seen.has(q) && seen.add(q));
  const u = String(uom || '').toUpperCase();
  // A price unit that is printed is believed first; the arithmetic can still overrule it.
  const hint = raw.per ?? (u === 'C' ? 100 : null);
  const pers = [...new Set([hint, 1, 100, 1000].filter(Boolean))];
  const cents = amount == null ? null : Math.round(amount * 100);
  const ext = (q, per, disc = 1) => (Math.abs(q) * price * disc * 100) / per;
  const slack = (q, per) => Math.max(1, Math.abs(q) * 50 * 10 ** -decimals / per * 1.01);
  if (price != null && cents != null && qtys.length) {
    for (const disc of discount ? [1, 1 - Math.abs(discount) / 100] : [1]) {
      for (const per of pers) {
        for (const q of qtys) {
          if (Math.abs(ext(q, per, disc) - Math.abs(cents)) <= slack(q, per)) {
            return { qty: Math.abs(q) * (cents < 0 || q < 0 ? -1 : 1), price, per, amountCents: q < 0 && cents > 0 ? -cents : cents, checked: true, flags, ...(disc !== 1 ? { discountPct: Math.abs(discount) } : {}) };
          }
        }
      }
    }
  }
  const q0 = qtys[0] ?? null;
  const per = hint || 1;
  // A net price with more decimals than were charged: 10 at 13.01252 is billed as 10 x 13.01.
  if (price != null && cents != null && decimals > 2) {
    const q = qtys.find((n) => Math.round(Math.abs(n) * Math.round(price * 100) / per) === Math.abs(cents));
    if (q != null) return { qty: Math.abs(q) * (cents < 0 || q < 0 ? -1 : 1), price: Math.round(price * 100) / 100, per, amountCents: q < 0 && cents > 0 ? -cents : cents, checked: true, flags };
  }
  // A fee with its price and its amount and no quantity: 0.06 and 1.44 can only be 24 of them.
  if (price > 0 && cents != null && q0 == null && per === 1) {
    const n = Math.abs(cents) / (price * 100), whole = Math.round(n);
    if (whole > 1 && Math.abs(n - whole) < 1e-6) return { qty: cents < 0 ? -whole : whole, price, per, amountCents: cents, checked: true, flags };
  }
  if (cents != null) {
    if (q0 == null) flags.push('qty');
    if (price != null && q0 != null) flags.push('math');
    const qty = Math.abs(q0 ?? 1) * (cents < 0 ? -1 : 1);
    return { qty, price: price ?? Math.abs(cents / 100 / (q0 ?? 1)), per: price == null ? 1 : per, amountCents: cents, checked: false, flags: price == null ? [...flags, 'price'] : flags };
  }
  if (price != null && q0 != null) {
    // No line total printed: work it out, and let the subtotal check it.
    return { qty: q0, price, per, amountCents: Math.round(ext(q0, per) * Math.sign(q0)), checked: false, flags: ['amount'] };
  }
  return null;
}

// ---- the heading row --------------------------------------------------------------------------------

/** Headings that identify a layout: the same supplier's next invoice has the same ones. */
export const signatureOf = (columns) => columns.map((c) => headKey(c.text)).filter(Boolean).sort().join('|').slice(0, 600);

const explode = (cells) => cells.flatMap((c) => (c.parts?.length > 1 ? c.parts.map((p) => ({ ...p })) : [{ s: c.s, x: c.x, x2: c.x2 }]));
const join = (cells) => ({ s: cells.map((c) => c.s).join(' '), x: Math.min(...cells.map((c) => c.x)), x2: Math.max(...cells.map((c) => c.x2)) });

/**
 * Heading pieces -> headings. Some PDFs write every word on its own ("Unit" "Price"), others set two
 * columns so close they look like one ("PRICE PER"): take the split that names the most columns with
 * the fewest pieces left over. Pieces more than `gap` apart are never one heading.
 */
function groupHeadings(parts, gap = 14) {
  const cells = [...parts].sort((a, b) => a.x - b.x).slice(0, 80);
  const best = [{ score: 0, prev: -1 }];
  for (let i = 1; i <= cells.length; i++) {
    for (let k = 1; k <= Math.min(4, i); k++) {
      const g = cells.slice(i - k, i);
      if (g.some((c, j) => j && c.x - g[j - 1].x2 > gap)) break;
      const s = best[i - k].score + (roleOf(join(g).s) ? 10 : -3) - (k > 1 ? 0.5 : 0);
      if (!best[i] || s > best[i].score) best[i] = { score: s, prev: i - k };
    }
  }
  const out = [];
  for (let i = cells.length; i > 0; i = best[i].prev) out.unshift(join(cells.slice(best[i].prev, i)));
  return out;
}

/** Two heading rows stacked ("QTY" over "SHIPPED") as one: pieces that overlap are joined. */
function stack(a, b) {
  const out = explode(a.cells);
  for (const c of explode(b.cells)) {
    const over = out.filter((o) => Math.min(o.x2, c.x2) - Math.max(o.x, c.x) > 0);
    if (over.length > 1) return null;
    if (over.length) Object.assign(over[0], join([over[0], c])); else out.push(c);
  }
  return { parts: out };
}

/** What a heading of several rows holds: the price when it is one of them ("UNIT PRICE / UOM"), else what its last row says. */
function stackedRole(texts) {
  const roles = texts.map(roleOf).filter(Boolean);
  return roles.includes('price') ? 'price' : roles.at(-1) || roleOf(texts.join(' '));
}

/**
 * Headings three to five rows high, often in two languages ("PRIX UNITAIRE/" over "UNIT PRICE /" over "UOM"), as
 * one row. A piece that stands over several columns ("QUANTITY" over ORDERED, SHIPPED and B/O) names none of them.
 */
function stackMany(rows) {
  const over = (a, b) => Math.min(a.x2, b.x2) - Math.max(a.x, b.x) > 0;
  const columns = [];
  for (const row of rows) {
    for (const c of row.cells) {
      if (rows.some((o) => o !== row && o.cells.filter((x) => over(x, c)).length > 1)) continue;
      const hit = columns.filter((k) => over(k, c));
      if (hit.length > 1) return null;
      if (hit.length) { hit[0].texts.push(c.s); hit[0].x = Math.min(hit[0].x, c.x); hit[0].x2 = Math.max(hit[0].x2, c.x2); } else columns.push({ texts: [c.s], x: c.x, x2: c.x2 });
    }
  }
  return { cells: columns.sort((a, b) => a.x - b.x).map((k) => {
    const role = stackedRole(k.texts);
    // "ITEM PART NUMBER / ITEM DESCRIPTION": the number, with its description on the rows under it.
    return { s: k.texts.join(' '), x: k.x, x2: k.x2, hint: role, both: role === 'description' && k.texts.some((s) => roleOf(s) === 'partNo') };
  }) };
}

function columnsOf(row, layouts) {
  // Whole cells first (a sheet, or headings well apart); then the pieces inside them.
  const priced = row.cells?.some((c) => roleOf(c.s) === 'price');
  const pieces = (c) => {
    if (!(c.parts?.length > 1)) return [c];
    const role = roleOf(c.s);
    // "PRICE" and "PER" set close together read as one "price per" heading, and the price would be lost.
    if (role === 'per' && !priced) { const g = [join(c.parts.slice(0, -1)), c.parts.at(-1)]; if (roleOf(g[0].s) === 'price' && roleOf(g[1].s) === 'per') return g; }
    return role ? [c] : groupHeadings(c.parts);
  };
  const whole = row.cells ? row.cells.flatMap(pieces) : groupHeadings(row.parts);
  const columns = whole.map((c) => ({ text: c.s.slice(0, 80), x: c.x, x2: c.x2, role: null, ...(c.hint ? { hint: c.hint } : {}), ...(c.both ? { both: true } : {}) }));
  const signature = signatureOf(columns);
  const saved = layouts?.[signature];
  if (saved?.columns) {
    for (const c of columns) c.role = ROLE_BY_ID[saved.columns[headKey(c.text)]] ? saved.columns[headKey(c.text)] : null;
    return { columns, signature, remembered: true };
  }
  const used = new Map();
  for (const c of columns) {
    const role = c.hint || roleOf(c.text);
    if (!role) continue;
    const before = used.get(role);
    // "Product" beside "Part number" is the description; a second price or total column is the later one.
    if (before && role === 'partNo') { if (/^(?:item|product|material|article)$/.test(headKey(before.text))) { before.role = 'description'; c.role = 'partNo'; used.set('partNo', c); } else c.role = /^(?:item|product|material|article)$/.test(headKey(c.text)) ? 'description' : 'mfrNo'; continue; }
    if (before && role === 'amount') { before.role = null; c.role = role; used.set(role, c); continue; }
    // Two price columns and no total: the right-hand one is the extended price.
    if (before && role === 'price' && !columns.some((x) => roleOf(x.text) === 'amount')) { c.role = 'amount'; used.set('amount', c); continue; }
    if (before) continue;
    c.role = role; used.set(role, c);
  }
  // "Unit" next to a price column and no other unit column is a unit; alone with no price it is the price.
  const by = (r) => columns.find((c) => c.role === r);
  const unit = columns.find((c) => headKey(c.text) === 'unit');
  if (unit && !by('price') && by('amount')) unit.role = 'price';
  return { columns, signature, remembered: false };
}

const usable = (columns) => {
  const has = (r) => columns.some((c) => c.role === r);
  return (has('partNo') || has('description')) && (has('price') || has('amount')) && columns.filter((c) => c.role && c.role !== 'ignore').length >= 3;
};
const score = (columns) => new Set(columns.map((c) => c.role).filter((r) => r && r !== 'ignore')).size;

/**
 * The table's heading row: { index, span, columns, signature, remembered }, or null.
 * `layouts` is { [signature]: { columns: { [headKey]: role } } }.
 */
export function findHeader(rows, layouts = null) {
  let best = null;
  const n = Math.min(rows.length, 400);
  for (let i = 0; i < n; i++) {
    if (rows[i].cells.length < 2) continue;
    const tries = [[rows[i], 1]];
    const below = rows[i + 1];
    if (below && [rows[i], below].every((r) => r.cells.every((c) => !/\d/.test(c.s))) && (below.y == null || below.y - rows[i].y <= 18)) { const s = stack(rows[i], below); if (s) tries.push([s, 2]); }
    for (const [row, span] of tries) {
      const h = columnsOf(row, layouts);
      if (!usable(h.columns)) continue;
      const s = score(h.columns) + (h.remembered ? 100 : 0);
      if (!best || s > best.score) best = { index: i, span, score: s, ...h };
    }
    if (best && i - best.index > 60) break;
  }
  // Headings of three rows and more, only when they say more than one or two rows did.
  const words = (r) => r.cells.every((c) => !/\d/.test(c.s));
  for (let i = 0; i < n; i++) {
    if (best && i - best.index > 60) break;
    if (rows[i].cells.length < 2 || rows[i].y == null) continue;
    for (let span = 2; span <= 5 && rows[i + span - 1] && words(rows[i + span - 1]) && words(rows[i]); span++) {
      const gap = rows[i + span - 1].y - rows[i + span - 2].y;
      if (!(gap > 0 && gap <= 18)) break;
      const row = span > 2 ? stackMany(rows.slice(i, i + span)) : null;
      if (!row) continue;
      const h = columnsOf(row, layouts), s = score(h.columns) + (h.remembered ? 100 : 0);
      // The table's own headings are the first ones: page 2 often words them a little differently.
      const lead = !best ? 0 : i >= best.index + best.span ? 2 : i + span <= best.index ? -1 : 1;
      if (usable(h.columns) && (!best || s >= best.score + lead)) best = { index: i, span, score: s, ...h };
    }
  }
  return best;
}

/** Rows that could be headings nobody could read, for the "which column is which?" screen: the likeliest first. */
export function headerCandidates(rows, max = 5) {
  return rows.slice(0, 200).map((r, index) => ({ index, r }))
    .filter(({ r }) => r.cells.length >= 3 && r.cells.filter((c) => /[a-z]/i.test(c.s) && !/\d{3,}/.test(c.s) && c.s.length <= 30).length >= Math.ceil(r.cells.length * 0.8))
    .map(({ index, r }) => ({ index, columns: r.cells.map((c) => ({ text: c.s.slice(0, 80), role: roleOf(c.s) })), n: r.cells.filter((c) => roleOf(c.s)).length }))
    .sort((a, b) => b.n - a.n || b.columns.length - a.columns.length).slice(0, max);
}

// ---- the table -----------------------------------------------------------------------------------

/** Which column a cell belongs to: overlap first, then the nearest edge or centre. */
function columnFor(cell, columns) {
  const numeric = readNumber(cell.s) != null;
  let best = null;
  for (const c of columns) {
    if (isNum(c.role) && !numeric) continue;
    if ((c.role === 'per' || c.role === 'uom') && /\d\.\d/.test(cell.s)) continue; // "970.42 C" reaching under PER is still the price
    const overlap = Math.min(cell.x2, c.x2) - Math.max(cell.x, c.x);
    if (c.role === 'lineNo' && overlap <= 0 && !/^(?:LN?)?\d{1,6}\.?$/i.test(cell.s)) continue; // a short part number beside it is not a line number
    const edge = Math.min(Math.abs(cell.x - c.x), Math.abs(cell.x2 - c.x2), Math.abs((cell.x + cell.x2) / 2 - (c.x + c.x2) / 2));
    const d = overlap > 0 ? edge * 0.25 : edge + 4;
    if (!best || d < best.d) best = { c, d, overlap };
  }
  return best && (best.overlap > 0 || best.d < 90) ? best.c : null;
}

const PARTISH = /^[A-Z0-9][A-Z0-9\-/.#_+*]{2,39}$/i;
const UNIT = /^(?:k|km|ea|e|each|pc|pcs|ft|feet|m|mtr|c|cft|mft|bx|box|pkg|pk|pack|rl|roll|cs|case|set|pr|pair|lot|kit|lb|lbs|kg|bag|spl|spool|reel|cn|ctn|dz|hr|lf|ml|l|gal|coil|cl|len|lg|st|jar|tub|can|btl|tube|card|cd)$/i;
const STOP = /^\s*(?:sub ?-?total|merchandise total|total\b|invoice total|gst|hst|pst|rst|qst|tps|tvq|sales tax|total tax|amount due|balance due|thank you|terms\b|remit\b|montant\b)/i;
/** Under an item: nothing ("--"), or where it was in stock. */
const FILLER = /^(?:-{2,}|(?:US )?STOCK(?: [A-Z]{3,}){0,2}(?: \d+-\d+ DAYS?)?)$/i;
/** Under an item: a message to the customer. The description is over. */
const NOTICE = /\bpost(?:al)? strike\b|^arrangements to get invoices|^electronically & drop off|^remittance address|^non-? ?(?:cancell?able|returnable)|^to credit\b|^reason\b|^special instruction/i;
const CODE = /^[A-Z]{2,4} \d{3,6}$/; // "BLK 7510": a maker and its number

/**
 * A cell that holds two columns' values because they sit close together ("300 300", "24 EA"): split
 * where a number or a unit lands under a different heading. Words under a description stay whole.
 */
function splitCell(cell, header) {
  if (!(cell.parts?.length > 1)) return [cell];
  const out = [];
  for (const p of cell.parts) {
    const col = columnFor(p, header.columns);
    const short = col && (isNum(col.role) || col.role === 'uom' || col.role === 'per') && (readNumber(p.s) != null || UNIT.test(p.s) || perOf(p.s) != null);
    const cur = out[out.length - 1];
    if (cur?.short && !cur.unit && isNum(cur.col?.role) && UNIT.test(p.s) && readNumber(cur.s) && !readNumber(cur.s).unit && !header.columns.some((c) => c.role === 'uom')) { Object.assign(cur, join([cur, p]), { unit: true }); continue; }
    if (cur && !(short && cur.col !== col) && !(cur.short && cur.col !== col)) { Object.assign(cur, join([cur, p])); continue; }
    out.push({ ...p, col, short });
  }
  return out;
}

function lineFromRow(row, header) {
  const got = {};
  for (const cell of row.cells.flatMap((c) => splitCell(c, header))) {
    const c = columnFor(cell, header.columns);
    if (!c || !c.role || c.role === 'ignore') continue;
    got[c.role] = got[c.role] ? `${got[c.role]} ${cell.s}` : cell.s;
  }
  return got;
}

/** Where the description starts on an item's row, for the lines that wrap under it. */
function descriptionX(row, header) {
  const c = row.y == null ? null : row.cells.find((o) => columnFor(o, header.columns)?.role === 'description');
  return c ? c.x : null;
}

/**
 * "6 IPX" in the quantity column, "AB12" in the next: a maker's letters stand between the quantity and the
 * catalogue number, and the description is on the row under them. Is this table laid out that way?
 */
const MAKER = /^(-?[\d,.]+)\s+([A-Z&][A-Z0-9&]{1,3})$/;
const makerCell = (row, header) => { const c = row.cells.find((o) => ['ordered', 'qty', 'shipped'].includes(columnFor(o, header.columns)?.role)); return c && MAKER.test(c.s) ? c : null; };
/** "2 | IDI | 40-120": the maker's letters in a cell of their own, in front of the number. */
const lettersApart = (row, header) => /^[A-Z&][A-Z0-9&]{1,3}$/.test(row.cells[1]?.s || '') && !UNIT.test(row.cells[1].s) && PARTISH.test(row.cells[2]?.s || '') && /\d/.test(row.cells[2].s)
  && row.cells.slice(1, 3).every((c) => columnFor(c, header.columns)?.role === 'description');
function hasMakers(rows, header) {
  if (header.columns.some((c) => c.role === 'partNo') || !header.columns.some((c) => c.role === 'description')) return false;
  let makers = 0, units = 0;
  for (const row of rows.slice(header.index + header.span)) {
    if (row.y == null || row.cells.length < 4) continue;
    const c = makerCell(row, header);
    if (!c && lettersApart(row, header)) makers++;
    if (c) { if (UNIT.test(MAKER.exec(c.s)[2])) units++; else makers++; }
  }
  return makers > units;
}

/** One row's cells by role -> a line, a wrapped description, or null. */
export function lineFromCells(got) {
  const num = (r) => (got[r] == null ? null : readNumber(got[r]));
  const [qty, shipped, ordered, backordered, price, amount, discount] = ['qty', 'shipped', 'ordered', 'backordered', 'price', 'amount', 'discount'].map(num);
  let uom = got.uom && UNIT.test(got.uom.trim()) ? got.uom.trim().toUpperCase() : null;
  for (const q of [shipped, qty, ordered]) if (!uom && q?.unit && UNIT.test(q.unit)) uom = q.unit;
  if (uom === 'K') uom = 'KG'; // "4.49 K": cut off by a narrow column
  const priced = String(got.per || price?.unit || '').trim().toUpperCase();
  if (!uom && /^(?:KM|MT)$/.test(priced)) uom = 'M'; // priced per kilometre or metre: the quantity is metres
  if (!uom && /^(?:MF|MFT|KFT)$/.test(priced)) uom = 'FT'; // per thousand feet
  const per = perOf(got.per) ?? (price?.unit ? perOf(price.unit) : null);
  let partNo = got.partNo ? cut(got.partNo, 80) : null;
  let description = cut(got.description, 300);
  // "EA SCLB3110 SLOT CLEANING BRUSH": the unit stands in front of the words.
  const lead = !partNo && !uom ? /^(ea|ft|pc|pcs|bx|box|rl|roll|pk|pkg|kg|set)\s+(\S.*)$/i.exec(description) : null;
  if (lead) { uom = lead[1].toUpperCase(); description = lead[2]; }
  // Part number and description that ran together, in either column.
  if (partNo && /\s/.test(partNo) && !got.whole) {
    const [first, ...rest] = partNo.split(' ');
    if (PARTISH.test(first) && /\d/.test(first) && !description) { partNo = first; description = rest.join(' '); }
  } else if (!partNo && description) {
    const [first, ...rest] = description.split(' ');
    if (rest.length && PARTISH.test(first) && /\d/.test(first) && /[-A-Z]/i.test(first) && first.length >= 4) { partNo = first; description = rest.join(' '); }
  }
  if (!partNo && !description) return null;
  if (!amount && !price) return null;
  const nothingShipped = (shipped && shipped.n === 0) || (amount && amount.n === 0 && !(shipped?.n || qty?.n));
  if (nothingShipped) return { backorder: true, partNo, description, qty: 0, ordered: ordered?.n ?? null, backordered: backordered?.n ?? null };
  const s = solveLine({
    qty: qty?.n, shipped: shipped?.n, ordered: ordered?.n, backordered: backordered?.n, price: price?.n ?? null, decimals: Math.max(2, price?.decimals ?? 2),
    per, uom, discount: discount?.n ?? null, amount: amount?.n ?? null,
  });
  if (!s || !s.amountCents && !s.price) return null;
  // One "Unit" column that says what the price is for ("KM", "C"), not what was counted: metres, or pieces.
  if (uom === 'KM' && s.per === 1000) uom = 'M';
  else if (uom === 'C' && s.per === 100) uom = 'EA';
  else if (uom === 'E') uom = 'EA';
  return {
    qty: s.qty, uom, partNo: partNo ? partNo.slice(0, 40) : null, description: description || partNo, unitCents: s.qty ? Math.round(s.amountCents / s.qty) : s.amountCents, amountCents: s.amountCents,
    price: s.price, per: s.per, checked: s.checked, flags: s.flags,
    ...(s.discountPct ? { discountPct: s.discountPct } : {}),
    ...(got.mfrNo ? { mfrNo: cut(got.mfrNo, 60) } : {}), ...(got.upc ? { upc: cut(got.upc, 40).replace(/\D/g, '').slice(0, 20) } : {}),
    ...(backordered?.n ? { backordered: backordered.n } : {}), ...(got.job ? { job: cut(got.job, 80) } : {}), ...(got.po ? { po: cut(got.po, 80) } : {}),
    ...(got.date ? { date: cut(got.date, 40) } : {}), ...(got.invoiceNumber ? { invoiceNumber: cut(got.invoiceNumber, 40) } : {}), ...(got.supplier ? { supplier: cut(got.supplier, 100) } : {}),
  };
}

/** The item table: { header, signature, lines, backorders, skipped }, or null when no heading row was found. */
export function readTable(rows, layouts = null, { maxLines = MAX_LINES } = {}) {
  const header = findHeader(rows, layouts);
  if (!header) return null;
  const headText = new Set(header.columns.map((c) => headKey(c.text)));
  const out = { header: { index: header.index, span: header.span, columns: header.columns.map(({ text, role }) => ({ text, role })), remembered: header.remembered }, signature: header.signature, lines: [], at: [], backorders: [], charges: [], skipped: 0, nothing: 0, more: 0, used: new Set() };
  for (let i = 0; i < header.span; i++) out.used.add(header.index + i);
  for (let i = 0; i < header.span; i++) if (header.span > 2) for (const c of rows[header.index + i].cells) headText.add(headKey(c.s));
  const makers = hasMakers(rows, header), both = !header.columns.some((c) => c.role === 'partNo') && header.columns.some((c) => c.both && c.role === 'description');
  // The part number on the item's row and its description under it: how far left and right that may stand.
  const stacked = makers || both;
  let from = 0, to = 0;
  let last = null, lastX = null;
  let done = false;
  for (let at = header.index + header.span; at < rows.length; at++) {
    const row = rows[at];
    const text = row.cells.map((c) => c.s).join(' ');
    // The same headings again at the top of page 2: the table goes on.
    if (row.cells.filter((c) => headText.has(headKey(c.s))).length >= Math.max(2, Math.ceil(row.cells.length * 0.6))) { done = false; last = null; out.used.add(at); continue; }
    if (done) continue;
    if (totalsBeside(row)) { if (out.lines.length) done = true; last = null; continue; }
    if (stacked && last && row.cells.length <= 2 && !row.cells.slice(1).some((c) => /\d\.\d\d\b/.test(c.s)) && row.cells[0].x >= from && row.cells[0].x <= to && !(STOP.test(text) && /\d\.\d\d\b/.test(text))) {
      out.used.add(at);
      if (FILLER.test(text)) continue;
      if (/^\*{5,}/.test(text)) { last = null; continue; } // a box of stars: "do not break apart"
      const bare = last.description === last.partNo || !last.description;
      if (NOTICE.test(text) || (/^"/.test(text) && !bare)) { last = null; continue; } // a long specification in quotes says it all again
      // The maker's own number, before the words: "51020304" under an order's item number.
      if (both && bare && !last.mfrNo && ((PARTISH.test(text) && /\d/.test(text)) || CODE.test(text))) { if (text !== last.partNo) last.mfrNo = text.slice(0, 60); continue; }
      last.description = cut(bare ? text : `${last.description} ${text}`, 300);
      continue;
    }
    // "Product total: 1,301.04" with the courier and the back-orders after it: not a line, and not the end.
    if (row.cells.length <= 3 && /^\s*(?:product|taxable|material|parts|merchandise)\s+total\b/i.test(text)) { last = null; continue; }
    // A courier, duty or freight beside its amount, with no quantity: a charge, not a part.
    const charge = row.cells.length <= 3 && !/^\s*\d/.test(text) ? chargeLine(row.cells.map((c) => c.s).join('\t')) : null;
    if (charge && !row.cells.some((c) => ['qty', 'shipped', 'ordered', 'price', 'partNo'].includes(columnFor(c, header.columns)?.role) && readNumber(c.s))) { last = null; continue; }
    // "Today's Copper factor: $15.65": a note with a figure in it.
    if (row.cells.length <= 3 && row.cells.every((c) => /^[A-Za-z][^:]{2,40}:\s*\$?[\d.,]+%?$/.test(c.s))) { last = null; continue; }
    if (STOP.test(text) && row.cells.length <= 6 && !PARTISH.test(row.cells[0].s.replace(/total.*/i, ''))) { if (out.lines.length && !/^\s*total\s+(?:this\s+)?page/i.test(text)) done = true; last = null; continue; }
    const maker = makers ? makerCell(row, header) : null;
    const [, count, letters] = maker ? MAKER.exec(maker.s) : [];
    const got = lineFromRow(maker ? { ...row, cells: row.cells.map((c) => (c === maker ? { s: count, x: c.x, x2: c.x } : c)) } : row, header);
    // "1 | IDI | 40-120": the maker's letters in a cell of their own already stand in front of the number.
    const apart = makers && !maker && /^[A-Z&]{2,4}$/.test(row.cells[1]?.s || '') && got.description?.startsWith(`${row.cells[1].s} `);
    if (stacked && got.description && (maker || apart || both)) Object.assign(got, { partNo: [letters, got.description].filter(Boolean).join(' '), description: '', whole: Boolean(maker || apart) });
    const line = lineFromCells(got);
    if (line && stacked) { from = row.cells[0].x - 2; to = (row.cells.find((c) => c !== maker && columnFor(c, header.columns)?.role === 'description')?.x ?? from) + 12; }
    if (line) out.used.add(at);
    if (line?.backorder) { out.nothing++; const b = { partNo: line.partNo, description: line.description, ordered: line.ordered, backordered: line.backordered }; if (out.backorders.length < 100) out.backorders.push(b); last = stacked ? b : null; continue; }
    if (line) {
      if (out.lines.length < maxLines) { out.lines.push(line); out.at.push(at); } else out.more++;
      last = line;
      lastX = descriptionX(row, header);
      continue;
    }
    // "EWS Part ID: W18.0HGPMR6" printed under the description.
    const under = last && row.cells.length === 1 && lastX != null && Math.abs(row.cells[0].x - lastX) <= 4 && !/\$\s?\d/.test(text);
    const id = last && row.cells.length <= 2 ? /(?:^|\s)(?:part|item|product|catalog(?:ue)?|cat|stock|sku|model|mfr|mfg)\s*(?:id|#|no\.?|num(?:ber)?|code)?\s*[#:]\s*:?\s*([A-Z0-9][A-Z0-9\-/.#_+*]{2,39})$/i.exec(text) : null;
    if (id) { if (!last.partNo) last.partNo = id[1]; else if (!last.mfrNo && last.partNo !== id[1]) last.mfrNo = id[1]; out.used.add(at); continue; }
    // "NO DU CLIENT: --" under an item is about the order, not the part.
    if (last && row.cells.length === 1 && labelOf(/^([^:]{2,40}):/.exec(text)?.[1])) continue;
    // Only words under the description: it wrapped onto this row.
    const wrapped = row.cells.length <= 2 && row.cells.every((c) => readNumber(c.s) == null && ['description', 'partNo', 'mfrNo'].includes(columnFor(c, header.columns)?.role));
    // Straight under the description, "250W" or "Inputs: 4 DC" is still the description.
    if (last && text.length <= 120 && (under || (wrapped && !/:/.test(text)))) {
      out.used.add(at);
      const words = row.cells.length === 2 && /^(?:L|LN)?\d{1,3}$/i.test(row.cells[0].s) ? row.cells[1].s : text; // "L06" beside it is the supplier's line number
      // A part number stood alone on the row above ("Part ID" over "Description" in one column).
      if (!last.partNo && PARTISH.test(last.description) && /\d/.test(last.description)) { last.partNo = last.description.slice(0, 40); last.description = cut(words, 300); }
      else if (last.partNo && last.description === last.partNo) last.description = cut(words, 300);
      else last.description = cut(`${last.description} ${words}`, 300);
    } else { last = null; if (row.cells.length >= 3) out.skipped++; }
  }
  return out;
}

// ---- one document ----------------------------------------------------------------------------------

/** How well a set of lines explains the printed subtotal and itself. */
function linesScore(lines, subtotalCents) {
  if (!lines.length) return 0;
  const sum = lines.reduce((s, l) => s + l.amountCents, 0);
  return (subtotalCents != null && Math.abs(sum - subtotalCents) <= 2 ? 100 : 0) + (lines.filter((l) => l.checked).length / lines.length) * 20 + Math.min(lines.length, 50) / 10;
}

/** A deposit on the reel or drum a cable came on: money that comes back, not a part. */
const REEL = /\b(?:reel|drum|spool)s?\s+(?:deposit|charge)s?\b|^reel ?\/ ?cut$/i;
/**
 * "TOURETS - REEL CHARGES $250.00" after the sales total, with the same reels among the items: one charge, not
 * bought twice. Takes them out of `lines` when they are what the charge says; true when it did.
 */
function reelsToCharge(lines, charges) {
  const reel = charges.filter((c) => /\breel\b/i.test(c.label)).reduce((s, c) => s + c.cents, 0);
  const own = lines.filter((l) => REEL.test(l.description));
  if (!reel || !own.length || Math.abs(own.reduce((s, l) => s + l.amountCents, 0) - reel) > 2) return false;
  for (const l of own) lines.splice(lines.indexOf(l), 1);
  return true;
}

/**
 * Text and table of one document -> one reading, the shape parseSupplierText returns plus
 * `layout` (the headings found), `readBy` ('table' | 'text') and `backorders`.
 * Columns a person picked win, unless the reader does better by itself: then `layout.refused` is their signature.
 */
export function readDocument({ layouts = null, ...o } = {}) {
  const picked = readOnce({ ...o, layouts });
  if (!picked.layout?.remembered) return picked;
  const own = readOnce({ ...o, layouts: null });
  return own.layout && readsBetter(own, picked) ? { ...own, layout: { ...own.layout, refused: picked.layout.signature } } : picked;
}

/** Does `a` read the page better than `b`? Only when `a` adds up, and `b` doesn't or leaves out what the parts are. */
function readsBetter(a, b) {
  const sure = (d) => d.lines.length > 0 && d.addsUp && d.lines.every((l) => l.checked);
  if (!sure(a)) return false;
  if (!sure(b)) return true;
  const parts = (d) => d.lines.filter((l) => l.partNo).length, said = (d) => d.lines.filter((l) => l.description && l.description !== l.partNo).length;
  return a.lines.length >= b.lines.length && parts(a) >= parts(b) && said(a) > said(b);
}

function readOnce({ text = '', rows = null, layouts = null, hints = {} } = {}) {
  let doc = parseSupplierText(text || (rows ? rowsText(rows) : ''), hints);
  doc.readBy = 'text';
  const t = rows && rows.length ? readTable(rows, layouts) : null;
  if (t?.lines.length) {
    // The totals are looked for in what the table left over, so "GST 200 20.00 4,000.00" on an item line is never the tax.
    const rest = parseSupplierText(rowsText(rows.filter((_, i) => !t.used.has(i))), hints);
    const was = doc;
    doc = { ...was, subtotals: rest.subtotals, totals: rest.totals, subtotalCents: rest.subtotalCents, taxes: rest.taxes, taxTotalCents: rest.taxTotalCents, totalCents: rest.totalCents ?? null, charges: rest.charges, warnings: rest.warnings, paid: rest.paid, paidWith: rest.paidWith };
    for (const k of ['po', 'jobRef', 'number', 'orderNumber', 'account', 'branch', 'date', 'time']) if (rest[k]) doc[k] = rest[k];
    if (doc.totalCents == null && was.totalCents != null && was.addsUp) doc = was;
  }
  if (t) {
    doc.layout = { signature: t.signature, columns: t.header.columns, remembered: t.header.remembered };
    doc.backorders = t.backorders;
    if (reelsToCharge(t.lines, doc.charges) && !t.lines.length) { doc.lines = []; doc.readBy = 'table'; }
    const printed = doc.subtotalCents ?? (doc.totalCents != null ? doc.totalCents - doc.taxes.reduce((s, x) => s + x.cents, 0) : null);
    const own = linesScore(t.lines, printed);
    // Lines from the table that make the subtotal are right, whatever the plain text says.
    if (t.lines.length && (t.header.remembered || own >= 100 || own >= linesScore(doc.lines, printed))) {
      doc.lines = t.lines;
      doc.readBy = 'table';
      if (t.more) doc.warnings.push(`Only the first ${MAX_LINES} lines were read; ${t.more} more are on the invoice.`);
    }
  }
  if (rows?.length) aroundTable(doc, rows, t, hints);
  doc.warnings = doc.warnings.filter((w) => !/add up|No total/.test(w));
  checkTotals(doc);
  return doc;
}

/** What stands around the table, by its place on the page (invoice-fields.js), over what the plain text said. */
function aroundTable(doc, rows, t, hints) {
  const top = t ? t.header.index : rows.length, sheet = !rows.some((r) => r.y != null);
  const g = gridFields(rows, { to: t ? top : Math.min(rows.length, 60) });
  if (t && !g.number) { const below = gridFields(rows, { from: top + t.header.span }); if (below.number?.rank >= 2) g.number = below.number; }
  // Some print the terms under the items, beside the totals.
  if (t && !g.terms) { const below = gridFields(rows, { from: top + t.header.span }); if (/\bnet(?:\b|\d)/i.test(below.terms?.value || '')) g.terms = below.terms; }
  // The strip above the table is surer than a loose match in the text; a bare "Date" or "No." only fills a gap.
  const over = (field, min) => { const f = g[field]; if (f && (f.rank >= min || !doc[field])) doc[field] = f.value; };
  over('number', 1); over('orderNumber', 2); over('account', 3);
  if (g.po) doc.po = g.po.value; else if (doc.po && /^(?:visa|m\/?c|master ?card|amex|debit|cash|cod|cheque|verbal)$/i.test(doc.po)) doc.po = null;
  if (g.terms) doc.terms = g.terms.value;
  // A list with its own column for the invoice number, the date or the supplier: the same on every row, so it is this invoice's.
  const column = (k) => { const v = t?.lines.length ? t.lines[0][k] : null; return v && t.lines.every((l) => l[k] === v) ? v : null; };
  if (column('invoiceNumber')) doc.number = column('invoiceNumber');
  if (column('po')) doc.po = column('po');
  // "7/25/2023 10591057 Isaiah-7/25/2023": three columns read as one value.
  for (const k of ['number', 'orderNumber']) if (doc[k] && /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(doc[k])) doc[k] = null;
  const settle = { order: dateOrder(rows), made: hints.sentAt || hints.made || null };
  if (g.date) {
    const d = settleDate(g.date.value, settle);
    if (d.date) { doc.date = d.date; doc.dateOr = d.other; }
  }
  if (column('date') && parseDate(column('date'))) { const d = settleDate(column('date'), settle); doc.date = d.date; doc.dateOr = d.other; }
  if (g.dueDate) { const d = settleDate(g.dueDate.value, settle); if (d.date && (!doc.date || d.date >= doc.date)) doc.dueDate = d.date; }
  // Who sent it: never the name in the bill-to or ship-to block.
  if (doc.supplier?.by !== 'domain') {
    const sender = senderRows(rows), notTable = sender.filter((_, i) => !t?.used.has(i));
    doc.supplier = detectSupplier({ fromName: hints.fromName, text: plainText(sender.slice(0, top)) }) || detectSupplier({ text: plainText(notTable) });
    if (column('supplier')) doc.supplier = detectSupplier({ text: column('supplier') }) || { key: null, name: column('supplier'), by: 'letterhead' };
    if (!doc.supplier) { const name = letterhead(rows, { own: hints.own || [], until: sheet ? Math.min(top, 8) : top }); if (name) doc.supplier = { key: null, name, by: 'letterhead' }; }
  }
  // An empty PO box: what stood nearest was the supplier's own name.
  if (doc.po && doc.supplier?.key && !/\d/.test(doc.po) && detectSupplier({ text: doc.po })?.key === doc.supplier.key) doc.po = null;
  const cur = currencyOf(rows);
  if (cur) doc.currency = cur;
  doc.docType = doc.credit ? 'invoice' : docTypeOf(rows);
  // On a confirmation, "Your order # 123456" is the supplier's number for it, not the customer's PO.
  if (doc.docType === 'order' && doc.po && doc.po === doc.orderNumber) doc.po = null;
  // A supplier's spreadsheet often has the lines and no total: work it out when every line holds.
  if (sheet && doc.totalCents == null && doc.lines.length && doc.lines.every((l) => l.checked)) {
    doc.totalCents = doc.lines.reduce((s, l) => s + l.amountCents, 0) + doc.taxes.reduce((s, x) => s + x.cents, 0) + doc.charges.reduce((s, c) => s + c.cents, 0);
    doc.totalWorkedOut = true;
  }
}

/**
 * A spreadsheet that lists many purchases (a date or an invoice number on every row) rather than being
 * one invoice: { columns, rows: [line + date/supplier/invoiceNumber] }, or null.
 */
export function readPurchaseList(rows, layouts = null, { maxLines = MAX_ROWS } = {}) {
  const t = readTable(rows, layouts, { maxLines });
  if (!t) return null;
  const has = (r) => t.header.columns.some((c) => c.role === r);
  if (!has('date') && !has('invoiceNumber')) return null;
  return { signature: t.signature, columns: t.header.columns, remembered: t.header.remembered, headerIndex: t.header.index, headerSpan: t.header.span, rows: t.lines, at: t.at, used: t.used, skipped: t.skipped, nothing: t.nothing };
}
