// Fishtape Books on the server (docs/releases/accounting-gl.md, migration 0189). The posting rules are
// pure and shared (electrical-app/js/lib/ledger.js); this file keeps the ledger in step with the records:
//
//   syncRecord   after every write of an invoice, payment or bill (services/records.js afterWrite): the
//                entry the record should have now vs the last one it posted. Same → nothing. Different →
//                a reversal of the old entry and a new one. Nothing posted is ever changed.
//   syncAll      the same for every record from the start date (turning the ledger on, "Re-post").
//   postEntry    one balanced entry with its lines (the table trigger checks the balance at commit).
//
// Dates in a closed period (books lock) move to the first open day, like every other late posting.
// A record that can't post (a missing account) is noted in gl_problems instead of failing the write.
import { ApiError } from '../errors.js';
import { DEFAULT_CHART, compact, postingsFor, sourcesFor, samePosting, reverseLines, sumCents, LEDGER_COLLECTIONS } from '../../../electrical-app/js/lib/ledger.js';
import { addDay } from '../../../electrical-app/js/lib/closing.js';
import { loadLocks } from './period-lock.js';

const TABLES = { invoices: 'invoices', payments: 'payments', bills: 'bills' };
const ISO = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

/** The company's ledger settings (defaults when never set up). */
export async function ledgerSettings(tx) {
  const r = (await tx.query("SELECT enabled, to_char(start_date, 'YYYY-MM-DD') AS start_date, fiscal_year_start FROM gl_settings WHERE tenant_id = $1", [tx.tenantId])).rows[0];
  return { enabled: Boolean(r?.enabled), startDate: r?.start_date || null, fiscalYearStart: r?.fiscal_year_start || '01-01' };
}

/** Add the default chart's accounts that are missing (by key). Returns how many were added. */
export async function ensureChart(tx) {
  const have = new Set((await tx.query('SELECT key, number FROM gl_accounts WHERE tenant_id = $1', [tx.tenantId])).rows.flatMap((r) => [`k:${r.key}`, `n:${r.number}`]));
  let added = 0;
  for (const a of DEFAULT_CHART) {
    if (have.has(`k:${a.key}`)) continue;
    const number = have.has(`n:${a.number}`) ? null : a.number;
    await tx.query('INSERT INTO gl_accounts (tenant_id, number, name, type, key) VALUES ($1, $2, $3, $4, $5)', [tx.tenantId, number, a.name, a.type, a.key]);
    added++;
  }
  return added;
}

export async function accountsByKey(tx) {
  const rows = (await tx.query('SELECT id, key FROM gl_accounts WHERE tenant_id = $1 AND key IS NOT NULL', [tx.tenantId])).rows;
  return new Map(rows.map((r) => [r.key, r.id]));
}

/** The first day a new entry may carry: after the books lock. */
async function openDate(tx, date) {
  const locks = await loadLocks(tx);
  const through = locks.booksThrough;
  return through && date <= through ? addDay(through, 1) : date;
}

/**
 * Post one entry. lines: [{ key | accountId, cents (debit +), jobId, clientId, vendorId, memo }].
 * Throws ApiError 422 when a key has no account or the lines don't balance. A date in the closed
 * period moves to the first open day, except with exactDate (the year-end close and its reopening,
 * which belong on the year's last day whatever is closed).
 */
export async function postEntry(tx, { date, memo = '', source, reverses = null, lines, postedBy = null, actor = 'system', keys = null, exactDate = false }) {
  const byKey = keys || await accountsByKey(tx);
  const resolved = compact(lines).map((l) => {
    const accountId = l.accountId || byKey.get(l.key);
    if (!accountId) throw new ApiError(422, 'ledger_account_missing', `No account in the chart for "${l.key}". Add it (Accounting → Accounts) or turn the ledger on again to restore the defaults.`);
    return { ...l, accountId };
  });
  if (resolved.length < 2 || sumCents(resolved) !== 0) throw new ApiError(422, 'ledger_unbalanced', 'The entry does not balance.');
  const d = exactDate ? date : await openDate(tx, date);
  const e = (await tx.query(
    'INSERT INTO gl_entries (tenant_id, date, memo, source, reverses, posted_by, actor) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, to_char(date, \'YYYY-MM-DD\') AS date',
    [tx.tenantId, d, String(memo).slice(0, 500), source, reverses, postedBy, actor])).rows[0];
  for (const l of resolved) {
    await tx.query('INSERT INTO gl_lines (tenant_id, entry_id, account_id, cents, job_id, client_id, vendor_id, memo) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [tx.tenantId, e.id, l.accountId, l.cents, l.jobId || null, l.clientId || null, l.vendorId || null, l.memo ? String(l.memo).slice(0, 300) : null]);
  }
  return e;
}

/**
 * Reverse one entry (all its lines, signs flipped) under the same source. Returns the reversal, or
 * null when it was reversed already.
 */
export async function reverseEntry(tx, entryId, { date = null, memo = null, postedBy = null, actor = 'user', exactDate = false } = {}) {
  const e = (await tx.query("SELECT id, source, memo, to_char(date, 'YYYY-MM-DD') AS date FROM gl_entries WHERE tenant_id = $1 AND id = $2", [tx.tenantId, entryId])).rows[0];
  if (!e) return null;
  if ((await tx.query('SELECT 1 FROM gl_entries WHERE reverses = $1', [e.id])).rows[0]) return null;
  const lines = (await tx.query('SELECT account_id, cents::bigint AS cents, job_id, client_id, vendor_id FROM gl_lines WHERE entry_id = $1', [e.id])).rows
    .map((l) => ({ accountId: l.account_id, cents: -Number(l.cents), jobId: l.job_id, clientId: l.client_id, vendorId: l.vendor_id }));
  return postEntry(tx, { date: date || e.date, memo: (memo || `Reversal of: ${e.memo}`).slice(0, 500), source: e.source, reverses: e.id, lines, postedBy, actor, exactDate });
}

/** The live (not reversed) entry a source posted last, with its lines by key, or null. */
async function liveEntry(tx, source) {
  const e = (await tx.query(
    `SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS date FROM gl_entries e
      WHERE e.tenant_id = $1 AND e.source = $2 AND e.reverses IS NULL
        AND NOT EXISTS (SELECT 1 FROM gl_entries r WHERE r.reverses = e.id)
      ORDER BY e.seq DESC LIMIT 1`, [tx.tenantId, source])).rows[0];
  if (!e) return null;
  const lines = (await tx.query(
    `SELECT l.account_id, a.key, l.cents::bigint AS cents, l.job_id, l.client_id, l.vendor_id
       FROM gl_lines l JOIN gl_accounts a ON a.id = l.account_id WHERE l.entry_id = $1`, [e.id])).rows;
  return { id: e.id, date: e.date, lines: lines.map((l) => ({ key: l.key || undefined, accountId: l.key ? undefined : l.account_id, cents: Number(l.cents), jobId: l.job_id, clientId: l.client_id, vendorId: l.vendor_id })) };
}

/**
 * Bring one record's postings in step with the record. `rec` is its data (null when deleted).
 * Returns { posted, reversed, unchanged }.
 */
export async function syncRecord(tx, coll, id, rec, { settings = null, keys = null, who = null } = {}) {
  const out = { posted: 0, reversed: 0, unchanged: 0 };
  if (!LEDGER_COLLECTIONS.includes(coll)) return out;
  const s = settings || await ledgerSettings(tx);
  if (!s.enabled || !s.startDate) return out;
  const byKey = keys || await accountsByKey(tx);
  const want = new Map(postingsFor(coll, rec ? { ...rec, id } : null).filter((p) => p.date && p.date >= s.startDate).map((p) => [p.source, p]));
  for (const source of sourcesFor(coll, id)) {
    const have = await liveEntry(tx, source);
    const next = want.get(source) || null;
    if (have && next && samePosting({ date: have.date, lines: have.lines }, next)) { out.unchanged++; continue; }
    if (have) {
      await postEntry(tx, { date: have.date, memo: `Reversal: ${next ? 'changed' : 'removed'} ${source.split(':')[0]}`, source, reverses: have.id, lines: reverseLines(have.lines), keys: byKey, actor: who?.actor ? `${who.actor.type}:${who.actor.id ?? ''}` : 'system' });
      out.reversed++;
    }
    if (next) {
      await postEntry(tx, { date: next.date, memo: next.memo, source, lines: next.lines, keys: byKey, actor: who?.actor ? `${who.actor.type}:${who.actor.id ?? ''}` : 'system' });
      out.posted++;
    }
  }
  await tx.query('DELETE FROM gl_problems WHERE tenant_id = $1 AND source = ANY($2)', [tx.tenantId, sourcesFor(coll, id)]);
  return out;
}

/**
 * The write hook (services/records.js afterWrite): never fails the business write. A record that can't
 * post is noted in gl_problems (shown on the Accounting screen; "Re-post" tries again).
 */
export async function afterLedgerWrite(tx, coll, id, after, who) {
  if (!LEDGER_COLLECTIONS.includes(coll)) return;
  let s;
  try { s = await ledgerSettings(tx); } catch { return; }
  if (!s.enabled) return;
  await tx.query('SAVEPOINT ledger_post');
  try {
    await syncRecord(tx, coll, id, after, { settings: s, who });
    await tx.query('RELEASE SAVEPOINT ledger_post');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT ledger_post');
    const source = sourcesFor(coll, id)[0];
    await tx.query(
      `INSERT INTO gl_problems (tenant_id, source, message) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, source) DO UPDATE SET message = EXCLUDED.message, at = now()`,
      [tx.tenantId, source, String(e?.message || 'Could not post to the ledger.').slice(0, 500)]);
  }
}

/** Re-post every invoice, payment and bill (turning the ledger on; "Re-post everything"). */
export async function syncAll(tx, { who = null } = {}) {
  const s = await ledgerSettings(tx);
  const totals = { posted: 0, reversed: 0, unchanged: 0, problems: 0 };
  if (!s.enabled) return totals;
  const keys = await accountsByKey(tx);
  for (const coll of LEDGER_COLLECTIONS) {
    const { rows } = await tx.query(`SELECT id, data, deleted_at FROM ${TABLES[coll]} WHERE tenant_id = $1 ORDER BY created_at, id`, [tx.tenantId]);
    for (const r of rows) {
      await tx.query('SAVEPOINT ledger_all');
      try {
        const o = await syncRecord(tx, coll, r.id, r.deleted_at ? null : r.data, { settings: s, keys, who });
        totals.posted += o.posted; totals.reversed += o.reversed; totals.unchanged += o.unchanged;
        await tx.query('RELEASE SAVEPOINT ledger_all');
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT ledger_all');
        totals.problems++;
        await tx.query(
          `INSERT INTO gl_problems (tenant_id, source, message) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, source) DO UPDATE SET message = EXCLUDED.message, at = now()`,
          [tx.tenantId, sourcesFor(coll, r.id)[0], String(e?.message || 'Could not post.').slice(0, 500)]);
      }
    }
  }
  return totals;
}

/** Every ledger line with its entry's date (for the reports), optionally up to a date. */
export async function ledgerLines(tx, { to = null } = {}) {
  const { rows } = await tx.query(
    `SELECT l.id, l.account_id, l.cents::bigint AS cents, to_char(e.date, 'YYYY-MM-DD') AS date, e.id AS entry_id, e.memo, e.source, e.seq
       FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id
      WHERE l.tenant_id = $1 AND ($2::date IS NULL OR e.date <= $2::date)
      ORDER BY e.date, e.seq`, [tx.tenantId, to]);
  return rows.map((r) => ({ id: Number(r.id), accountId: r.account_id, cents: Number(r.cents), date: r.date, entryId: r.entry_id, memo: r.memo, source: r.source }));
}

export async function ledgerAccounts(tx) {
  const { rows } = await tx.query('SELECT id, number, name, type, key, active, description FROM gl_accounts WHERE tenant_id = $1', [tx.tenantId]);
  return rows;
}

export { ISO };
