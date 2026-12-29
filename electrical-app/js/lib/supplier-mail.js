// Supplier invoices by email (docs/office/supplier-email.md). A wholesaler (EECOL, Nedco,
// Guillevin...) emails an order confirmation or invoice to the company's own Fishtape address; the
// server reads the text (body, HTML and PDF), and this file turns that text into a bill, finds the
// job the PO names and the Automatic day supplier stop the purchase was made at. Pure: no DOM, no
// network, no clock of its own. The server (services/supplier-mail.js) and the tests use it.
//
//   parseSupplierText(text, hints)      one text -> { supplier, branch, po, jobRef, number, orderNumber,
//                                       date, time, lines, subtotalCents, taxes, totalCents, paid, credit }
//   parseSupplierEmail(email)           every text of one email (PDF, HTML, body) -> the best reading
//   matchVendor(parsed, vendors, o)     the company's supplier record(s) for it
//   matchJob(parsed, { jobs, clients }) the job the PO names: { jobId, confident, score, reason, candidates }
//   billFromEmail(parsed, o)            the bill record (billable material on the job)
//   matchSupplierStops(entries, o)      the Automatic day stop (and its drives) the purchase was made on
//
// Email content is untrusted: everything here is plain text in and plain data out, every string
// is cut to a length, and nothing is evaluated.

const MAX_TEXT = 400_000;
export const MAX_LINES = 200;

// ---- known wholesalers ------------------------------------------------------------------------

/** Canadian electrical wholesalers whose emails we recognise. `words` are matched as whole words. */
export const SUPPLIERS = Object.freeze([
  { key: 'eecol', name: 'EECOL Electric', domains: ['eecol.com'], words: ['eecol'] },
  { key: 'anixter', name: 'Anixter', domains: ['anixter.com'], words: ['anixter'] },
  // No confirmed email domain: recognised by name only, so its emails always wait for a person.
  { key: 'cobbes', name: "Cobbe's", domains: [], words: ["cobbe's", 'cobbes'] },
  { key: 'nedco', name: 'Nedco', domains: ['nedco.ca', 'nedco.com'], words: ['nedco'] },
  { key: 'guillevin', name: 'Guillevin', domains: ['guillevin.com'], words: ['guillevin'] },
  { key: 'westburne', name: 'Westburne', domains: ['westburne.ca'], words: ['westburne'] },
  { key: 'gescan', name: 'Gescan', domains: ['gescan.com'], words: ['gescan'] },
  { key: 'wesco', name: 'Wesco', domains: ['wesco.ca', 'wesco.com'], words: ['wesco'] },
  { key: 'rexel', name: 'Rexel', domains: ['rexel.ca'], words: ['rexel'] },
  { key: 'ced', name: 'CED', domains: ['ced.ca', 'cedcanada.com'], words: ['consolidated electrical distributors'] },
  { key: 'franklin', name: 'Franklin Empire', domains: ['franklinempire.com'], words: ['franklin empire'] },
  { key: 'automationdirect', name: 'AutomationDirect', domains: ['automationdirect.com'], words: ['automationdirect', 'automationdirect.com'] },
  { key: 'electrowind', name: 'Electro-Wind Supply', domains: ['electro-wind.com'], words: ['electro-wind', 'electrowind'] },
]);

/** Free mail domains: a vendor's address there says nothing about who the sender is. */
const FREE_MAIL = new Set(['gmail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'yahoo.ca', 'icloud.com', 'me.com', 'shaw.ca', 'telus.net', 'sympatico.ca', 'rogers.com', 'bell.net', 'aol.com', 'protonmail.com', 'proton.me']);

export const domainOf = (addr) => {
  const m = /@([a-z0-9.-]+)\s*>?\s*$/i.exec(String(addr || '').trim());
  return m ? m[1].toLowerCase().replace(/\.$/, '') : '';
};
/** Does `domain` equal `base` or sit under it (orders.eecol.com under eecol.com)? */
const underDomain = (domain, base) => Boolean(domain && base) && (domain === base || domain.endsWith(`.${base}`));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, w) => new RegExp(`(?<![a-z0-9])${escapeRe(w)}(?![a-z0-9])`, 'i').test(text);

/** The wholesaler an email is from: its sender's domain first, then its name in the text. */
export function detectSupplier({ from = '', fromName = '', text = '' } = {}) {
  const d = domainOf(from);
  for (const s of SUPPLIERS) if (s.domains.some((b) => underDomain(d, b))) return { key: s.key, name: s.name, by: 'domain' };
  const head = `${fromName}\n${String(text).slice(0, 4000)}`;
  for (const s of SUPPLIERS) if (s.words.some((w) => hasWord(head, w))) return { key: s.key, name: s.name, by: 'text' };
  // A forwarded message carries the supplier's address in its quoted header.
  for (const m of String(text).slice(0, 20000).matchAll(/[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/gi)) {
    const s = SUPPLIERS.find((x) => x.domains.some((b) => underDomain(m[1].toLowerCase(), b)));
    if (s) return { key: s.key, name: s.name, by: 'forwarded' };
  }
  return null;
}

// ---- money, dates, text -----------------------------------------------------------------------

/** "1,234.56" "$12.45" "(3.10)" "62.50-" "5.00 CR" -> cents (negative for a credit), or null. */
export function parseMoney(s) {
  const t = String(s ?? '').trim();
  const m = /^(-)?\(?\s*(-)?\s*(?:CA)?\$?\s*(-)?(\d{1,3}(?:,\d{3})+|\d+)?\.(\d{2,4})\s*\)?\s*(-|CR)?$/i.exec(t);
  if (!m) return null;
  const neg = Boolean(m[1] || m[2] || m[3] || m[6] || /^\(.*\)$/.test(t));
  const whole = Number((m[4] || '0').replace(/,/g, ''));
  const frac = Number(`0.${m[5]}`);
  const cents = Math.round((whole + frac) * 100);
  return neg ? -cents : cents;
}

/** A price with up to 4 decimals as a number of dollars ("1,189.00" -> 1189, "0.4975" -> 0.4975). */
function parsePrice(s) {
  const m = /^\$?(\d{1,3}(?:,\d{3})+|\d+)?\.(\d{2,4})$/.exec(String(s || '').trim());
  if (!m) return null;
  return Number(`${(m[1] || '0').replace(/,/g, '')}.${m[2]}`);
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  janv: 1, fevr: 2, fev: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, déc: 12 };
/** "august", "sept.", "décembre" -> 8, 9, 12. */
const monthOf = (w) => MONTHS[w] || MONTHS[w.slice(0, 4)] || MONTHS[w.slice(0, 3)] || null;
const pad = (n) => String(n).padStart(2, '0');
const validYmd = (y, m, d) => y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymd = (y, m, d) => (validYmd(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null);
const fullYear = (y) => (y < 100 ? 2000 + y : y);

/**
 * A date in a supplier document -> 'YYYY-MM-DD', or null. 11/27/2026, 27/11/2026, 2026-11-27,
 * Nov 27, 2026, 27-Nov-26. A numeric date that reads both ways is taken the way that lands nearer
 * `near` (the email's own date), else month first.
 */
export function parseDate(s, { near = null } = {}) {
  const t = String(s || '').trim().toLowerCase();
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?!\d)/.exec(t);
  if (m) {
    const a = +m[1], b = +m[2], y = fullYear(+m[3]);
    const mdy = ymd(y, a, b), dmy = ymd(y, b, a);
    if (mdy && dmy && mdy !== dmy && near) {
      const n = Date.parse(String(near).slice(0, 10));
      if (Number.isFinite(n)) return Math.abs(Date.parse(dmy) - n) < Math.abs(Date.parse(mdy) - n) ? dmy : mdy;
    }
    return mdy || dmy;
  }
  m = /(?<![a-zéû])([a-zéû]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})/.exec(t);
  if (m && monthOf(m[1])) return ymd(fullYear(+m[3]), monthOf(m[1]), +m[2]);
  m = /(\d{1,2})[-\s]([a-zéû]{3,9})\.?[-\s,]+(\d{2,4})/.exec(t);
  if (m && monthOf(m[2])) return ymd(fullYear(+m[3]), monthOf(m[2]), +m[1]);
  return null;
}

/** A time of day -> 'HH:MM' (24 h), or null. "10:42 AM", "14:05", "2:05:33 pm". */
export function parseTime(s) {
  const m = /(?<![\d:])(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?(?![\d:])/i.exec(String(s || ''));
  if (!m) return null;
  let h = +m[1];
  const min = +m[2];
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return h <= 23 && min <= 59 ? `${pad(h)}:${pad(min)}` : null;
}

/** Plain text, one line per line, no control characters, tabs kept (they separate table cells). */
export function cleanText(s) {
  return String(s || '').slice(0, MAX_TEXT)
    .replace(/\r\n?/g, '\n').replace(/[   ]/g, ' ')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ')
    .split('\n').map((l) => l.replace(/[ ]+$/g, '')).join('\n');
}

/** Lower case, no accents, letters and digits only, single spaces. */
export function norm(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

// ---- labelled fields ----------------------------------------------------------------------------

const NUM = '(?:#|no\\.?|nbr\\.?|number|num\\.?)';
// Order matters only for ties: the longest match at a position wins.
const LABELS = [
  ['number', `(?:invoice|inv\\.?|credit\\s+memo|credit\\s+note|document|doc\\.?)\\s*${NUM}|invoice(?=\\s*:)`],
  ['orderNumber', `(?:sales\\s+|web\\s+|online\\s+)?order\\s*${NUM}|(?:order\\s+)?confirmation\\s*${NUM}|order(?=\\s*:)`],
  ['po', `(?:customer\\s+|cust\\.?\\s*|your\\s+)?(?:p\\.?\\s?o\\.?|purchase\\s+order)\\s*${NUM}?|job\\s*\\/\\s*p\\.?o\\.?\\s*${NUM}?`],
  ['jobRef', `job\\s*(?:name|${NUM}|ref(?:erence)?)?|project(?:\\s+name)?|(?:customer\\s+|your\\s+)?ref(?:erence)?\\.?\\s*${NUM}?|release\\s*${NUM}?`],
  ['date', `(?:invoice|inv\\.?|order|ship|shipped|transaction|document|doc\\.?|sale)?\\s*date(?:\\s*\\/\\s*time)?`],
  ['time', `(?:invoice|order|transaction|sale)?\\s*time`],
  ['branch', `branch(?:\\s*(?:name|${NUM}))?|store\\s*${NUM}?|sold\\s+from|ship(?:ped)?\\s+from|pick\\s*-?\\s*up\\s+(?:at|branch|location)|location`],
  ['account', `(?:customer\\s+|cust\\.?\\s*)?(?:account|acct\\.?)\\s*${NUM}?`],
  ['customer', '(?:sold\\s+to|bill\\s+to|customer(?:\\s+name)?)'],
];
// A label is followed by ':' or '#', or (at the start of a line or a cell) by a tab or two spaces.
const LABEL_RE = LABELS.map(([field, src]) => [field, new RegExp(`(?<![A-Za-z0-9])(?:${src})\\s*(?::|#|(?=\\t| {2,}|$))`, 'gi')]);

/** Every labelled value on a line: [{ field, value, at }]. A label with nothing after it takes the next line. */
function labelsIn(line) {
  const hits = [];
  for (const [field, re] of LABEL_RE) {
    re.lastIndex = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      if (!m[0].trim()) { re.lastIndex++; continue; }
      hits.push({ field, start: m.index, end: m.index + m[0].length });
    }
  }
  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept = [];
  for (const h of hits) if (!kept.length || h.start >= kept[kept.length - 1].end) kept.push(h);
  return kept.map((h, i) => ({
    field: h.field,
    // "Invoice Date" and "Order Date" say more than a bare "Date".
    prefixed: /^\s*[a-z.]+\s+[a-z]/i.test(line.slice(h.start, h.end)),
    value: line.slice(h.end, i + 1 < kept.length ? kept[i + 1].start : undefined).replace(/^[\s:#.]+|[\s|]+$/g, '').trim().slice(0, 120),
  }));
}

const MONEY_TOKEN = /(?<![\w.])\(?-?\$?\s?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d{2}\)?(?:\s?(?:CR|-))?(?![\d%])/gi;
/** The last amount on a line that is not a percentage, in cents. */
function lastMoney(line) {
  const all = [...line.matchAll(MONEY_TOKEN)].filter((m) => !/^\s*%/.test(line.slice(m.index + m[0].length)));
  if (!all.length) return null;
  return parseMoney(all[all.length - 1][0].replace(/\s+/g, ''));
}

const TAX_IDS = { gst: 'GST', hst: 'HST', pst: 'PST', rst: 'RST', qst: 'QST', tps: 'GST', tvq: 'QST', tvh: 'HST' };

/** A totals line: { kind: 'subtotal'|'tax'|'total'|'taxTotal', id?, cents }, or null. */
function totalsLine(line) {
  const l = line.toLowerCase().replace(/\b([ghpqr])\.\s?s\.\s?t\b\.?/g, '$1st');
  if (/\b(?:reg(?:istration)?|business\s+(?:no|number))\b|#\s*\d{5,}|\b\d{9}\s*rt\d{4}\b/.test(l)) return null; // tax numbers, not amounts
  const cents = lastMoney(line);
  if (cents == null) return null;
  const before = l.replace(/\s+/g, ' ');
  if (/\bgoods\s+including\s+(?:pst|rst|qst)\b/.test(before)) return { kind: 'part', cents }; // for claiming the tax back, not what is owed
  // "Sales total" and "Total goods" come before the tax. They are the total only when nothing after them is.
  if (/\b(?:sales\s+total|total\s+goods)\b/.test(before)) return { kind: 'subtotal', cents, orTotal: true };
  if (/\b(sub\s*-?\s*total|merchandise(?:\s+total)?|total\s+merchandise|(?:product|taxable|material|parts|net)\s+total|taxable\s+amount|net\s+amount|total\s+before\s+tax(?:es)?|goods\s+total)\b/.test(before)) return { kind: 'subtotal', cents };
  const tax = /\b(gst\s*\/\s*hst|hst\s*\/\s*gst|gst|hst|pst|rst|qst|tps|tvq|tvh)\b/.exec(before);
  if (tax && !/\btotal\s+(?:due|amount|invoice)\b/.test(before)) {
    const id = tax[1] === 'pst' && /\(mb\)|manitoba/.test(before) ? 'RST' : TAX_IDS[tax[1].split('/')[0].trim()] || 'GST'; // Manitoba's is called RST
    return { kind: 'tax', id: /hst/.test(tax[1]) && /gst/.test(tax[1]) ? 'HST' : id, either: /hst/.test(tax[1]) && /gst/.test(tax[1]), cents };
  }
  if (/\b(total\s+tax(?:es)?|tax\s+total|sales\s+tax|canad(?:a|ian)\s+tax|tax\s+amount)\b|^\s*tax(?:es)?\b/.test(before)) return { kind: 'taxTotal', cents };
  if (/\b(invoice\s+total|total\s+due|amount\s+due|balance\s+due|grand\s+total|total\s+amount|order\s+total|total\s+cad|total\s+\(cad\)|total)\b/.test(before)) {
    return { kind: 'total', cents, balance: /\b(?:balance|amount)\s+due\b/.test(before) };
  }
  return null;
}

// ---- item lines ---------------------------------------------------------------------------------

const UOM = /^(?:ea|e|each|ft|feet|m|c|cft|mft|bx|box|pkg|pk|pack|rl|roll|cs|case|set|pr|pair|lot|kit|lb|lbs|kg|bag|spl|spool|reel|cn|ctn|dz|hr|lf|mtr|ml|l|gal)$/i;
// Wholesalers price wire and conduit per hundred (C) or per thousand (M).
const PER = { c: 100, cft: 100, m: 1000, mft: 1000, mtr: 1, e: 1, ea: 1, each: 1 };
const QTY_TOKEN = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,3})?$/;
const PRICE_TOKEN = /^\$?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d{2,4}$/;

/**
 * An item line, or null: leading quantities (line number, ordered, shipped, back-ordered), an optional
 * unit, the part number and description, the unit price (optionally "/EA", "/C", "/M"), and the
 * extended amount last. The extended amount is what the supplier charged; the quantity is the one of
 * the leading numbers that explains it.
 */
export function itemLine(line) {
  let toks = line.replace(/\t/g, ' ').trim().split(/\s+/);
  if (toks.length < 4) return null;
  const ext = parseMoney(toks[toks.length - 1]) ?? (toks.length > 4 && /^(?:cr|-)$/i.test(toks[toks.length - 1]) ? parseMoney(toks.slice(-2).join('')) : null);
  if (ext == null) return null;
  toks = toks.slice(0, /^(?:cr|-)$/i.test(toks[toks.length - 1]) ? -2 : -1);
  // The unit price, possibly with its unit glued on ("12.45/EA") or after it ("12.45 /EA", "12.45 EA").
  let per = null;
  let priceTok = toks[toks.length - 1];
  const glued = /^(.*?\.\d{2,4})\s*\/\s*([a-z]{1,4})$/i.exec(priceTok || '');
  if (glued) { priceTok = glued[1]; per = glued[2]; toks = toks.slice(0, -1); }
  else if (/^\/?[a-z]{1,4}$/i.test(priceTok || '') && UOM.test(priceTok.replace('/', '')) && PRICE_TOKEN.test(toks[toks.length - 2] || '')) {
    per = priceTok.replace('/', ''); priceTok = toks[toks.length - 2]; toks = toks.slice(0, -2);
  } else if (PRICE_TOKEN.test(priceTok || '')) { toks = toks.slice(0, -1); } else priceTok = null;
  if (!priceTok || !PRICE_TOKEN.test(priceTok)) return null;
  const price = parsePrice(priceTok.replace('$', ''));
  if (price == null) return null;
  const lead = [];
  while (toks.length && QTY_TOKEN.test(toks[0]) && lead.length < 5) lead.push(Number(toks.shift().replace(/,/g, '')));
  if (!lead.length) return null;
  let uom = null;
  if (toks.length > 1 && UOM.test(toks[0])) uom = toks.shift().toUpperCase();
  // A unit after the description ("... 75 M 1,189.00 /M"), or a trailing unit column.
  if (!uom && toks.length > 1 && UOM.test(toks[toks.length - 1])) uom = toks.pop().toUpperCase();
  if (!toks.length || !toks.some((t) => /[a-z]/i.test(t))) return null;
  const div = PER[String(per || '').toLowerCase()] || 1;
  const fits = (q) => q !== 0 && Math.abs(Math.round((q * price * 100) / div) - Math.abs(ext)) <= Math.max(1, Math.abs(ext) * 0.005);
  // Shipped is usually right of ordered, and back-ordered right of that: try right to left.
  let qty = null;
  for (let i = lead.length - 1; i >= 0; i--) if (fits(lead[i])) { qty = lead[i]; break; }
  let checked = qty != null;
  if (qty == null) qty = lead.length >= 2 ? lead[1] : lead[0];
  if (!qty) { qty = 1; checked = false; }
  const sign = ext < 0 ? -1 : 1;
  qty = Math.abs(qty) * sign;
  let partNo = null;
  if (toks.length > 1 && /\d/.test(toks[0]) && /^[A-Z0-9][A-Z0-9\-/.#_]{2,39}$/i.test(toks[0])) partNo = toks.shift();
  const description = toks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const amountCents = ext;
  const unitCents = Math.round(amountCents / qty);
  return { qty, uom, partNo, description, unitCents, amountCents, priceText: per ? `${priceTok} /${per.toUpperCase()}` : priceTok, price, per: div, checked };
}

// ---- one text -------------------------------------------------------------------------------------

/**
 * Read one text (a PDF's text, an HTML email's text, or a plain body).
 * @param {string} text
 * @param {{ from?: string, fromName?: string, subject?: string, sentAt?: string|null }} [hints]
 */
const CHARGE = /^\s*(?:misc(?:ellaneous)?\s+charge\s*)?(purolator(?:\s+courier)?|fedex|ups|dhl|canpar|loomis|canada\s+post|day\s*(?:&|and)\s*ross|courier|duty|customs(?:\s+duty)?|brokerage(?:\s+fee)?|tariff(?:\s+surcharge)?|import\s+(?:duty|fees?)|misc(?:ellaneous)?\s+charge|restocking(?:\s+fee)?|pallet(?:\s+charge)?|freight(?:\s*(?:&|and|\/)\s*handling)?|shipping(?:\s*(?:&|and|\/)\s*handling)?|delivery(?:\s+charge)?|handling|fuel\s+surcharge|surcharge|environmental\s+(?:fee|levy|handling)|eco\s*-?\s*fees?|cut(?:ting)?\s+charge|(?:tourets?\b[^a-z0-9]*(?:autre\b[^a-z0-9]*)?)?reel(?:\s*\/\s*other|\s+(?:charge|deposit)s?)|minimum\s+order\s+charge)\b[^\d$]*$/i;
/** "Freight ... 25.00" printed on its own beside the totals: { label, cents }, or null. Zero is not a charge. */
export function chargeLine(line) {
  const cents = lastMoney(line);
  if (!cents) return null;
  const w = CHARGE.exec(line.replace(MONEY_TOKEN, ' ').replace(/\b(charge)\s*#?\d{1,2}\s*:/i, '$1 ').replace(/[\t$:.*]+/g, ' '));
  if (!w) return null;
  // Printed in two languages: the English half.
  const label = /\breel\b/i.test(w[1]) ? (/deposit/i.test(w[1]) ? 'Reel deposit' : 'Reel charges') : w[1].replace(/\s+/g, ' ').slice(0, 60);
  return { label, cents };
}

export function parseSupplierText(text, { from = '', fromName = '', subject = '', sentAt = null } = {}) {
  const lines = cleanText(text).split('\n');
  const out = {
    supplier: null, branch: null, po: null, jobRef: null, number: null, orderNumber: null, account: null,
    date: null, time: null, lines: [], subtotalCents: null, taxes: [], totalCents: null, taxTotalCents: null,
    paid: false, paidWith: null, credit: false, charges: [], warnings: [], subtotals: [], totals: [],
  };
  const first = {};
  const dates = [];
  const set = (field, value, prefixed = false) => {
    if (!value) return;
    if (field === 'date') dates.push({ value, prefixed });
    // "BRANCH #023" in the letterhead, then "Branch: 023 CALGARY NORTH": the fuller one wins.
    if (!first[field] || (field === 'branch' && value.length > first[field].length && norm(value).includes(norm(first[field])))) first[field] = value;
  };
  let afterTotals = false, orTotal = null;
  let inForwardHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // The header block of a forwarded message (From/Date/Subject/To of the forward) is not the invoice.
    if (/^\s*-{2,}\s*(?:forwarded|original)\s+message/i.test(line) || /^\s*begin forwarded message/i.test(line)) { inForwardHeader = true; continue; }
    if (inForwardHeader) { if (!line.trim()) inForwardHeader = false; continue; }
    if (!line.trim()) continue;
    const item = afterTotals ? null : itemLine(line);
    if (item) {
      if (out.lines.length < MAX_LINES) out.lines.push(item);
      continue;
    }
    const charge = chargeLine(line);
    if (charge) { if (out.charges.length < 10) out.charges.push(charge); continue; }
    const tot = totalsLine(line);
    if (tot) {
      if (tot.orTotal) orTotal ??= tot.cents;
      if (tot.kind === 'total' && tot.cents && out.totals.length < 6) out.totals.push(tot.cents);
      if (tot.kind === 'subtotal') { if (out.subtotalCents == null) out.subtotalCents = tot.cents; if (out.subtotals.length < 6) out.subtotals.push(tot.cents); }
      else if (tot.kind === 'tax') { if (!out.taxes.some((x) => x.id === tot.id)) out.taxes.push({ id: tot.id, label: tot.id, cents: tot.cents, ...(tot.either ? { either: true } : {}) }); }
      else if (tot.kind === 'taxTotal' && out.taxTotalCents == null) out.taxTotalCents = tot.cents;
      else if (tot.kind === 'total') {
        // "Total" then "Amount due 0.00" on a paid receipt: keep the first real total.
        if (out.totalCents == null || (out.totalCents === 0 && tot.cents)) out.totalCents = tot.cents;
        else if (tot.balance && tot.cents === 0 && out.totalCents > 0) out.paid = true;
      }
      if (out.lines.length && tot.kind !== 'subtotal') afterTotals = afterTotals || tot.kind === 'total';
      continue;
    }
    const labels = labelsIn(line);
    if (labels.length) {
      for (const l of labels) {
        let v = l.value;
        // "PO:" alone on its line, its value on the next.
        if (!v && i + 1 < lines.length && !labelsIn(lines[i + 1]).length) v = lines[i + 1].trim().slice(0, 120);
        set(l.field, v, l.prefixed);
      }
      continue;
    }
    // A wrapped description: a short line between two item lines (or an item line and the totals).
    if (out.lines.length && !afterTotals && line.trim().length <= 80 && !/[:$]/.test(line)) {
      const next = lines.slice(i + 1).find((x) => x.trim());
      if (next && (itemLine(next) || totalsLine(next))) {
        const prev = out.lines[out.lines.length - 1];
        prev.description = `${prev.description} ${line.trim()}`.slice(0, 300);
      }
    }
  }
  // Fields: cleaned. A date field often carries the time too ("11/27/2026 10:42 AM").
  const near = sentAt ? String(sentAt).slice(0, 10) : null;
  out.po = cleanRef(first.po);
  out.jobRef = cleanRef(first.jobRef);
  out.number = cleanNumber(first.number);
  out.orderNumber = cleanNumber(first.orderNumber);
  out.account = cleanNumber(first.account);
  out.branch = first.branch ? first.branch.replace(/\s+/g, ' ').slice(0, 80) : null;
  // The invoice's or order's own date first; the time from a time field, else from any date field.
  const ranked = [...dates.filter((d) => d.prefixed), ...dates.filter((d) => !d.prefixed)];
  out.date = ranked.map((d) => parseDate(d.value, { near })).find(Boolean) || null;
  out.time = parseTime(first.time) || ranked.map((d) => parseTime(d.value)).find(Boolean) || null;
  // The subject often says "Invoice IN0451234 - PO: SMITH RES".
  if (subject) {
    for (const l of labelsIn(subject)) {
      if (l.field === 'po' && !out.po) out.po = cleanRef(l.value);
      if (l.field === 'number' && !out.number) out.number = cleanNumber(l.value);
      if (l.field === 'orderNumber' && !out.orderNumber) out.orderNumber = cleanNumber(l.value);
    }
    // Subjects skip the colon: "EECOL Invoice IN0451234", "Order SO0987654 confirmed".
    const inv = /\b(?:invoice|inv)\s*#?\s*([A-Z]{0,4}-?\d[A-Z0-9-]{2,30})\b/i.exec(subject);
    if (inv && !out.number) out.number = cleanNumber(inv[1]);
    const ord = /\border\s*#?\s*([A-Z]{0,4}-?\d[A-Z0-9-]{2,30})\b/i.exec(subject);
    if (ord && !out.orderNumber) out.orderNumber = cleanNumber(ord[1]);
  }
  if (!out.branch) {
    const b = lines.slice(0, 40).find((l) => /\bbranch\b/i.test(l) && l.trim().length <= 80);
    if (b) out.branch = b.trim().replace(/\s+/g, ' ');
  }
  if (out.totalCents == null && orTotal != null) out.totalCents = orTotal;
  // "GST/HST 12.36" is whichever the rate says: 5% is GST.
  for (const t of out.taxes.filter((x) => x.either)) {
    delete t.either;
    const base = out.subtotalCents ?? (out.totalCents != null ? out.totalCents - out.taxes.reduce((s, x) => s + x.cents, 0) : 0);
    const five = [0, out.charges.reduce((s, c) => s + c.cents, 0)].some((c) => base + c && Math.abs((t.cents / (base + c)) * 100 - 5) < 0.3); // the charges are taxed too
    if (five && !out.taxes.some((x) => x.id === 'GST')) t.id = t.label = 'GST';
  }
  const all = lines.join('\n');
  out.supplier = detectSupplier({ from, fromName, text: all });
  out.credit = /\bcredit\s+(?:memo|note)\b/i.test(all) || (out.totalCents ?? 0) < 0;
  const paidWords = /\b(paid\s+in\s+full|amount\s+tendered|tendered|payment\s+received|cash\s+sale|paid\s+by\s+(?:visa|mastercard|amex|debit|cash|card))\b/i.exec(all);
  if (paidWords) out.paid = true;
  if (out.paid) {
    out.paidWith = /\b(?:visa|mastercard|master\s*card|amex|american\s+express|credit\s+card)\b/i.test(all) ? 'card'
      : /\bdebit|interac\b/i.test(all) ? 'debit' : /\bcash\b/i.test(all) ? 'cash' : /\bcheque|check\b/i.test(all) ? 'cheque' : 'card';
  }
  if (!out.taxes.length && out.taxTotalCents) out.taxes.push({ id: taxByRate(out.taxTotalCents, out), label: 'Tax', cents: out.taxTotalCents });
  checkTotals(out);
  return out;
}

/** Which tax a line that only says "Tax" is, from its rate: 13% and 15% are HST, 7% RST, the rest GST. */
function taxByRate(cents, out) {
  const base = out.subtotalCents ?? (out.totalCents != null ? out.totalCents - cents : 0);
  const rate = base > 0 ? (cents / base) * 100 : 0;
  return Math.abs(rate - 13) < 0.3 || Math.abs(rate - 15) < 0.3 ? 'HST' : Math.abs(rate - 7) < 0.3 ? 'RST' : 'GST';
}

const cleanRef = (v) => {
  const s = String(v || '').replace(/^[\s:#.-]+|[\s.,;|-]+$/g, '').replace(/\s+/g, ' ').trim();
  return s && !/^(?:n\/?a|none|-+)$/i.test(s) ? s.slice(0, 80) : null;
};
const cleanNumber = (v) => {
  const s = /^[A-Z]{1,4} \d{4,}(?=\s|$)/.exec(String(v || '').trim())?.[0].replace(' ', '\u0001') || String(v || '').trim().split(/\s+/)[0] || '';
  const t = s.replace(/^[#:.]+|[.,;:]+$/g, '');
  return /^[A-Za-z0-9][A-Za-z0-9\-/._\u0001]{0,39}$/.test(t) && /\d/.test(t) ? t.replace('\u0001', ' ') : null;
};

/** Does it add up? lines = subtotal (when printed), subtotal + taxes = total. Sets out.addsUp. */
export function checkTotals(out) {
  const linesCents = out.lines.reduce((s, l) => s + l.amountCents, 0);
  const taxCents = out.taxes.reduce((s, t) => s + t.cents, 0);
  const near = (a, b) => Math.abs(a - b) <= 2;
  // Freight and the like are part of the bill only when the total says they are on top of the subtotal.
  const extra = (out.charges || []).reduce((s, c) => s + c.cents, 0);
  // Several subtotals printed ("Product total", then "Taxable total" with the courier in it): the one the lines make.
  // One that only fits with the freight in it is taken without it, and the freight stays a charge of its own.
  if (out.lines.length && out.subtotals?.length) {
    const own = out.subtotals.find((s) => near(s, linesCents));
    if (own != null) out.subtotalCents = own;
    else if (extra && out.subtotals.some((s) => near(s, linesCents + extra))) out.subtotalCents = linesCents;
  }
  const sub = out.subtotalCents ?? linesCents;
  // More than one line that says "total": the one the amounts make.
  const fits = (t) => near(sub + taxCents, t) || (extra && near(sub + taxCents + extra, t));
  if (out.totals?.length > 1 && out.totalCents != null && !fits(out.totalCents)) out.totalCents = out.totals.find(fits) ?? out.totalCents;
  out.chargesCents = extra && out.totalCents != null && !near(sub + taxCents, out.totalCents) && near(sub + taxCents + extra, out.totalCents) ? extra : 0;
  out.linesCents = linesCents;
  out.linesMatchSubtotal = out.lines.length > 0 && near(linesCents, sub);
  out.addsUp = out.totalCents != null && near(sub + taxCents + out.chargesCents, out.totalCents) && (out.lines.length === 0 || out.linesMatchSubtotal);
  if (out.lines.length && out.subtotalCents != null && !out.linesMatchSubtotal) out.warnings.push('The lines do not add up to the subtotal.');
  if (out.totalCents != null && !near(sub + taxCents + out.chargesCents, out.totalCents)) out.warnings.push('The subtotal and taxes do not add up to the total.');
  if (out.totalCents == null) out.warnings.push('No total found.');
}

/** How much of a supplier document a reading found (to pick the best of several texts). */
const readingScore = (p) => (p.addsUp ? 10 : 0) + Math.min(p.lines.length, 10) + (p.totalCents != null ? 3 : 0)
  + (p.number || p.orderNumber ? 2 : 0) + (p.po ? 2 : 0) + (p.date ? 1 : 0);

/**
 * Every text of one email -> the best reading, with fields the best one missed taken from the others
 * (the PO is often only in the body or the subject; the lines only in the PDF).
 * `read` reads one text (services/supplier-mail.js passes the table reader, lib/invoice-table.js).
 * @param {{ texts: { source: string, text: string }[], from?: string, fromName?: string, subject?: string, sentAt?: string|null }} email
 */
export function parseSupplierEmail({ texts = [], from = '', fromName = '', subject = '', sentAt = null, read = (t, hints) => parseSupplierText(t.text, hints) } = {}) {
  const hints = { from, fromName, subject, sentAt };
  const readings = texts.filter((t) => t && String(t.text || '').trim()).slice(0, 12).map((t) => ({ source: t.source, ...read(t, hints) }));
  if (!readings.length) readings.push({ source: 'subject', ...parseSupplierText('', hints) });
  readings.sort((a, b) => readingScore(b) - readingScore(a));
  const best = { ...readings[0] };
  for (const r of readings.slice(1)) {
    for (const k of ['po', 'jobRef', 'number', 'orderNumber', 'branch', 'date', 'time', 'account', 'supplier']) if (!best[k] && r[k]) best[k] = r[k];
    if (r.paid) { best.paid = true; best.paidWith ||= r.paidWith; }
    if (r.credit) best.credit = true;
  }
  // A page with positions was already searched without its ship-to block, where another wholesaler's name can stand.
  if (!best.supplier) best.supplier = detectSupplier({ from, fromName, text: texts.filter((t) => !t.rows?.length).map((t) => t.text).join('\n') });
  if (!best.date && sentAt) best.dateFromEmail = true;
  best.sources = readings.map((r) => r.source);
  return best;
}

// ---- the supplier record --------------------------------------------------------------------------

/**
 * The company's supplier records for the email: { vendorId, vendorIds, by } where vendorIds are every
 * record of the same wholesaler (one per branch, for Automatic day), and vendorId the best one (the
 * branch named on the document, else the one whose email domain sent it, else the first).
 */
export function matchVendor(parsed, vendors = [], { from = '' } = {}) {
  const active = vendors.filter((v) => v && v.active !== false);
  const fromDomain = domainOf(from);
  const key = parsed?.supplier?.key;
  const sup = SUPPLIERS.find((s) => s.key === key);
  const same = active.filter((v) => {
    const vd = domainOf(v.email);
    if (vd && !FREE_MAIL.has(vd) && fromDomain && underDomain(fromDomain, vd)) return true;
    if (sup && vd && sup.domains.some((b) => underDomain(vd, b))) return true;
    const name = `${v.name || ''} ${v.companyName || ''}`;
    return Boolean(sup) && sup.words.some((w) => hasWord(name, w));
  });
  if (!same.length) return { vendorId: null, vendorIds: [], by: null };
  const branch = norm(parsed?.branch).split(' ').filter((t) => t.length > 2 && !/^(branch|the|store|\d+)$/.test(t));
  const branchScore = (v) => {
    const hay = norm(`${v.name} ${v.companyName || ''} ${v.address || ''}`);
    return branch.filter((t) => hay.split(' ').includes(t)).length;
  };
  const ranked = [...same].sort((a, b) => branchScore(b) - branchScore(a));
  return { vendorId: ranked[0].id, vendorIds: same.map((v) => v.id), by: branchScore(ranked[0]) ? 'branch' : 'supplier' };
}

const nameKey = (s) => norm(s).replace(/\b(?:ltd|inc|limited|corp|co|company|incorporated|corporation|llc)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** The company's own supplier record with this very name ("Ltd." and the like aside), or null. */
export function vendorNamed(name, vendors = []) {
  const n = nameKey(name);
  return (n && vendors.find((v) => v && v.active !== false && [v.name, v.companyName].some((x) => x && nameKey(x) === n))?.id) || null;
}

/**
 * The supplier record whose own name is printed on the document, for suppliers that are not in SUPPLIERS:
 * the longest name found, names in the top of the page first. Null when none is there.
 */
export function vendorInText(text, vendors = []) {
  const lines = norm(cleanText(text).slice(0, 60_000).replace(/\n/g, ' ~ ')).split(' ~ ');
  const top = ` ${lines.slice(0, 15).join(' ')} `, all = ` ${lines.join(' ')} `;
  let best = null;
  for (const v of vendors) {
    if (!v || v.active === false) continue;
    for (const raw of [v.name, v.companyName]) {
      const n = norm(raw).replace(/\b(?:ltd|inc|limited|corp|co|company)\b/g, ' ').replace(/\s+/g, ' ').trim();
      if (n.length < 4) continue;
      const where = top.includes(` ${n} `) ? 2 : all.includes(` ${n} `) ? 1 : 0;
      if (where && (!best || where > best.where || (where === best.where && n.length > best.n))) best = { id: v.id, where, n: n.length };
    }
  }
  return best?.id || null;
}

/** A new supplier record for a wholesaler the company has not set up yet. */
export function vendorFromEmail(parsed, { from = '' } = {}) {
  const name = parsed?.supplier?.name || null;
  if (!name) return null;
  const d = domainOf(from);
  return { name: name.slice(0, 100), companyName: '', email: d && !FREE_MAIL.has(d) && parsed.supplier.by === 'domain' ? String(from).toLowerCase().slice(0, 200) : '',
    phone: '', address: '', accountNumber: parsed.account || '', terms: '', t5018: false, meSubtrade: false, active: true, notes: 'Added from a supplier email.' };
}

/**
 * Is the sender who it says it is? Its domain is the wholesaler's (or the supplier record's, or the
 * company's own, for an office that forwards), and SendGrid saw a DKIM pass for that domain or an SPF
 * pass. A message that fails this is never filed by itself: a person picks the job.
 */
export function senderTrusted({ from = '', dkim = '', spf = '', supplierKey = null, vendorEmails = [], ownDomains = [] } = {}) {
  const d = domainOf(from);
  if (!d) return false;
  const sup = SUPPLIERS.find((s) => s.key === supplierKey);
  const bases = [...(sup ? sup.domains : []), ...vendorEmails.map(domainOf), ...ownDomains.map((x) => String(x || '').toLowerCase())]
    .filter((b) => b && !FREE_MAIL.has(b));
  const base = bases.find((b) => underDomain(d, b));
  if (!base) return false;
  const dkimPass = [...String(dkim || '').matchAll(/@([a-z0-9.-]+)\s*:\s*pass/gi)].some((m) => underDomain(d, m[1].toLowerCase()) || underDomain(m[1].toLowerCase(), base));
  return dkimPass || /^pass$/i.test(String(spf || '').trim());
}

// ---- the job --------------------------------------------------------------------------------------

const STREET = { street: 'st', st: 'st', avenue: 'ave', ave: 'ave', av: 'ave', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr', crescent: 'cres', cres: 'cres', cr: 'cres',
  boulevard: 'blvd', blvd: 'blvd', place: 'pl', pl: 'pl', court: 'ct', ct: 'ct', lane: 'ln', ln: 'ln', trail: 'trl', trl: 'trl', way: 'way', terrace: 'terr', terr: 'terr',
  close: 'cl', cl: 'cl', circle: 'cir', cir: 'cir', highway: 'hwy', hwy: 'hwy', parkway: 'pkwy', pkwy: 'pkwy', gate: 'gate', heights: 'hts', hts: 'hts',
  northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se', north: 'n', south: 's', east: 'e', west: 'w' };
const FILLER = new Set(['job', 'jobs', 'res', 'resi', 'residence', 'residential', 'house', 'home', 'reno', 'renovation', 'renos', 'project', 'site', 'po', 'the', 'and', 'of', 'inc', 'ltd', 'corp', 'co', 'mr', 'mrs', 'ms', 'dr', 'new', 'old', 'basement', 'bsmt', 'service', 'svc', 'electrical', 'elec', 'electric']);
const DIGITS = /^\d+$/;

const tokens = (s) => norm(s).split(' ').filter(Boolean);
const meaningful = (s) => tokens(s).filter((t) => !FILLER.has(t) && t.length > 1);

/** House number and street words of an address-looking text, or null. */
export function addressKey(s) {
  const t = tokens(String(s || '').split(/[,\n]/)[0]).map((x) => STREET[x] || x);
  const i = t.findIndex((x) => /^\d{1,6}[a-z]?$/.test(x));
  if (i < 0 || i + 1 >= t.length) return null;
  const words = t.slice(i + 1).filter((x) => !Object.values(STREET).includes(x) || /^\d/.test(x));
  if (!words.length) return null;
  // "1234 - 52 STREET NE": the number before the dash is the house, 52 the street.
  return { number: t[i].replace(/[a-z]$/, ''), street: words.slice(0, 3) };
}

/** Edit distance of two short strings. */
function editDistance(x, y) {
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

/**
 * Similarity of two short texts, 0..1: the better of shared letter pairs and edit distance, so a
 * missing or swapped letter ("Jonson" for "Johnson") still scores high.
 */
export function similarity(a, b) {
  const x = norm(a).replace(/ /g, ''), y = norm(b).replace(/ /g, '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const pairs = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const p = s.slice(i, i + 2); m.set(p, (m.get(p) || 0) + 1); } return m; };
  const px = pairs(x), py = pairs(y);
  let both = 0;
  for (const [p, n] of px) both += Math.min(n, py.get(p) || 0);
  const dice = (2 * both) / Math.max(1, x.length - 1 + y.length - 1);
  const edit = x.length <= 60 && y.length <= 60 ? 1 - editDistance(x, y) / Math.max(x.length, y.length) : 0;
  return Math.max(dice, edit);
}

const compact = (s) => norm(s).replace(/ /g, '');
const STOCK_WORDS = new Set(['shop', 'stock', 'inventory', 'shelf', 'warehouse', 'truck', 'van', 'supplies', 'supply', 'restock', 'for', 'the', 'general']);
/** A PO that says the order was for the shop itself ("SHOP", "Shop stock", "Truck stock"), not a job. */
export function stockPo(ref) {
  const w = norm(ref).split(' ').filter(Boolean);
  return w.length > 0 && w.length <= 4 && w.every((x) => STOCK_WORDS.has(x)) && w.some((x) => ['shop', 'stock', 'inventory', 'shelf', 'warehouse', 'restock'].includes(x));
}
const CLOSED = new Set(['complete', 'invoiced', 'cancelled', 'lead']);

/**
 * The job a PO names. Tries, for the PO and the job reference: the job number ("J-1042", "1042"),
 * the site address (house number and street), the job name, and the customer's name (their one open
 * job). Case and punctuation don't matter, and a small typo still matches. Returns
 * { jobId, confident, score, reason, candidates: [{ jobId, score, reason }] }; confident means one
 * clear answer (score >= 0.85 and nothing else close).
 */
export function matchJob(parsed, { jobs = [], clients = [] } = {}) {
  const refs = [parsed?.po, parsed?.jobRef].filter(Boolean).map((s) => String(s).slice(0, 120));
  const none = { jobId: null, confident: false, score: 0, reason: refs.length ? 'No job matches the PO.' : 'The email names no PO.', candidates: [] };
  if (!refs.length) return none;
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const scores = new Map();
  const add = (job, score, reason) => {
    const s = CLOSED.has(job.status) ? score * 0.85 : score;
    const cur = scores.get(job.id);
    if (!cur || s > cur.score) scores.set(job.id, { jobId: job.id, score: Math.round(s * 1000) / 1000, reason });
  };
  const live = jobs.filter((j) => j && j.id && j.status !== 'cancelled');
  for (const ref of refs) {
    const r = compact(ref);
    const words = meaningful(ref);
    const addr = addressKey(ref);
    // "SHOP" is stock, unless a job is called just that; "Shop lighting" is another matter.
    if (stockPo(ref)) { for (const j of live) if (r === compact(j.title) || (compact(j.number) && r === compact(j.number))) add(j, 0.95, `Job name ${j.title}`); continue; }
    // 1. the job number, alone or inside the PO ("J1042 SMITH", "#1042")
    for (const j of live) {
      const n = compact(j.number);
      if (!n) continue;
      const digits = n.replace(/\D/g, '');
      if (r === n || tokens(ref).some((t) => t === n) || (n.length >= 3 && r.startsWith(n) && !/\d/.test(r.slice(n.length, n.length + 1)))) add(j, 1, `Job number ${j.number}`);
      else if (digits.length >= 3 && tokens(ref).some((t) => t.replace(/^[a-z]{1,3}/, '') === digits && /\d/.test(t))) {
        // "1042" or "#1042": only when no other job's number has the same digits.
        const twins = live.filter((o) => compact(o.number).replace(/\D/g, '') === digits);
        if (twins.length === 1) add(j, 0.95, `Job number ${j.number}`);
      }
    }
    // 2. the site address (the job's, else the customer's)
    if (addr) {
      for (const j of live) {
        const where = addressKey(j.address) || addressKey(clientById.get(j.clientId)?.address);
        if (!where || where.number !== addr.number) continue;
        const shared = addr.street.filter((w) => where.street.includes(w) || where.street.some((x) => !DIGITS.test(w) && similarity(w, x) >= 0.8));
        if (shared.length) add(j, shared.length >= Math.min(2, addr.street.length) ? 0.95 : 0.88, `Site address ${j.address || clientById.get(j.clientId)?.address}`);
      }
    }
    // 3. the job name
    if (words.length) {
      for (const j of live) {
        const t = meaningful(j.title);
        if (!t.length) continue;
        const sim = similarity(words.join(' '), t.join(' '));
        if (sim >= 0.999) add(j, 0.95, `Job name ${j.title}`);
        else if (words.every((w) => t.includes(w)) && words.join('').length >= 4) add(j, 0.86, `Job name ${j.title}`);
        else if (sim >= 0.8) add(j, 0.6 + (sim - 0.8) * 1.25, `Job name ${j.title}`);
        else if (words.some((w) => w.length >= 4 && t.includes(w))) add(j, 0.45, `Job name ${j.title}`);
      }
    }
    // 4. the customer: their name in the PO, and their one open job
    if (words.length) {
      for (const c of clients) {
        const name = meaningful(c.name);
        if (!name.length) continue;
        const full = similarity(words.join(' '), name.join(' '));
        const surname = name.length > 1 && words.length === 1 && words[0].length >= 3 && similarity(words[0], name[name.length - 1]) >= 0.85;
        const contains = words.length >= 1 && name.every((w) => words.includes(w));
        let s = full >= 0.999 || contains ? 0.92 : full >= 0.85 ? 0.85 : surname ? 0.86 : 0;
        if (!s) continue;
        const theirs = live.filter((j) => j.clientId === c.id);
        const open = theirs.filter((j) => !CLOSED.has(j.status));
        const pick = open.length ? open : theirs;
        if (!pick.length) continue;
        if (pick.length > 1) s = Math.min(s, 0.6);
        for (const j of pick) add(j, s, `Customer ${c.name}${pick.length > 1 ? ` (${pick.length} jobs)` : ''}`);
      }
    }
  }
  const candidates = [...scores.values()].filter((c) => c.score >= 0.4).sort((a, b) => b.score - a.score).slice(0, 6);
  if (!candidates.length) return none;
  const [top, second] = candidates;
  const confident = top.score >= 0.85 && (!second || second.score <= top.score - 0.15);
  return { jobId: confident ? top.jobId : null, confident, score: top.score, reason: top.reason, candidates };
}

// ---- the bill -------------------------------------------------------------------------------------

const isoDay = (d) => String(d || '').slice(0, 10);

/**
 * The bill (or paid receipt) for an email: every line is material on the job, marked billable so
 * a time & material invoice picks it up at cost plus markup. With no readable lines, one line for
 * the subtotal. `receipt` is the PDF as the bill's attachment (or null).
 */
export function billFromEmail(parsed, { vendorId, jobId, settings = {}, dueDate = null, supplierEmailId, messageId = null, receivedAt = null, receipt = null, source = 'email', file = null, today = isoDay(new Date().toISOString()) } = {}) {
  const paid = Boolean(parsed.paid);
  const date = parsed.date || isoDay(receivedAt) || today;
  const taxCents = (parsed.taxes || []).reduce((s, t) => s + t.cents, 0);
  let lines = (parsed.lines || []).slice(0, MAX_LINES).map((l) => ({
    description: [l.partNo, l.description].filter(Boolean).join(' · ').slice(0, 4000) || 'Material',
    qty: l.qty, unitCents: l.unitCents, amountCents: l.amountCents, itemId: l.itemId || null, jobId: l.jobId || null, costType: l.costType || 'material',
    billable: Boolean(l.jobId || jobId), ...(l.partNo ? { partNo: String(l.partNo).slice(0, 40) } : {}), ...(l.uom ? { uom: String(l.uom).slice(0, 8) } : {}),
    ...(l.price != null && [1, 10, 100, 1000].includes(l.per) ? { price: l.price, per: l.per } : {}),
    ...(l.mfrNo ? { mfrNo: String(l.mfrNo).slice(0, 60) } : {}), ...(l.upc ? { upc: String(l.upc).slice(0, 20) } : {}),
  }));
  if (!lines.length) {
    const sub = parsed.subtotalCents ?? (parsed.totalCents != null ? parsed.totalCents - taxCents - (parsed.chargesCents || 0) : null);
    if (sub != null && !(sub === 0 && parsed.chargesCents)) lines = [{ description: 'Material (see the supplier’s invoice)', qty: 1, unitCents: sub, amountCents: sub, itemId: null, jobId: null, costType: 'material', billable: Boolean(jobId) }];
  }
  // Freight printed beside the totals, on top of the subtotal: its own line, so the bill adds up.
  if (parsed.chargesCents) for (const c of parsed.charges.slice(0, 10)) lines.push({ description: c.label, qty: 1, unitCents: c.cents, amountCents: c.cents, itemId: null, jobId: null, costType: 'other', billable: Boolean(jobId) });
  lines = lines.slice(0, MAX_LINES);
  const ref = [parsed.po ? `PO ${parsed.po}` : null, parsed.branch, parsed.orderNumber && parsed.number ? `order ${parsed.orderNumber}` : null].filter(Boolean).join(' · ');
  return {
    kind: paid ? 'receipt' : 'bill', vendorId, number: String(parsed.number || parsed.orderNumber || '').slice(0, 40), date, dueDate: paid ? null : (dueDate || date),
    jobId: jobId || null, purchaseOrderId: null, status: paid ? 'paid' : 'open', paidWith: paid ? (parsed.paidWith || 'card') : null,
    lines, taxes: (parsed.taxes || []).map((t) => ({ id: t.id, label: t.label || t.id, cents: t.cents })), taxProvince: settings?.company?.province || 'ON',
    totalCents: parsed.totalCents ?? null, notes: `${{ upload: 'From a file', scan: 'From a scan', folder: 'From the invoice folder' }[source] || 'From email'}${ref ? `: ${ref}` : ''}.`.slice(0, 2000), materialRequestIds: [],
    source: { kind: source, ...(file ? { file: String(file).slice(0, 200) } : {}), supplierEmailId: supplierEmailId || null, messageId: messageId ? String(messageId).slice(0, 300) : null, ...(parsed.original ? { currency: parsed.original.currency, rate: parsed.original.rate, originalCents: parsed.original.totalCents } : {}), po: parsed.po || null, branch: parsed.branch || null, receivedAt: receivedAt || null },
    ...(receipt ? { receipt } : {}),
  };
}

/**
 * An invoice in US dollars as the bill it is in the company's own money, at `parsed.rate` (Canadian dollars for
 * one US dollar). The cent or two lost to rounding goes on the biggest line, so the bill still adds up.
 */
export function inCanadian(parsed) {
  const rate = Number(parsed?.rate);
  if (parsed?.currency !== 'USD' || !(rate > 0)) return parsed;
  const c = (v) => (v == null ? v : Math.round(v * rate));
  const lines = (parsed.lines || []).map((l) => ({ ...l, amountCents: c(l.amountCents), ...(l.price != null ? { price: Number((l.price * rate).toFixed(6)) } : {}) }));
  const taxes = (parsed.taxes || []).map((t) => ({ ...t, cents: c(t.cents) })), charges = (parsed.charges || []).map((x) => ({ ...x, cents: c(x.cents) }));
  const sum = (list, k) => list.reduce((s, x) => s + (x[k] || 0), 0);
  const totalCents = c(parsed.totalCents), chargesCents = parsed.chargesCents ? sum(charges, 'cents') : 0;
  if (parsed.addsUp && totalCents != null && lines.length) {
    const off = totalCents - sum(taxes, 'cents') - chargesCents - sum(lines, 'amountCents');
    const big = lines.reduce((a, b) => (Math.abs(b.amountCents) > Math.abs(a.amountCents) ? b : a));
    if (Math.abs(off) <= lines.length + taxes.length + charges.length + 4) big.amountCents += off;
  }
  for (const l of lines) l.unitCents = l.qty ? Math.round(l.amountCents / l.qty) : l.amountCents;
  return { ...parsed, lines, taxes, charges, chargesCents, subtotalCents: parsed.subtotalCents == null ? null : sum(lines, 'amountCents'), totalCents, original: { currency: 'USD', rate, totalCents: parsed.totalCents ?? null } };
}

/** The key that makes a supplier invoice the same one again: wholesaler + its invoice (or order) number. */
export function dedupeKey(parsed, vendorId = null) {
  const n = compact(parsed?.number || parsed?.orderNumber || '');
  if (!n) return null;
  return `${parsed?.supplier?.key || vendorId || compact(parsed?.supplier?.name || '').slice(0, 60) || 'unknown'}:${n}`;
}

// ---- time zones -----------------------------------------------------------------------------------

/** The UTC instant of a wall-clock date and time in an IANA zone ('2026-11-27', '10:42', 'America/Edmonton'). */
export function zonedInstant(date, time = '12:00', zone = 'America/Toronto') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !/^\d{2}:\d{2}$/.test(String(time || ''))) return null;
  const guess = Date.parse(`${date}T${time}:00Z`);
  const offset = (t) => {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(t)).map((p) => [p.type, p.value]));
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - t;
    } catch { return 0; }
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return new Date(t).toISOString();
}

// ---- the Automatic day stop -----------------------------------------------------------------------

export const STOP_WINDOW_MS = 2 * 3600_000;

/**
 * The Automatic day supplier stop a purchase was made on: a closed time entry at one of the
 * wholesaler's locations (supplierId in vendorIds) whose visit is within STOP_WINDOW_MS of the
 * purchase time `at`. With only a day known (`day`), the one stop at that wholesaler that day.
 * Returns { stop, legs } (legs: the drive to it and the drive on from it, when they run straight into
 * and out of the stop and are automatic travel), or null. Entries a person approved or edited by hand
 * are never taken.
 */
export function matchSupplierStops(entries = [], { vendorIds = [], at = null, day = null, dayOf = (iso) => String(iso).slice(0, 10) } = {}) {
  const ids = new Set(vendorIds);
  const ms = (s) => Date.parse(s);
  const usable = (t) => t && t.clockIn && t.clockOut && !t.approved && !t.autoEdited && t.kind !== 'correction';
  const stops = entries.filter((t) => usable(t) && t.supplierId && ids.has(t.supplierId));
  let stop = null;
  if (at && Number.isFinite(ms(at))) {
    const when = ms(at);
    const gap = (t) => (when < ms(t.clockIn) ? ms(t.clockIn) - when : when > ms(t.clockOut) ? when - ms(t.clockOut) : 0);
    stop = stops.filter((t) => gap(t) <= STOP_WINDOW_MS).sort((a, b) => gap(a) - gap(b))[0] || null;
  } else if (day) {
    const that = stops.filter((t) => dayOf(t.clockIn) === day);
    stop = that.length === 1 ? that[0] : null;
  }
  if (!stop) return null;
  const mine = entries.filter((t) => usable(t) && t.employeeId === stop.employeeId && t.id !== stop.id);
  const drive = (t) => t.kind === 'travel' && !t.supplierId && t.source === 'auto';
  const before = mine.find((t) => drive(t) && t.clockOut === stop.clockIn);
  const after = mine.find((t) => drive(t) && t.clockIn === stop.clockOut);
  return { stop, legs: [before, after].filter(Boolean) };
}
