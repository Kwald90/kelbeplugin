// Fishtape Books API (docs/releases/accounting-gl.md, migration 0189): the chart of accounts, the
// journal, opening balances and the reports. The office reads (invoices permission, a signed-in session,
// never an API key or a crew PIN); anything that writes to the books (turning it on, manual and opening
// entries, reversals, re-posting) needs an owner or admin who passed two-step sign-in. Every write is in
// the company's audit log. Business records post themselves (services/ledger.js afterLedgerWrite).
import { ApiError, badRequest, forbidden, notFound } from '../../errors.js';
import { appendAudit } from '../../services/audit.js';
import { ensureChart, ledgerAccounts, ledgerLines, ledgerSettings, postEntry, syncAll } from '../../services/ledger.js';
import {
  trialBalance, profitAndLoss, balanceSheet, accountDetail, kpis, natural, balances, manualEntryProblems, openingFromTrialBalance,
  typeFromQuickBooks, ACCOUNT_TYPES, reverseLines,
} from '../../../../electrical-app/js/lib/ledger.js';
import { errorResponses, tenantCtx, who } from '../util.js';

const tags = ['ledger'];
const DAY = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const UUID = { type: 'string', format: 'uuid' };
const idParam = { type: 'object', required: ['id'], properties: { id: UUID } };
const ADMIN_ROLES = ['owner', 'admin'];
const MAX_LINES = 200;
const today = () => new Date().toISOString().slice(0, 10);

const sessionOf = (p) => p?.kind === 'session' && !p.crew;
export function requireReader(req) {
  const p = req.principal;
  if (!sessionOf(p) || !p.perms.has('invoices')) throw forbidden('Accounting is for the office, signed in.');
}
export function requireBooksAdmin(req) {
  const p = req.principal;
  if (!sessionOf(p) || !ADMIN_ROLES.includes(p.role)) throw forbidden('Only an owner or admin can change the books.');
  if (!req.auth?.session?.mfa_verified_at) throw new ApiError(403, 'mfa_required', 'Turn on and verify two-step sign-in to change the books.', { mfa: 'enrol', link: '#/account' });
}
const ACCOUNT_BODY = {
  type: 'object', additionalProperties: false,
  properties: {
    number: { type: ['string', 'null'], maxLength: 20, pattern: '^([A-Za-z0-9][A-Za-z0-9.-]{0,19})?$' },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    type: { type: 'string', enum: ACCOUNT_TYPES },
    active: { type: 'boolean' },
    description: { type: ['string', 'null'], maxLength: 500 },
  },
};

/** The first day of the fiscal year that contains `day`. */
export function yearStartFor(day, fiscalYearStart = '01-01') {
  const [y] = day.split('-').map(Number);
  const start = `${y}-${fiscalYearStart}`;
  return start <= day ? start : `${y - 1}-${fiscalYearStart}`;
}

/** @param {import('fastify').FastifyInstance} app */
export default async function ledgerRoutes(app, { db }) {
  const inTenant = (req, fn, opts) => db.withTenant(tenantCtx(req.principal), fn, opts);
  const cfg = { auth: 'tenant', apiKey: false };
  const audit = (tx, req, action, recordId, summary, meta) => appendAudit(tx, tx.tenantId, { ...who(req), action, collection: 'ledger', recordId, summary: String(summary).slice(0, 400), meta: meta || null });
  const accountView = (a, bal) => ({ id: a.id, number: a.number, name: a.name, type: a.type, key: a.key, active: a.active, description: a.description || '', balanceCents: natural(a, bal?.get(a.id) || 0) });

  async function status(tx) {
    const s = await ledgerSettings(tx);
    const n = (await tx.query('SELECT (SELECT count(*) FROM gl_accounts WHERE tenant_id = $1)::int AS a, (SELECT count(*) FROM gl_entries WHERE tenant_id = $1)::int AS e', [tx.tenantId])).rows[0];
    const problems = (await tx.query("SELECT source, message, to_char(at, 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS at FROM gl_problems WHERE tenant_id = $1 ORDER BY at DESC LIMIT 100", [tx.tenantId])).rows;
    const lock = (await tx.query("SELECT to_char(through, 'YYYY-MM-DD') AS through FROM period_locks WHERE tenant_id = $1 AND kind = 'books' ORDER BY id DESC LIMIT 1", [tx.tenantId])).rows[0];
    return { ...s, accountCount: n.a, entryCount: n.e, problems, booksThrough: lock?.through || null };
  }

  app.get('/api/v1/ledger/status', { config: cfg, schema: { tags, summary: 'Whether the ledger is on, from when, counts and posting problems', response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, (tx) => status(tx));
  });

  app.post('/api/v1/ledger/setup', {
    config: cfg,
    schema: { tags, summary: 'Turn the ledger on from a start date (adds the default chart if missing, posts every record from that date)', body: { type: 'object', additionalProperties: false, required: ['startDate'], properties: { startDate: DAY, fiscalYearStart: { type: 'string', pattern: '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const added = await ensureChart(tx);
      await tx.query(
        `INSERT INTO gl_settings (tenant_id, enabled, start_date, fiscal_year_start, updated_by) VALUES ($1, true, $2, coalesce($3, '01-01'), $4)
         ON CONFLICT (tenant_id) DO UPDATE SET enabled = true, start_date = EXCLUDED.start_date, fiscal_year_start = coalesce($3, gl_settings.fiscal_year_start), updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [tx.tenantId, req.body.startDate, req.body.fiscalYearStart || null, req.principal.userId || null]);
      const posted = await syncAll(tx, { who: who(req) });
      await audit(tx, req, 'ledger.setup', 'settings', `Ledger on from ${req.body.startDate}: ${added} accounts added, ${posted.posted} entries posted`, { startDate: req.body.startDate, added, ...posted });
      return { ...(await status(tx)), sync: posted };
    }, { write: true });
  });

  // ---- accounts ----

  app.get('/api/v1/ledger/accounts', { config: cfg, schema: { tags, summary: 'The chart of accounts with balances today', response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const accounts = await ledgerAccounts(tx);
      const bal = balances(await ledgerLines(tx, { to: today() }));
      return { accounts: accounts.map((a) => accountView(a, bal)) };
    });
  });

  app.post('/api/v1/ledger/accounts', { config: cfg, schema: { tags, summary: 'Add an account', body: { ...ACCOUNT_BODY, required: ['name', 'type'] }, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    const b = req.body;
    return inTenant(req, async (tx) => {
      try {
        const a = (await tx.query('INSERT INTO gl_accounts (tenant_id, number, name, type, active, description) VALUES ($1, $2, $3, $4, coalesce($5, true), $6) RETURNING *',
          [tx.tenantId, b.number || null, b.name.trim(), b.type, b.active ?? null, b.description || null])).rows[0];
        await audit(tx, req, 'ledger.account.create', a.id, `Account added: ${[a.number, a.name].filter(Boolean).join(' ')}`);
        return { account: accountView(a) };
      } catch (e) {
        if (e.code === '23505') throw new ApiError(409, 'duplicate_number', `Account number ${b.number} is already used.`);
        throw e;
      }
    }, { write: true });
  });

  app.patch('/api/v1/ledger/accounts/:id', { config: cfg, schema: { tags, summary: 'Rename, renumber or deactivate an account (its type is fixed once it has entries)', params: idParam, body: ACCOUNT_BODY, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    const b = req.body;
    return inTenant(req, async (tx) => {
      const cur = (await tx.query('SELECT * FROM gl_accounts WHERE tenant_id = $1 AND id = $2', [tx.tenantId, req.params.id])).rows[0];
      if (!cur) throw notFound('No such account.');
      if (b.type && b.type !== cur.type) {
        const used = (await tx.query('SELECT 1 FROM gl_lines WHERE tenant_id = $1 AND account_id = $2 LIMIT 1', [tx.tenantId, cur.id])).rows[0];
        if (used) throw badRequest('This account has entries, so its type stays. Add a new account and move the balance with a journal entry.');
      }
      if (b.active === false && cur.key) throw badRequest('This account is used by the automatic postings and stays active. Rename it if you like.');
      try {
        const a = (await tx.query(
          `UPDATE gl_accounts SET number = CASE WHEN $3::boolean THEN $4 ELSE number END, name = coalesce($5, name), type = coalesce($6, type), active = coalesce($7, active),
                  description = CASE WHEN $8::boolean THEN $9 ELSE description END, updated_at = now() WHERE id = $1 AND tenant_id = $2 RETURNING *`,
          [cur.id, tx.tenantId, 'number' in b, b.number || null, b.name?.trim() || null, b.type || null, b.active ?? null, 'description' in b, b.description || null])).rows[0];
        await audit(tx, req, 'ledger.account.update', a.id, `Account changed: ${[a.number, a.name].filter(Boolean).join(' ')}`);
        return { account: accountView(a) };
      } catch (e) {
        if (e.code === '23505') throw new ApiError(409, 'duplicate_number', `Account number ${b.number} is already used.`);
        throw e;
      }
    }, { write: true });
  });

  app.post('/api/v1/ledger/accounts/import', {
    config: cfg,
    schema: { tags, summary: 'Add accounts from a QuickBooks or Sage account list (rows of name, number, type, description); existing names and numbers are skipped', body: { type: 'object', additionalProperties: false, required: ['rows'], properties: { rows: { type: 'array', maxItems: 2000, items: { type: 'object', properties: { name: { type: 'string', maxLength: 200 }, number: { type: ['string', 'null'], maxLength: 40 }, type: { type: ['string', 'null'], maxLength: 80 }, description: { type: ['string', 'null'], maxLength: 500 } } } } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const existing = await ledgerAccounts(tx);
      const names = new Set(existing.map((a) => a.name.toLowerCase().trim()));
      const numbers = new Set(existing.map((a) => a.number).filter(Boolean));
      let created = 0; const skipped = [];
      for (const r of req.body.rows) {
        const full = String(r.name || '').trim();
        // QuickBooks writes sub-accounts as "Parent:Child".
        const name = full.split(':').pop().trim().slice(0, 120);
        const type = typeFromQuickBooks(r.type);
        const number = /^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/.test(String(r.number || '').trim()) ? String(r.number).trim() : null;
        if (!name || !type) { skipped.push({ name: full, reason: !name ? 'no name' : `type "${r.type || ''}" not recognised` }); continue; }
        if (names.has(name.toLowerCase()) || (number && numbers.has(number))) { skipped.push({ name: full, reason: 'already in the chart' }); continue; }
        await tx.query('INSERT INTO gl_accounts (tenant_id, number, name, type, description) VALUES ($1, $2, $3, $4, $5)', [tx.tenantId, number, name, type, r.description ? String(r.description).slice(0, 500) : null]);
        names.add(name.toLowerCase()); if (number) numbers.add(number);
        created++;
      }
      await audit(tx, req, 'ledger.account.import', 'chart', `Imported ${created} accounts from an account list (${skipped.length} skipped)`);
      return { created, skipped };
    }, { write: true });
  });

  // ---- journal ----

  async function entriesView(tx, { from = null, to = null, accountId = null, limit = 500, ids = null } = {}) {
    const { rows: entries } = await tx.query(
      `SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS date, e.memo, e.source, e.reverses, e.actor, e.created_at,
              (SELECT r.id FROM gl_entries r WHERE r.reverses = e.id) AS reversed_by, u.display_name AS posted_by_name
         FROM gl_entries e LEFT JOIN users u ON u.id = e.posted_by
        WHERE e.tenant_id = $1 AND ($2::date IS NULL OR e.date >= $2::date) AND ($3::date IS NULL OR e.date <= $3::date)
          AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM gl_lines l WHERE l.entry_id = e.id AND l.account_id = $4::uuid))
          AND ($6::uuid[] IS NULL OR e.id = ANY($6::uuid[]))
        ORDER BY e.date DESC, e.seq DESC LIMIT $5`, [tx.tenantId, from, to, accountId, Math.min(2000, Number(limit) || 500), ids]);
    if (!entries.length) return [];
    const { rows: lines } = await tx.query('SELECT entry_id, account_id, cents::bigint AS cents, job_id, client_id, vendor_id, memo FROM gl_lines WHERE entry_id = ANY($1) ORDER BY id', [entries.map((e) => e.id)]);
    const by = new Map();
    for (const l of lines) { if (!by.has(l.entry_id)) by.set(l.entry_id, []); const c = Number(l.cents); by.get(l.entry_id).push({ accountId: l.account_id, debitCents: c > 0 ? c : 0, creditCents: c < 0 ? -c : 0, jobId: l.job_id, clientId: l.client_id, vendorId: l.vendor_id, memo: l.memo || '' }); }
    return entries.map((e) => ({ id: e.id, date: e.date, memo: e.memo, source: e.source, reverses: e.reverses, reversedBy: e.reversed_by, postedByName: e.posted_by_name || (e.actor === 'system' ? 'Automatic' : e.actor), createdAt: e.created_at, lines: by.get(e.id) || [] }));
  }

  app.get('/api/v1/ledger/entries', {
    config: cfg,
    schema: { tags, summary: 'Journal entries, newest first', querystring: { type: 'object', properties: { from: DAY, to: DAY, accountId: UUID, limit: { type: 'integer', minimum: 1, maximum: 2000 } } }, response: errorResponses },
  }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => ({ entries: await entriesView(tx, req.query) }));
  });

  const ENTRY_BODY = {
    type: 'object', additionalProperties: false, required: ['date', 'memo', 'lines'],
    properties: {
      date: DAY, memo: { type: 'string', maxLength: 500 },
      lines: { type: 'array', minItems: 2, maxItems: MAX_LINES, items: { type: 'object', additionalProperties: false, required: ['accountId'], properties: { accountId: UUID, debitCents: { type: 'integer', minimum: 0 }, creditCents: { type: 'integer', minimum: 0 }, memo: { type: 'string', maxLength: 300 }, jobId: { type: ['string', 'null'], maxLength: 128 } } } },
    },
  };

  app.post('/api/v1/ledger/entries', { config: cfg, schema: { tags, summary: 'Post a manual journal entry (balanced; owner or admin with two-step)', body: ENTRY_BODY, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const ids = new Set((await ledgerAccounts(tx)).filter((a) => a.active).map((a) => a.id));
      const problems = manualEntryProblems(req.body, ids);
      if (problems.length) throw badRequest(problems[0], { problems });
      const lines = req.body.lines.filter((l) => l.debitCents || l.creditCents).map((l) => ({ accountId: l.accountId, cents: (l.debitCents || 0) - (l.creditCents || 0), memo: l.memo || null, jobId: l.jobId || null }));
      const e = await postEntry(tx, { date: req.body.date, memo: req.body.memo.trim(), source: 'manual', lines, postedBy: req.principal.userId || null, actor: 'user' });
      await audit(tx, req, 'ledger.entry.manual', e.id, `Journal entry ${e.date}: ${req.body.memo.trim()}`, { total: lines.filter((l) => l.cents > 0).reduce((s, l) => s + l.cents, 0) });
      return { entry: (await entriesView(tx, { ids: [e.id], limit: 1 }))[0] };
    }, { write: true });
  });

  app.post('/api/v1/ledger/entries/:id/reverse', {
    config: cfg,
    schema: { tags, summary: 'Reverse a manual or opening entry (automatic postings follow their records)', params: idParam, body: { type: 'object', additionalProperties: false, properties: { date: DAY, memo: { type: 'string', maxLength: 500 } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const e = (await tx.query("SELECT id, source, memo, to_char(date, 'YYYY-MM-DD') AS date FROM gl_entries WHERE tenant_id = $1 AND id = $2", [tx.tenantId, req.params.id])).rows[0];
      if (!e) throw notFound('No such entry.');
      if (!['manual', 'opening'].includes(e.source)) throw badRequest('Automatic postings follow their invoice, payment or bill: change or void the record instead.');
      if ((await tx.query('SELECT 1 FROM gl_entries WHERE reverses = $1', [e.id])).rows[0]) throw new ApiError(409, 'already_reversed', 'This entry was already reversed.');
      if ((await tx.query('SELECT 1 FROM gl_entries WHERE id = $1 AND reverses IS NOT NULL', [e.id])).rows[0]) throw badRequest('A reversal is not reversed again; post a new entry.');
      const lines = (await tx.query('SELECT account_id, cents::bigint AS cents, job_id FROM gl_lines WHERE entry_id = $1', [e.id])).rows.map((l) => ({ accountId: l.account_id, cents: Number(l.cents), jobId: l.job_id }));
      const r = await postEntry(tx, { date: req.body.date || today(), memo: (req.body.memo || `Reversal of: ${e.memo}`).slice(0, 500), source: e.source, reverses: e.id, lines: reverseLines(lines), postedBy: req.principal.userId || null, actor: 'user' });
      await audit(tx, req, 'ledger.entry.reverse', r.id, `Reversed the ${e.source} entry of ${e.date}: ${e.memo}`);
      return { entry: (await entriesView(tx, { ids: [r.id], limit: 1 }))[0] };
    }, { write: true });
  });

  app.post('/api/v1/ledger/opening', {
    config: cfg,
    schema: { tags, summary: 'Opening balances from a QuickBooks or Sage trial balance (rows of account, debit, credit); any difference goes to Opening balance equity', body: { type: 'object', additionalProperties: false, required: ['date', 'rows'], properties: { date: DAY, rows: { type: 'array', minItems: 1, maxItems: 2000, items: { type: 'object', properties: { account: { type: 'string', maxLength: 200 }, debit: { type: ['string', 'number', 'null'] }, credit: { type: ['string', 'number', 'null'] } } } } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      await ensureChart(tx);
      const accounts = await ledgerAccounts(tx);
      const o = openingFromTrialBalance(req.body.rows, accounts);
      if (!o.lines.length) throw badRequest('No rows matched an account in the chart. Import the chart from QuickBooks first (Accounts → Import).');
      const opening = accounts.find((a) => a.key === 'opening');
      const lines = [...o.lines];
      if (o.outOfBalanceCents) lines.push({ accountId: opening.id, cents: -o.outOfBalanceCents });
      const e = await postEntry(tx, { date: req.body.date, memo: 'Opening balances', source: 'opening', lines, postedBy: req.principal.userId || null, actor: 'user' });
      await audit(tx, req, 'ledger.entry.opening', e.id, `Opening balances at ${e.date}: ${o.lines.length} accounts${o.missing.length ? `, ${o.missing.length} not matched` : ''}`, { missing: o.missing.length, outOfBalanceCents: o.outOfBalanceCents });
      return { entry: (await entriesView(tx, { ids: [e.id], limit: 1 }))[0], missing: o.missing, outOfBalanceCents: o.outOfBalanceCents };
    }, { write: true });
  });

  app.post('/api/v1/ledger/sync', { config: cfg, schema: { tags, summary: 'Re-post every invoice, payment and bill from the start date (only differences post)', response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const out = await syncAll(tx, { who: who(req) });
      await audit(tx, req, 'ledger.sync', 'all', `Re-posted: ${out.posted} posted, ${out.reversed} reversed, ${out.unchanged} unchanged, ${out.problems} problems`, out);
      return out;
    }, { write: true });
  });

  // ---- reports ----

  const reportData = async (tx, to) => ({ accounts: await ledgerAccounts(tx), lines: await ledgerLines(tx, { to }), settings: await ledgerSettings(tx) });

  app.get('/api/v1/ledger/reports/trial-balance', { config: cfg, schema: { tags, summary: 'Trial balance at a date', querystring: { type: 'object', properties: { asOf: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    const asOf = req.query.asOf || today();
    return inTenant(req, async (tx) => { const d = await reportData(tx, asOf); return { asOf, ...trialBalance(d.accounts, d.lines, { asOf }) }; });
  });

  app.get('/api/v1/ledger/reports/profit-loss', { config: cfg, schema: { tags, summary: 'Income statement for a period (default: this fiscal year to date)', querystring: { type: 'object', properties: { from: DAY, to: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    const to = req.query.to || today();
    return inTenant(req, async (tx) => {
      const d = await reportData(tx, to);
      const from = req.query.from || yearStartFor(to, d.settings.fiscalYearStart);
      if (from > to) throw badRequest('The start date is after the end date.');
      return profitAndLoss(d.accounts, d.lines, { from, to });
    });
  });

  app.get('/api/v1/ledger/reports/balance-sheet', { config: cfg, schema: { tags, summary: 'Balance sheet at a date', querystring: { type: 'object', properties: { asOf: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    const asOf = req.query.asOf || today();
    return inTenant(req, async (tx) => { const d = await reportData(tx, asOf); return balanceSheet(d.accounts, d.lines, { asOf }); });
  });

  app.get('/api/v1/ledger/reports/account/:id', { config: cfg, schema: { tags, summary: 'One account\'s entries with a running balance', params: idParam, querystring: { type: 'object', properties: { from: DAY, to: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const d = await reportData(tx, req.query.to || null);
      const a = d.accounts.find((x) => x.id === req.params.id);
      if (!a) throw notFound('No such account.');
      return accountDetail(a, d.lines, { from: req.query.from || null, to: req.query.to || null });
    });
  });

  app.get('/api/v1/ledger/reports/kpis', { config: cfg, schema: { tags, summary: 'Headline numbers: cash, receivables, payables, tax owing, revenue and margin this fiscal year, working capital', querystring: { type: 'object', properties: { asOf: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    const asOf = req.query.asOf || today();
    return inTenant(req, async (tx) => { const d = await reportData(tx, asOf); return kpis(d.accounts, d.lines, { asOf, yearStart: yearStartFor(asOf, d.settings.fiscalYearStart) }); });
  });
}


