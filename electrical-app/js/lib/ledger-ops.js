// Fishtape Books, phase 2 and 3 (docs/releases/accounting-gl.md): paying bills, the bank, sales tax
// returns and the year-end close. Pure functions shared by the server (routes/v1/ledger-ops.js) and the
// Accounting screen (lib/ledger-ops-ui.js). Amounts are integer cents; signed ledger cents are
// debit-positive, as in lib/ledger.js.
//
//   apAging / payRunGroups / amountInWords      Pay bills: what is owed, one cheque per supplier
//   statementFromRows / statementFromOfx         Bank: a statement export (CSV, OFX/QFX) to lines
//   autoMatch / recSummary                       Bank: tick what the statement shows, until it agrees
//   taxReturn / taxFilingLines                   Tax: GST/HST, PST and QST returns from the ledger
//   yearEndLines / fiscalYearEnds                Year end: income and expenses to retained earnings
import { billTotals, billOutstanding, vendorName } from './purchasing.js';
import { DEBIT_NORMAL, compact, sumCents } from './ledger.js';

const int = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** 'YYYY-MM-DD' plus n days, in UTC so a time zone never moves the day. */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Whole days from a to b (b later = positive). */
export function daysBetween(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`), y = Date.parse(`${b}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 86400000) : 0;
}

// ---- pay bills ----------------------------------------------------------------------------------

export const AGING_BUCKETS = [
  { id: 'current', label: 'Current' },
  { id: 'd30', label: '1–30 days' },
  { id: 'd60', label: '31–60 days' },
  { id: 'd90', label: '61–90 days' },
  { id: 'over', label: 'Over 90' },
];
/** The aging bucket of a bill due on `due`, on `asOf`. */
export function agingBucket(due, asOf) {
  const late = isDay(due) ? daysBetween(due, asOf) : 0;
  if (late <= 0) return 'current';
  if (late <= 30) return 'd30';
  if (late <= 60) return 'd60';
  if (late <= 90) return 'd90';
  return 'over';
}
const zeroBuckets = () => Object.fromEntries(AGING_BUCKETS.map((b) => [b.id, 0]));

/** A bill still to pay: open, a bill (not a receipt), not deleted, not already in a payment run. */
export const payable = (b) => Boolean(b) && !b.deleted && billOutstanding(b) && !b.payment?.paymentId;

/**
 * Accounts payable aging on `asOf`: one row per supplier with its open bills (oldest due first), the
 * amounts by bucket (by due date, or the bill date when there is none) and totals. Supplier credits
 * (negative bills) count against the supplier.
 */
export function apAging(bills, vendors, asOf) {
  const byVendor = new Map((vendors || []).map((v) => [v.id, v]));
  const rows = new Map();
  const totals = zeroBuckets();
  for (const b of bills || []) {
    if (!payable(b)) continue;
    const cents = billTotals(b).totalCents;
    if (!cents) continue;
    const due = b.dueDate || b.date || null;
    const bucket = agingBucket(due, asOf);
    const key = b.vendorId || '';
    if (!rows.has(key)) rows.set(key, { vendorId: b.vendorId || null, name: vendorName(byVendor.get(b.vendorId)), buckets: zeroBuckets(), totalCents: 0, bills: [] });
    const r = rows.get(key);
    r.buckets[bucket] += cents; r.totalCents += cents; totals[bucket] += cents;
    r.bills.push({ id: b.id, number: b.number || '', date: b.date || null, dueDate: due, cents, bucket, daysLate: isDay(due) ? Math.max(0, daysBetween(due, asOf)) : 0 });
  }
  const list = [...rows.values()].map((r) => ({ ...r, bills: r.bills.sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')) || String(a.number).localeCompare(String(b.number))) }))
    .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name));
  return { asOf, rows: list, totals, totalCents: Object.values(totals).reduce((s, v) => s + v, 0) };
}

/**
 * Selected bills grouped into one payment per supplier: [{ vendorId, bills, totalCents }], plus the
 * suppliers whose selection adds up to zero or less (a credit bigger than the bills): those can't be
 * paid by cheque and are returned in `problems`.
 */
export function payRunGroups(bills) {
  const by = new Map();
  for (const b of bills || []) {
    const key = b.vendorId || '';
    if (!by.has(key)) by.set(key, { vendorId: b.vendorId || null, bills: [], totalCents: 0 });
    const g = by.get(key);
    const cents = billTotals(b).totalCents;
    g.bills.push({ id: b.id, number: b.number || '', date: b.date || null, dueDate: b.dueDate || null, cents });
    g.totalCents += cents;
  }
  const groups = [...by.values()];
  return { groups: groups.filter((g) => g.totalCents > 0 && g.vendorId), problems: groups.filter((g) => g.totalCents <= 0 || !g.vendorId) };
}

/** The entry one payment posts: Dr Accounts payable (the supplier), Cr the account it was paid from. */
export function payRunLines({ vendorId, totalCents, accountId }) {
  return [{ key: 'ap', cents: int(totalCents), vendorId: vendorId || null }, { accountId, cents: -int(totalCents), vendorId: vendorId || null }];
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]) {
    if (n >= size) return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ''}`;
  }
  return String(n);
}
/** A cheque's amount in words: 'One thousand two hundred thirty-four and 56/100 dollars'. */
export function amountInWords(cents) {
  const c = Math.abs(int(cents));
  const s = `${words(Math.floor(c / 100))} and ${String(c % 100).padStart(2, '0')}/100 dollars`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---- bank statements ------------------------------------------------------------------------------

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const validDay = (y, m, d) => {
  if (!(y > 1900 && y < 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
};
/**
 * A statement date to 'YYYY-MM-DD': 2026-11-03, 20261103 (OFX), 11/03/2026 (month first, as Canadian
 * bank exports write it, unless the first number is over 12), 3-Nov-2026, Nov 3, 2026. A spreadsheet
 * serial date (45964) counts from 1899-12-30. Unreadable → null.
 */
export function parseDay(v) {
  const s = String(v ?? '').trim();
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return validDay(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{4})(\d{2})(\d{2})/.exec(s))) return validDay(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s))) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    const a = +m[1], b = +m[2];
    return a > 12 ? validDay(y, b, a) : validDay(y, a, b);
  }
  if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*\.?[\s-,]+(\d{4})$/.exec(s)) && MONTHS[m[2].toLowerCase()]) return validDay(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  if ((m = /^([A-Za-z]{3,4})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s)) && MONTHS[m[1].toLowerCase()]) return validDay(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  if (/^\d{5}(\.\d+)?$/.test(s)) return addDays('1899-12-30', Math.floor(Number(s)));
  return null;
}
/** '1,234.56', '(12.00)', '-12', '$45.00 CR' → signed cents; blank → null. */
export function parseAmount(v) {
  if (v == null) return null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR$/i.test(s)) { neg = true; s = s.replace(/\s*DR$/i, ''); }
  s = s.replace(/\s*CR$/i, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  s = s.replace(/[$,\s]/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return neg ? -c : c;
}
const head = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const findCol = (h, re) => h.findIndex((x) => re.test(x));

/**
 * A bank or card statement export (rows of cells, from lib/csv.js) → [{ date, description, cents, ref }],
 * cents signed money in (+) / money out (−) as the statement shows them. Reads:
 *   - a header row with Date and either Amount (RBC's "CAD$") or Debit/Withdrawal and Credit/Deposit;
 *   - TD's and CIBC's headerless exports: date, description, money out, money in[, balance].
 * Rows without a date or an amount (balances, totals) are skipped.
 */
export function statementFromRows(rows) {
  const list = (rows || []).filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim()));
  let at = -1, iDate = -1, iDesc = [], iAmt = -1, iOut = -1, iIn = -1, iRef = -1;
  for (let i = 0; i < Math.min(list.length, 30); i++) {
    const h = list[i].map(head);
    const d = findCol(h, /^(transaction |posting |posted |trans\.? )?date$|^date posted$/);
    if (d < 0) continue;
    const amt = findCol(h, /^(amount|cad\$|cad|transaction amount|amount \(cad\))$/);
    const out = findCol(h, /^(debit|debits|withdrawals?|withdrawal amount|money out|paid out|debit amount)$/);
    const inn = findCol(h, /^(credit|credits|deposits?|deposit amount|money in|paid in|credit amount)$/);
    if (amt < 0 && (out < 0 || inn < 0)) continue;
    at = i; iDate = d; iAmt = amt; iOut = out; iIn = inn;
    iDesc = h.map((x, j) => (/^(description|description \d|details|payee|memo|transaction|name|merchant|narrative)$/.test(x) ? j : -1)).filter((j) => j >= 0);
    iRef = findCol(h, /^(cheque number|cheque #|check number|reference|ref|fitid)$/);
    break;
  }
  const out = [];
  if (at >= 0) {
    for (const r of list.slice(at + 1)) {
      const date = parseDay(r[iDate]);
      if (!date) continue;
      let cents = null;
      if (iAmt >= 0) cents = parseAmount(r[iAmt]);
      else {
        const o = parseAmount(r[iOut]), n = parseAmount(r[iIn]);
        if (o != null || n != null) cents = (n || 0) - Math.abs(o || 0);
      }
      if (!cents) continue;
      out.push({ date, description: iDesc.map((j) => String(r[j] ?? '').trim()).filter(Boolean).join(' · ').slice(0, 300), cents, ref: iRef >= 0 ? String(r[iRef] ?? '').trim().slice(0, 64) || null : null });
    }
  } else {
    // Headerless: date, description, out, in[, balance].
    for (const r of list) {
      const date = parseDay(r[0]);
      if (!date || r.length < 4) continue;
      const o = parseAmount(r[2]), n = parseAmount(r[3]);
      if (o == null && n == null) continue;
      const cents = (n || 0) - Math.abs(o || 0);
      if (!cents) continue;
      out.push({ date, description: String(r[1] ?? '').trim().slice(0, 300), cents, ref: null });
    }
  }
  if (!out.length) throw new Error('No transactions found. Export the account activity as CSV (or OFX/QFX) from online banking, with a Date column and the amounts.');
  return out;
}

/** An OFX/QFX/QBO download (what "Download for QuickBooks/Quicken" gives) → statement lines. */
export function statementFromOfx(text) {
  const out = [];
  const tag = (block, name) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block); return m ? m[1].trim() : ''; };
  for (const m of String(text || '').matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)) {
    const b = m[1];
    const date = parseDay(tag(b, 'DTPOSTED'));
    const cents = parseAmount(tag(b, 'TRNAMT'));
    if (!date || !cents) continue;
    const description = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' · ').replace(/&amp;/g, '&').slice(0, 300);
    out.push({ date, description, cents, ref: (tag(b, 'FITID') || tag(b, 'CHECKNUM')).slice(0, 64) || null });
  }
  if (!out.length) throw new Error('No transactions found in that OFX/QFX file.');
  return out;
}

/** A key that stays the same when the same statement is imported twice (the bank's id, or the line itself). */
export function statementKeys(lines) {
  const seen = new Map();
  return lines.map((l) => {
    const base = [l.ref || '', l.date, l.cents, String(l.description || '').toLowerCase().replace(/\s+/g, ' ')].join('|');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { ...l, dedupe: `${base}#${n}`.slice(0, 200) };
  });
}

/**
 * Match statement lines to ledger lines on the same account: same amount, closest date within `days`
 * (a cheque clears days after it is written). One to one; the earliest statement lines pick first.
 * statement: [{ id, date, cents }] (money in +); ledger: [{ id, date, cents }] (debit +, which for a
 * bank account is money in). Returns [{ bankLineId, lineId }].
 */
export function autoMatch(statement, ledger, { days = 10 } = {}) {
  const free = [...ledger];
  const out = [];
  for (const s of [...statement].sort((a, b) => a.date.localeCompare(b.date))) {
    let best = -1, gap = Infinity;
    free.forEach((l, i) => {
      if (int(l.cents) !== int(s.cents)) return;
      const g = Math.abs(daysBetween(l.date, s.date));
      if (g <= days && g < gap) { best = i; gap = g; }
    });
    if (best >= 0) { out.push({ bankLineId: s.id, lineId: free[best].id }); free.splice(best, 1); }
  }
  return out;
}

/**
 * Where a reconciliation stands. Balances are shown in the account's normal direction (a bank
 * account's money, a card's amount owed). previousCents: everything cleared in finished
 * reconciliations; clearedCents: what is ticked in this one (both signed ledger cents).
 */
export function recSummary({ accountType, previousCents = 0, clearedCents = 0, statementCents = 0 }) {
  const nat = (c) => (DEBIT_NORMAL.has(accountType) ? int(c) : -int(c));
  const opening = nat(previousCents);
  const cleared = nat(int(previousCents) + int(clearedCents));
  return { openingCents: opening, clearedCents: cleared, statementCents: int(statementCents), differenceCents: int(statementCents) - cleared, balanced: int(statementCents) === cleared };
}

// ---- sales tax returns ----------------------------------------------------------------------------

/**
 * The returns Fishtape files, and the accounts behind them. collected: tax charged on sales (a
 * liability); credits: tax paid on purchases you get back (input tax credits / refunds); owing: where
 * a filed return's net tax waits until it is paid (or refunded).
 */
export const TAX_KINDS = {
  gst: { label: 'GST/HST', agency: 'CRA', collected: 'tax.gst', credits: 'tax.itc', owing: 'tax.remit.gst' },
  pst: { label: 'PST / RST', agency: 'the province', collected: 'tax.pst', credits: null, owing: 'tax.remit.pst' },
  qst: { label: 'QST', agency: 'Revenu Québec', collected: 'tax.qst', credits: 'tax.itr', owing: 'tax.remit.qst' },
};
/** Ledger lines a tax return or its payment posted (left out of a return's "this period" figures). */
const TAX_SOURCES = /^(taxreturn|taxpay):/;

/**
 * A return for `kind` over from..to from the ledger. The amounts filed are the tax accounts' balances
 * at the end of the period: everything charged and claimed that no earlier return moved, so a late
 * entry from a filed period is picked up by the next return instead of being lost. The period's own
 * activity is shown beside it, and the difference as "from earlier periods".
 * accounts: [{ id, key, type }]; lines: [{ accountId, cents, date, source }].
 * Returns CRA's line numbers for GST/HST (101 sales, 105 tax collected, 108 ITCs, 109 net tax).
 */
export function taxReturn(kind, accounts, lines, { from, to }) {
  const k = TAX_KINDS[kind];
  if (!k) throw new Error('Unknown return.');
  const ids = (key) => new Set(accounts.filter((a) => a.key === key).map((a) => a.id));
  const collectedIds = ids(k.collected), creditIds = k.credits ? ids(k.credits) : new Set();
  const income = new Set(accounts.filter((a) => a.type === 'income').map((a) => a.id));
  let collected = 0, credits = 0, periodCollected = 0, periodCredits = 0, sales = 0;
  for (const l of lines) {
    if (!l.date || l.date > to) continue;
    const c = int(l.cents);
    const inPeriod = l.date >= from && !TAX_SOURCES.test(String(l.source || ''));
    if (collectedIds.has(l.accountId)) { collected -= c; if (inPeriod) periodCollected -= c; }
    if (creditIds.has(l.accountId)) { credits += c; if (inPeriod) periodCredits += c; }
    if (income.has(l.accountId) && l.date >= from && l.source !== 'yearend') sales -= c;
  }
  const net = collected - credits;
  const out = {
    kind, label: k.label, agency: k.agency, from, to,
    salesCents: sales, collectedCents: collected, creditsCents: credits, netCents: net,
    periodCollectedCents: periodCollected, periodCreditsCents: periodCredits,
    earlierCents: (collected - periodCollected) - (credits - periodCredits),
  };
  out.lines = kind === 'gst'
    ? [
      { line: '101', label: 'Sales and other revenue', cents: sales },
      { line: '105', label: 'GST/HST collected or collectible', cents: collected },
      { line: '108', label: 'Input tax credits (ITCs)', cents: credits },
      { line: '109', label: net < 0 ? 'Net tax (a refund)' : 'Net tax', cents: net },
    ]
    : [
      { line: '', label: 'Taxable sales and other revenue', cents: sales },
      { line: '', label: `${k.label} collected`, cents: collected },
      ...(k.credits ? [{ line: '', label: 'Input tax refunds', cents: credits }] : []),
      { line: '', label: net < 0 ? 'Refund due' : 'To remit', cents: net },
    ];
  return out;
}

/**
 * Filing a return: Dr the tax collected, Cr the credits claimed, and the net to "owing (filed
 * returns)" until it is paid: Cr when you owe, Dr when a refund is due.
 */
export function taxFilingLines(kind, r) {
  const k = TAX_KINDS[kind];
  const lines = [{ key: k.collected, cents: int(r.collectedCents) }];
  if (k.credits) lines.push({ key: k.credits, cents: -int(r.creditsCents) });
  lines.push({ key: k.owing, cents: -int(r.netCents) });
  return compact(lines);
}
/** Paying (or receiving the refund of) a filed return: Dr owing, Cr the bank (signs flip for a refund). */
export function taxPaymentLines(kind, netCents, accountId) {
  return compact([{ key: TAX_KINDS[kind].owing, cents: int(netCents) }, { accountId, cents: -int(netCents) }]);
}

/** The usual filing periods: the month, quarter or year that ends on or before `day`. */
export function taxPeriods(day, fiscalYearStart = '01-01') {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const monthStart = (yy, mm) => `${yy}-${pad(mm)}-01`;
  const lastDay = (yy, mm) => addDays(mm === 12 ? `${yy + 1}-01-01` : monthStart(yy, mm + 1), -1);
  const prevM = m === 1 ? [y - 1, 12] : [y, m - 1];
  const q = Math.floor((m - 1) / 3); // this quarter (calendar)
  const pq = q === 0 ? [y - 1, 3] : [y, q - 1];
  // The last fiscal year that ended before `day`: it starts on fiscalYearStart of year Y - 1.
  const Y = addDays(`${y}-${fiscalYearStart}`, -1) < day ? y : y - 1;
  return [
    { id: 'month', label: 'Last month', from: monthStart(prevM[0], prevM[1]), to: lastDay(prevM[0], prevM[1]) },
    { id: 'quarter', label: 'Last quarter', from: monthStart(pq[0], pq[1] * 3 + 1), to: lastDay(pq[0], pq[1] * 3 + 3) },
    { id: 'year', label: 'Last fiscal year', from: `${Y - 1}-${fiscalYearStart}`, to: addDays(`${Y}-${fiscalYearStart}`, -1) },
  ];
}

// ---- year end -------------------------------------------------------------------------------------

/**
 * Closing a fiscal year that ends on `through`: every income, cost of sales and expense account's
 * balance up to that day (all years not closed yet; earlier closes already zeroed theirs) goes to
 * retained earnings. Returns { lines (signed, by accountId, plus the 'retained' key), netCents }:
 * netCents is the profit closed (a loss is negative).
 */
export function yearEndLines(accounts, lines, { through }) {
  const pl = new Set(accounts.filter((a) => ['income', 'cogs', 'expense'].includes(a.type)).map((a) => a.id));
  const bal = new Map();
  for (const l of lines) {
    if (!pl.has(l.accountId) || !l.date || l.date > through) continue;
    bal.set(l.accountId, (bal.get(l.accountId) || 0) + int(l.cents));
  }
  const out = [];
  for (const [accountId, c] of bal) if (c) out.push({ accountId, cents: -c });
  const net = -[...bal.values()].reduce((s, c) => s + c, 0);
  if (out.length) out.push({ key: 'retained', cents: -sumCents(out) });
  return { lines: out, netCents: net };
}

/** Is `day` the last day of a fiscal year that starts on fiscalYearStart ('MM-DD')? */
export const isFiscalYearEnd = (day, fiscalYearStart = '01-01') => isDay(day) && addDays(day, 1).slice(5) === fiscalYearStart;

/**
 * The fiscal year ends from the one just before the ledger's start date (its profit is in the opening
 * balances) up to the last one finished before `today`, newest first, for the year-end picker.
 */
export function fiscalYearEnds(startDate, fiscalYearStart = '01-01', today) {
  if (!isDay(startDate) || !isDay(today)) return [];
  const out = [];
  let y = Number(startDate.slice(0, 4)) - 1;
  for (let i = 0; i < 60; i++, y++) {
    const end = addDays(`${y + 1}-${fiscalYearStart}`, -1);
    if (end < addDays(startDate, -1)) continue;
    if (end >= today) break;
    out.push(end);
  }
  return out.reverse();
}
