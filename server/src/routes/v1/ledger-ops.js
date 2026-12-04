// Fishtape Books phases 2 and 3 (docs/releases/accounting-gl.md, migration 0190): paying bills by
// cheque or EFT, bank reconciliation, GST/HST/PST/QST returns and the year-end close. The figures come
// from the pure helpers in electrical-app/js/lib/ledger-ops.js; posting goes through services/ledger.js.
//
// Reads need the office (invoices permission, signed in); anything that posts, pays, clears or files
// needs an owner or admin who passed two-step sign-in (requireBooksAdmin), the same as the ledger.
// Every write is in the company's audit log.
//
//   GET  /ledger/payables                    what is owed, by supplier and age (from the bills)
//   POST /ledger/pay-run                     pay bills: one cheque or EFT per supplier
//   GET  /ledger/payments                    the cheque register; POST /payments/:id/void
//   GET  /ledger/bank                        accounts to reconcile; POST /bank/:accountId/import
//   POST /ledger/recs, GET/PATCH/DELETE /recs/:id, /recs/:id/clear|match|record|finish|reopen
//   POST /ledger/bank-lines/:id/ignore
//   GET  /ledger/tax, /tax/preview; POST /tax/returns, /tax/returns/:id/pay, /tax/returns/:id/undo
//   GET  /ledger/yearend, /yearend/preview; POST /yearend, /yearend/:id/reopen
import { ApiError, badRequest, notFound } from '../../errors.js';
import { appendAudit } from '../../services/audit.js';
import { accountsByKey, ensureChart, ledgerAccounts, ledgerLines, ledgerSettings, postEntry, reverseEntry } from '../../services/ledger.js';
import { loadLocks, setLock } from '../../services/period-lock.js';
import { natural } from '../../../../electrical-app/js/lib/ledger.js';
import { vendorName } from '../../../../electrical-app/js/lib/purchasing.js';
import {
  apAging, payable, payRunGroups, payRunLines, statementKeys, autoMatch, recSummary, TAX_KINDS, taxReturn, taxFilingLines, taxPaymentLines,
  yearEndLines, isFiscalYearEnd, fiscalYearEnds,
} from '../../../../electrical-app/js/lib/ledger-ops.js';
import { requireBooksAdmin, requireReader } from './ledger.js';
import { errorResponses, tenantCtx, who } from '../util.js';

const tags = ['ledger'];
const DAY = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const UUID = { type: 'string', format: 'uuid' };
const ID = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const idParam = { type: 'object', required: ['id'], properties: { id: UUID } };
const today = () => new Date().toISOString().slice(0, 10);
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

/** @param {import('fastify').FastifyInstance} app */
export default async function ledgerOpsRoutes(app, { db, records }) {
  const inTenant = (req, fn, opts) => db.withTenant(tenantCtx(req.principal), fn, opts);
  const cfg = { auth: 'tenant', apiKey: false };
  const audit = (tx, req, action, recordId, summary, meta) => appendAudit(tx, tx.tenantId, { ...who(req), action, collection: 'ledger', recordId: String(recordId), summary: String(summary).slice(0, 400), meta: meta || null });
  const userId = (req) => req.principal.userId || null;
  const money = (c) => `$${(Number(c) / 100).toFixed(2)}`;

  async function requireOn(tx) {
    const s = await ledgerSettings(tx);
    if (!s.enabled) throw new ApiError(409, 'ledger_off', 'Turn the ledger on first (Accounting → Overview).');
    await ensureChart(tx); // the accounts this phase added (tax owing) for companies that turned it on before
    return s;
  }
  async function accountOf(tx, id, { types = ['asset', 'liability'] } = {}) {
    const a = (await tx.query('SELECT id, number, name, type, key, active FROM gl_accounts WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id])).rows[0];
    if (!a) throw notFound('No such account.');
    if (!types.includes(a.type)) throw badRequest('Choose a bank, cash or credit card account.');
    if (!a.active) throw badRequest('That account is inactive.');
    return a;
  }
  /** Lock the books through `through` when asked and it moves the lock forward (never back). */
  async function lockThrough(tx, req, through, reason) {
    const locks = await loadLocks(tx);
    if (locks.booksThrough && locks.booksThrough >= through) return locks.booksThrough;
    if (through >= locks.today) return locks.booksThrough;
    return (await setLock(tx, { kind: 'books', through, reason, actor: req.principal.actor, request: who(req).request, records })).through;
  }

  // ---- pay bills ----------------------------------------------------------------------------------

  /** While QuickBooks is connected it owns bill payments (4.10): bills are paid there and come back paid. */
  async function qboPaysBills(tx) {
    const r = (await tx.query('SELECT state FROM qbo_connections WHERE tenant_id = $1', [tx.tenantId])).rows[0];
    return Boolean(r && r.state !== 'disconnected');
  }

  async function openBills(tx) {
    const { rows } = await tx.query("SELECT id, data FROM bills WHERE tenant_id = $1 AND deleted_at IS NULL AND data->>'status' = 'open'", [tx.tenantId]);
    return rows.map((r) => ({ ...r.data, id: r.id }));
  }
  async function vendorsById(tx, ids = null) {
    const { rows } = await tx.query('SELECT id, data FROM vendors WHERE tenant_id = $1 AND deleted_at IS NULL AND ($2::text[] IS NULL OR id = ANY($2))', [tx.tenantId, ids]);
    return new Map(rows.map((r) => [r.id, { ...r.data, id: r.id }]));
  }
  async function nextCheques(tx) {
    const { rows } = await tx.query('SELECT account_id, max(number)::int AS n FROM gl_payments WHERE tenant_id = $1 AND number IS NOT NULL GROUP BY account_id', [tx.tenantId]);
    return Object.fromEntries(rows.map((r) => [r.account_id, r.n + 1]));
  }

  app.get('/api/v1/ledger/payables', {
    config: cfg, schema: { tags, summary: 'Accounts payable aging: open bills by supplier and age, and the next cheque number per account', querystring: { type: 'object', properties: { asOf: DAY } }, response: errorResponses },
  }, async (req) => {
    requireReader(req);
    const asOf = req.query.asOf || today();
    return inTenant(req, async (tx) => {
      const bills = await openBills(tx);
      const vendors = await vendorsById(tx);
      return { ...apAging(bills, [...vendors.values()], asOf), nextCheque: await nextCheques(tx), quickbooksPays: await qboPaysBills(tx) };
    });
  });

  app.post('/api/v1/ledger/pay-run', {
    config: cfg,
    schema: {
      tags, summary: 'Pay bills: one cheque (numbered from firstNumber) or EFT per supplier. Marks the bills paid and posts Dr Accounts payable, Cr the account.',
      body: {
        type: 'object', additionalProperties: false, required: ['date', 'accountId', 'method', 'billIds'],
        properties: {
          date: DAY, accountId: UUID, method: { type: 'string', enum: ['cheque', 'eft'] },
          firstNumber: { type: 'integer', minimum: 1, maximum: 99999999 },
          billIds: { type: 'array', minItems: 1, maxItems: 300, uniqueItems: true, items: ID },
          memo: { type: 'string', maxLength: 300 },
        },
      },
      response: errorResponses,
    },
  }, async (req) => {
    requireBooksAdmin(req);
    const b = req.body;
    if (b.method === 'cheque' && !b.firstNumber) throw badRequest('Give the first cheque number.');
    return inTenant(req, async (tx) => {
      await requireOn(tx);
      if (await qboPaysBills(tx)) throw new ApiError(409, 'quickbooks_pays_bills', 'QuickBooks is connected, so bills are paid in QuickBooks and come back paid. Pay them there, or disconnect QuickBooks to pay from Fishtape.');
      const account = await accountOf(tx, b.accountId);
      const { rows } = await tx.query('SELECT id, data FROM bills WHERE tenant_id = $1 AND deleted_at IS NULL AND id = ANY($2) FOR UPDATE', [tx.tenantId, b.billIds]);
      const bills = rows.map((r) => ({ ...r.data, id: r.id }));
      const missing = b.billIds.filter((id) => !bills.some((x) => x.id === id));
      if (missing.length) throw new ApiError(409, 'bill_changed', `${missing.length} of the bills no longer exist. Refresh and choose again.`);
      const notOpen = bills.filter((x) => !payable(x));
      if (notOpen.length) throw new ApiError(409, 'bill_changed', `${notOpen.map((x) => x.number || x.id).join(', ')} ${notOpen.length === 1 ? 'is' : 'are'} not open any more. Refresh and choose again.`);
      const { groups, problems } = payRunGroups(bills);
      if (problems.length) throw badRequest(problems.some((p) => !p.vendorId) ? 'Every bill needs a supplier before it can be paid.' : 'A supplier\'s credits are more than its bills: leave the credit out, or add bills until the payment is above zero.');
      const vendors = await vendorsById(tx, groups.map((g) => g.vendorId));
      const runId = (await tx.query('SELECT gen_random_uuid() AS id')).rows[0].id;
      const keys = await accountsByKey(tx);
      const out = [];
      let n = b.method === 'cheque' ? b.firstNumber : null;
      // Biggest payments first, so a printer jam wastes the small cheques.
      for (const g of groups.sort((x, y) => y.totalCents - x.totalCents)) {
        const payee = vendorName(vendors.get(g.vendorId)).slice(0, 200);
        let pay;
        try {
          await tx.query('SAVEPOINT pay_run');
          pay = (await tx.query(
            `INSERT INTO gl_payments (tenant_id, run_id, method, number, date, account_id, vendor_id, payee, amount_cents, bills, memo, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
            [tx.tenantId, runId, b.method, n, b.date, account.id, g.vendorId, payee, g.totalCents, JSON.stringify(g.bills), b.memo || null, userId(req)])).rows[0];
          await tx.query('RELEASE SAVEPOINT pay_run');
        } catch (e) {
          await tx.query('ROLLBACK TO SAVEPOINT pay_run');
          if (e.code === '23505') throw new ApiError(409, 'cheque_number_used', `Cheque ${n} was already used on this account. Start from the next unused number.`);
          throw e;
        }
        const label = b.method === 'cheque' ? `Cheque ${n}` : 'EFT';
        const e = await postEntry(tx, { date: b.date, memo: `${label} · ${payee}`.slice(0, 500), source: `cheque:${pay.id}`, lines: payRunLines({ vendorId: g.vendorId, totalCents: g.totalCents, accountId: account.id }), keys, postedBy: userId(req), actor: 'user' });
        await tx.query('UPDATE gl_payments SET entry_id = $2 WHERE id = $1', [pay.id, e.id]);
        for (const bill of g.bills) {
          await records.patchRecord(tx, req.principal, 'bills', bill.id, { status: 'paid', payment: { paymentId: pay.id, runId, method: b.method, number: n, date: b.date, accountId: account.id } }, null, who(req));
        }
        out.push({ id: pay.id, method: b.method, number: n, vendorId: g.vendorId, payee, amountCents: g.totalCents, bills: g.bills, date: e.date });
        if (n != null) n++;
      }
      const total = out.reduce((s, p) => s + p.amountCents, 0);
      await audit(tx, req, 'ledger.payrun', runId, `Paid ${bills.length} bill${bills.length === 1 ? '' : 's'} to ${out.length} supplier${out.length === 1 ? '' : 's'}: ${money(total)} by ${b.method === 'cheque' ? `cheques ${b.firstNumber}–${n - 1}` : 'EFT'} from ${account.name}`, { runId, count: out.length, totalCents: total });
      return { runId, account: { id: account.id, name: account.name, number: account.number }, payments: out };
    }, { write: true });
  });

  const paymentView = (r) => ({
    id: r.id, runId: r.run_id, method: r.method, number: r.number, date: iso(r.date), accountId: r.account_id, vendorId: r.vendor_id, payee: r.payee,
    amountCents: Number(r.amount_cents), bills: r.bills, memo: r.memo || '', status: r.status, voidReason: r.void_reason || null, voidedAt: r.voided_at, createdAt: r.created_at,
  });

  app.get('/api/v1/ledger/payments', {
    config: cfg, schema: { tags, summary: 'Bills paid from Accounting (the cheque register), newest first', querystring: { type: 'object', properties: { runId: UUID, limit: { type: 'integer', minimum: 1, maximum: 1000 } } }, response: errorResponses },
  }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const { rows } = await tx.query('SELECT * FROM gl_payments WHERE tenant_id = $1 AND ($2::uuid IS NULL OR run_id = $2) ORDER BY date DESC, created_at DESC, number DESC NULLS LAST LIMIT $3', [tx.tenantId, req.query.runId || null, req.query.limit || 200]);
      return { payments: rows.map(paymentView), nextCheque: await nextCheques(tx) };
    });
  });

  app.post('/api/v1/ledger/payments/:id/void', {
    config: cfg,
    schema: { tags, summary: 'Void a cheque or EFT: reverses its entry and puts its bills back to open. The cheque number stays used.', params: idParam, body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 500 }, date: DAY } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const p = (await tx.query('SELECT * FROM gl_payments WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, req.params.id])).rows[0];
      if (!p) throw notFound('No such payment.');
      if (p.status === 'void') throw new ApiError(409, 'already_void', 'This payment is already void.');
      const label = p.method === 'cheque' ? `cheque ${p.number}` : 'EFT';
      const r = p.entry_id ? await reverseEntry(tx, p.entry_id, { date: req.body.date || today(), memo: `Void ${label} · ${p.payee}: ${req.body.reason.trim()}`, postedBy: userId(req) }) : null;
      await tx.query("UPDATE gl_payments SET status = 'void', void_reason = $2, voided_at = now(), voided_by = $3, void_entry_id = $4 WHERE id = $1", [p.id, req.body.reason.trim(), userId(req), r?.id || null]);
      let reopened = 0;
      for (const bill of p.bills || []) {
        const cur = (await tx.query('SELECT data FROM bills WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL', [tx.tenantId, bill.id])).rows[0]?.data;
        if (!cur || cur.status !== 'paid' || cur.payment?.paymentId !== p.id) continue;
        await records.patchRecord(tx, req.principal, 'bills', bill.id, { status: 'open', payment: null }, null, who(req));
        reopened++;
      }
      await audit(tx, req, 'ledger.payment.void', p.id, `Voided ${label} to ${p.payee} (${money(p.amount_cents)}): ${req.body.reason.trim()}`, { reopened });
      return { payment: paymentView((await tx.query('SELECT * FROM gl_payments WHERE id = $1', [p.id])).rows[0]), reopened };
    }, { write: true });
  });

  // ---- bank reconciliation --------------------------------------------------------------------------

  app.get('/api/v1/ledger/bank', {
    config: cfg, schema: { tags, summary: 'Accounts that can be reconciled (assets and liabilities) with their ledger balance, last reconciliation and any in progress', response: errorResponses },
  }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const { rows } = await tx.query(
        `SELECT a.id, a.number, a.name, a.type, a.key, a.active,
                coalesce((SELECT sum(l.cents) FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id WHERE l.account_id = a.id AND e.date <= current_date), 0)::bigint AS balance,
                (SELECT row_to_json(x) FROM (SELECT id, to_char(statement_date, 'YYYY-MM-DD') AS "statementDate", statement_cents AS "statementCents" FROM gl_recs r WHERE r.account_id = a.id AND r.status = 'done' ORDER BY statement_date DESC LIMIT 1) x) AS last_rec,
                (SELECT r.id FROM gl_recs r WHERE r.account_id = a.id AND r.status = 'open') AS open_rec,
                (SELECT count(*) FROM gl_bank_lines b WHERE b.account_id = a.id AND NOT b.ignored AND NOT EXISTS (SELECT 1 FROM gl_cleared c WHERE c.bank_line_id = b.id))::int AS unmatched
           FROM gl_accounts a WHERE a.tenant_id = $1 AND a.type IN ('asset', 'liability') AND a.active ORDER BY a.number NULLS LAST, a.name`, [tx.tenantId]);
      return {
        accounts: rows.map((r) => ({
          id: r.id, number: r.number, name: r.name, type: r.type, key: r.key, balanceCents: natural(r, Number(r.balance)),
          lastRec: r.last_rec ? { ...r.last_rec, statementCents: Number(r.last_rec.statementCents) } : null, openRecId: r.open_rec || null, unmatched: r.unmatched,
        })),
      };
    });
  });

  app.post('/api/v1/ledger/bank/:id/import', {
    config: cfg,
    schema: {
      tags, summary: 'Add statement lines (from a CSV or OFX export, read on the device) to an account; lines already imported are skipped',
      params: idParam,
      body: { type: 'object', additionalProperties: false, required: ['lines'], properties: { lines: { type: 'array', minItems: 1, maxItems: 5000, items: { type: 'object', additionalProperties: false, required: ['date', 'cents'], properties: { date: DAY, cents: { type: 'integer' }, description: { type: 'string', maxLength: 300 }, ref: { type: ['string', 'null'], maxLength: 64 } } } } } },
      response: errorResponses,
    },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const a = await accountOf(tx, req.params.id);
      const lines = statementKeys(req.body.lines.filter((l) => l.cents));
      let added = 0;
      for (const l of lines) {
        const r = await tx.query(
          `INSERT INTO gl_bank_lines (tenant_id, account_id, date, cents, description, ref, dedupe, imported_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (tenant_id, account_id, dedupe) DO NOTHING`,
          [tx.tenantId, a.id, l.date, l.cents, l.description || '', l.ref || null, l.dedupe, userId(req)]);
        added += r.rowCount;
      }
      await audit(tx, req, 'ledger.bank.import', a.id, `Imported ${added} statement line${added === 1 ? '' : 's'} into ${a.name} (${lines.length - added} already there)`);
      return { added, skipped: lines.length - added };
    }, { write: true });
  });

  async function recRow(tx, id) {
    const r = (await tx.query("SELECT r.*, to_char(r.statement_date, 'YYYY-MM-DD') AS sd FROM gl_recs r WHERE r.tenant_id = $1 AND r.id = $2", [tx.tenantId, id])).rows[0];
    if (!r) throw notFound('No such reconciliation.');
    return r;
  }
  const openOnly = (r) => { if (r.status !== 'open') throw new ApiError(409, 'rec_done', 'This reconciliation is finished. Reopen it to change it.'); };

  /** Everything the reconcile screen shows for one reconciliation. */
  async function recDetail(tx, rec) {
    const account = (await tx.query('SELECT id, number, name, type, key FROM gl_accounts WHERE id = $1', [rec.account_id])).rows[0];
    const prev = (await tx.query(
      `SELECT coalesce(sum(l.cents), 0)::bigint AS s FROM gl_cleared c JOIN gl_recs r ON r.id = c.rec_id JOIN gl_lines l ON l.id = c.line_id
        WHERE r.tenant_id = $1 AND r.account_id = $2 AND r.status = 'done' AND r.id <> $3 AND r.statement_date <= $4`, [rec.tenant_id, rec.account_id, rec.id, rec.sd])).rows[0].s;
    const { rows: lines } = await tx.query(
      `SELECT l.id, l.cents::bigint AS cents, to_char(e.date, 'YYYY-MM-DD') AS date, e.memo, e.source, l.memo AS line_memo, c.rec_id, c.bank_line_id
         FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id
         LEFT JOIN gl_cleared c ON c.line_id = l.id
        WHERE l.tenant_id = $1 AND l.account_id = $2 AND (c.rec_id = $3 OR (c.rec_id IS NULL AND e.date <= $4))
        ORDER BY e.date, e.seq LIMIT 5000`, [rec.tenant_id, rec.account_id, rec.id, rec.sd]);
    const { rows: bank } = await tx.query(
      `SELECT b.id, to_char(b.date, 'YYYY-MM-DD') AS date, b.cents::bigint AS cents, b.description, b.ref, b.ignored, b.entry_id, c.line_id, c.rec_id
         FROM gl_bank_lines b LEFT JOIN gl_cleared c ON c.bank_line_id = b.id
        WHERE b.tenant_id = $1 AND b.account_id = $2 AND (c.rec_id = $3 OR (c.line_id IS NULL AND b.date <= $4))
        ORDER BY b.date, b.description LIMIT 5000`, [rec.tenant_id, rec.account_id, rec.id, rec.sd]);
    const cleared = lines.filter((l) => l.rec_id === rec.id).reduce((s, l) => s + Number(l.cents), 0);
    const sum = recSummary({ accountType: account.type, previousCents: Number(prev), clearedCents: cleared, statementCents: Number(rec.statement_cents) });
    return {
      rec: { id: rec.id, accountId: rec.account_id, statementDate: rec.sd, statementCents: Number(rec.statement_cents), status: rec.status, doneAt: rec.done_at, createdAt: rec.created_at },
      account, summary: sum,
      lines: lines.map((l) => ({ id: Number(l.id), date: l.date, cents: Number(l.cents), memo: l.line_memo || l.memo || '', source: l.source, cleared: l.rec_id === rec.id, bankLineId: l.bank_line_id || null })),
      statement: bank.map((b) => ({ id: b.id, date: b.date, cents: Number(b.cents), description: b.description, ref: b.ref, ignored: b.ignored, matched: Boolean(b.line_id), lineId: b.line_id ? Number(b.line_id) : null, recorded: Boolean(b.entry_id) })),
    };
  }

  app.get('/api/v1/ledger/recs', {
    config: cfg, schema: { tags, summary: 'Reconciliations of an account, newest first', querystring: { type: 'object', required: ['accountId'], properties: { accountId: UUID } }, response: errorResponses },
  }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const { rows } = await tx.query(
        `SELECT r.id, to_char(r.statement_date, 'YYYY-MM-DD') AS sd, r.statement_cents, r.status, r.done_at, u.display_name
           FROM gl_recs r LEFT JOIN users u ON u.id = coalesce(r.done_by, r.created_by)
          WHERE r.tenant_id = $1 AND r.account_id = $2 ORDER BY r.statement_date DESC LIMIT 120`, [tx.tenantId, req.query.accountId]);
      return { recs: rows.map((r) => ({ id: r.id, statementDate: r.sd, statementCents: Number(r.statement_cents), status: r.status, doneAt: r.done_at, by: r.display_name || null })) };
    });
  });

  app.post('/api/v1/ledger/recs', {
    config: cfg,
    schema: { tags, summary: 'Start reconciling an account against a statement (its date and ending balance)', body: { type: 'object', additionalProperties: false, required: ['accountId', 'statementDate', 'statementCents'], properties: { accountId: UUID, statementDate: DAY, statementCents: { type: 'integer' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      await requireOn(tx);
      const a = await accountOf(tx, req.body.accountId);
      const last = (await tx.query("SELECT to_char(max(statement_date), 'YYYY-MM-DD') AS d FROM gl_recs WHERE tenant_id = $1 AND account_id = $2 AND status = 'done'", [tx.tenantId, a.id])).rows[0].d;
      if (last && req.body.statementDate <= last) throw badRequest(`${a.name} is reconciled through ${last}. Choose a later statement.`);
      try {
        const r = (await tx.query('INSERT INTO gl_recs (tenant_id, account_id, statement_date, statement_cents, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [tx.tenantId, a.id, req.body.statementDate, req.body.statementCents, userId(req)])).rows[0];
        await audit(tx, req, 'ledger.rec.start', r.id, `Started reconciling ${a.name} to the ${req.body.statementDate} statement (${money(req.body.statementCents)})`);
        const rec = await recRow(tx, r.id);
        // Lines already matched to a statement line (imported earlier) tick themselves.
        await runMatch(tx, rec);
        return recDetail(tx, rec);
      } catch (e) {
        if (e.code === '23505') throw new ApiError(409, 'rec_open', `A reconciliation of ${a.name} is already in progress. Finish or cancel it first.`);
        throw e;
      }
    }, { write: true });
  });

  app.get('/api/v1/ledger/recs/:id', { config: cfg, schema: { tags, summary: 'One reconciliation: ledger lines to tick, statement lines, where it stands', params: idParam, response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => recDetail(tx, await recRow(tx, req.params.id)));
  });

  app.patch('/api/v1/ledger/recs/:id', {
    config: cfg, schema: { tags, summary: 'Change the statement date or ending balance', params: idParam, body: { type: 'object', additionalProperties: false, properties: { statementDate: DAY, statementCents: { type: 'integer' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      await tx.query('UPDATE gl_recs SET statement_date = coalesce($2, statement_date), statement_cents = coalesce($3, statement_cents) WHERE id = $1', [rec.id, req.body.statementDate || null, req.body.statementCents ?? null]);
      return recDetail(tx, await recRow(tx, rec.id));
    }, { write: true });
  });

  app.delete('/api/v1/ledger/recs/:id', { config: cfg, schema: { tags, summary: 'Cancel a reconciliation in progress (its ticks are dropped; nothing posted changes)', params: idParam, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      await tx.query('DELETE FROM gl_recs WHERE id = $1', [rec.id]);
      await audit(tx, req, 'ledger.rec.cancel', rec.id, `Cancelled the ${rec.sd} reconciliation`);
      return { ok: true };
    }, { write: true });
  });

  app.post('/api/v1/ledger/recs/:id/clear', {
    config: cfg, schema: { tags, summary: 'Tick (cleared: true) or untick ledger lines', params: idParam, body: { type: 'object', additionalProperties: false, required: ['lineIds', 'cleared'], properties: { lineIds: { type: 'array', minItems: 1, maxItems: 5000, items: { type: 'integer', minimum: 1 } }, cleared: { type: 'boolean' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      if (req.body.cleared) {
        await tx.query(
          `INSERT INTO gl_cleared (line_id, tenant_id, rec_id)
           SELECT l.id, l.tenant_id, $3 FROM gl_lines l WHERE l.tenant_id = $1 AND l.account_id = $2 AND l.id = ANY($4::bigint[])
           ON CONFLICT (line_id) DO NOTHING`, [tx.tenantId, rec.account_id, rec.id, req.body.lineIds]);
      } else {
        await tx.query('DELETE FROM gl_cleared WHERE rec_id = $1 AND line_id = ANY($2::bigint[])', [rec.id, req.body.lineIds]);
      }
      return recDetail(tx, rec);
    }, { write: true });
  });

  async function runMatch(tx, rec) {
    // An entry and its reversal (a voided cheque, an edited payment's old amount) cancel out: tick
    // both once both are on or before the statement date, so they never wait as outstanding items.
    await tx.query(
      `INSERT INTO gl_cleared (line_id, tenant_id, rec_id)
       SELECT l.id, l.tenant_id, $2 FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id
        WHERE l.tenant_id = $1 AND l.account_id = $3 AND e.date <= $4
          AND NOT EXISTS (SELECT 1 FROM gl_cleared c WHERE c.line_id = l.id)
          AND EXISTS (SELECT 1 FROM gl_entries p JOIN gl_entries q ON q.reverses = p.id
                       WHERE (p.id = e.id OR q.id = e.id) AND p.date <= $4 AND q.date <= $4)
       ON CONFLICT DO NOTHING`, [tx.tenantId, rec.id, rec.account_id, rec.sd]);
    const d = await recDetail(tx, rec);
    const statement = d.statement.filter((s) => !s.matched && !s.ignored);
    const ledger = d.lines.filter((l) => !l.cleared);
    const pairs = autoMatch(statement, ledger);
    for (const p of pairs) {
      await tx.query('INSERT INTO gl_cleared (line_id, tenant_id, rec_id, bank_line_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [p.lineId, tx.tenantId, rec.id, p.bankLineId]);
    }
    return pairs.length;
  }

  app.post('/api/v1/ledger/recs/:id/match', { config: cfg, schema: { tags, summary: 'Match statement lines to ledger lines (same amount, closest date within 10 days) and tick them', params: idParam, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      const matched = await runMatch(tx, rec);
      return { matched, ...(await recDetail(tx, rec)) };
    }, { write: true });
  });

  app.post('/api/v1/ledger/recs/:id/record', {
    config: cfg,
    schema: { tags, summary: 'Post a statement line the books don\'t have yet (a bank fee, interest, a deposit, a transfer) against an account, and tick it', params: idParam, body: { type: 'object', additionalProperties: false, required: ['bankLineId', 'accountId'], properties: { bankLineId: UUID, accountId: UUID, memo: { type: 'string', maxLength: 300 } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      const b = (await tx.query("SELECT *, to_char(date, 'YYYY-MM-DD') AS d FROM gl_bank_lines WHERE tenant_id = $1 AND id = $2 AND account_id = $3", [tx.tenantId, req.body.bankLineId, rec.account_id])).rows[0];
      if (!b) throw notFound('No such statement line on this account.');
      if (b.entry_id || (await tx.query('SELECT 1 FROM gl_cleared WHERE bank_line_id = $1', [b.id])).rows[0]) throw new ApiError(409, 'already_matched', 'This statement line is already in the books.');
      const other = await accountOf(tx, req.body.accountId, { types: ['asset', 'liability', 'equity', 'income', 'cogs', 'expense'] });
      if (other.id === rec.account_id) throw badRequest('Choose the other side: the expense, income or account the money came from or went to.');
      const memo = (req.body.memo || b.description || 'Bank statement').slice(0, 300);
      const e = await postEntry(tx, { date: b.d, memo, source: `bankline:${b.id}`, lines: [{ accountId: rec.account_id, cents: Number(b.cents) }, { accountId: other.id, cents: -Number(b.cents) }], postedBy: userId(req), actor: 'user' });
      await tx.query('UPDATE gl_bank_lines SET entry_id = $2 WHERE id = $1', [b.id, e.id]);
      const line = (await tx.query('SELECT id FROM gl_lines WHERE entry_id = $1 AND account_id = $2', [e.id, rec.account_id])).rows[0];
      await tx.query('INSERT INTO gl_cleared (line_id, tenant_id, rec_id, bank_line_id) VALUES ($1, $2, $3, $4)', [line.id, tx.tenantId, rec.id, b.id]);
      await audit(tx, req, 'ledger.bank.record', e.id, `Recorded a statement line: ${memo} ${money(b.cents)} to ${other.name}`);
      return recDetail(tx, rec);
    }, { write: true });
  });

  app.post('/api/v1/ledger/bank-lines/:id/ignore', {
    config: cfg, schema: { tags, summary: 'Leave a statement line out (a duplicate, or one the books hold another way), or bring it back', params: idParam, body: { type: 'object', additionalProperties: false, required: ['ignored'], properties: { ignored: { type: 'boolean' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const r = await tx.query('UPDATE gl_bank_lines SET ignored = $3 WHERE tenant_id = $1 AND id = $2 RETURNING id', [tx.tenantId, req.params.id, req.body.ignored]);
      if (!r.rowCount) throw notFound('No such statement line.');
      return { ok: true };
    }, { write: true });
  });

  app.post('/api/v1/ledger/recs/:id/finish', { config: cfg, schema: { tags, summary: 'Finish: only when the ticked lines agree with the statement to the cent', params: idParam, response: errorResponses } }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      openOnly(rec);
      const d = await recDetail(tx, rec);
      if (!d.summary.balanced) throw new ApiError(422, 'rec_difference', `The ticked lines are ${money(Math.abs(d.summary.differenceCents))} ${d.summary.differenceCents > 0 ? 'under' : 'over'} the statement. Find the difference before finishing.`);
      await tx.query("UPDATE gl_recs SET status = 'done', cleared_cents = $2, done_by = $3, done_at = now() WHERE id = $1", [rec.id, d.summary.clearedCents, userId(req)]);
      await audit(tx, req, 'ledger.rec.finish', rec.id, `Reconciled ${d.account.name} to the ${rec.sd} statement: ${money(d.summary.statementCents)}`);
      return recDetail(tx, await recRow(tx, rec.id));
    }, { write: true });
  });

  app.post('/api/v1/ledger/recs/:id/reopen', {
    config: cfg, schema: { tags, summary: 'Reopen the latest finished reconciliation of an account', params: idParam, body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 500 } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const rec = await recRow(tx, req.params.id);
      if (rec.status !== 'done') throw new ApiError(409, 'rec_open', 'This reconciliation is still in progress.');
      const later = (await tx.query("SELECT 1 FROM gl_recs WHERE tenant_id = $1 AND account_id = $2 AND id <> $3 AND (status = 'open' OR statement_date > $4)", [tx.tenantId, rec.account_id, rec.id, rec.sd])).rows[0];
      if (later) throw new ApiError(409, 'not_latest', 'Only the latest reconciliation reopens, and none may be in progress.');
      await tx.query("UPDATE gl_recs SET status = 'open', done_at = NULL, done_by = NULL, cleared_cents = NULL WHERE id = $1", [rec.id]);
      await audit(tx, req, 'ledger.rec.reopen', rec.id, `Reopened the ${rec.sd} reconciliation: ${req.body.reason.trim()}`);
      return recDetail(tx, await recRow(tx, rec.id));
    }, { write: true });
  });

  // ---- sales tax returns ----------------------------------------------------------------------------

  const returnView = (r) => ({
    id: r.id, kind: r.kind, label: TAX_KINDS[r.kind]?.label || r.kind, from: iso(r.period_from), to: iso(r.period_to), figures: r.figures, netCents: Number(r.net_cents),
    filedOn: iso(r.filed_on), reference: r.reference || null, paidOn: iso(r.paid_on), payAccountId: r.pay_account_id || null, createdAt: r.created_at,
  });

  app.get('/api/v1/ledger/tax', { config: cfg, schema: { tags, summary: 'Filed returns and what each tax account holds (collected, credits, filed and owing)', response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const { rows } = await tx.query('SELECT * FROM gl_tax_returns WHERE tenant_id = $1 ORDER BY period_from DESC, kind LIMIT 300', [tx.tenantId]);
      const { rows: bal } = await tx.query(
        `SELECT a.key, coalesce(sum(l.cents), 0)::bigint AS cents, count(l.id)::int AS n FROM gl_accounts a LEFT JOIN gl_lines l ON l.account_id = a.id
          WHERE a.tenant_id = $1 AND a.key LIKE 'tax.%' GROUP BY a.key`, [tx.tenantId]);
      const by = Object.fromEntries(bal.map((r) => [r.key, { cents: Number(r.cents), n: r.n }]));
      const kinds = Object.entries(TAX_KINDS).map(([id, k]) => ({
        id, label: k.label, agency: k.agency,
        used: Boolean(by[k.collected]?.n || (k.credits && by[k.credits]?.n)),
        owingCents: -(by[k.owing]?.cents || 0),
      }));
      return { returns: rows.map(returnView), kinds, settings: await ledgerSettings(tx) };
    });
  });

  const PERIOD_Q = { type: 'object', required: ['kind', 'from', 'to'], properties: { kind: { type: 'string', enum: Object.keys(TAX_KINDS) }, from: DAY, to: DAY } };
  async function figuresFor(tx, { kind, from, to }) {
    if (from > to) throw badRequest('The period starts after it ends.');
    return taxReturn(kind, await ledgerAccounts(tx), await ledgerLines(tx, { to }), { from, to });
  }

  app.get('/api/v1/ledger/tax/preview', { config: cfg, schema: { tags, summary: 'A return worked out from the ledger for a period (nothing is filed)', querystring: PERIOD_Q, response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => figuresFor(tx, req.query));
  });

  app.post('/api/v1/ledger/tax/returns', {
    config: cfg,
    schema: {
      tags, summary: 'File a return: records it and posts Dr tax collected, Cr credits, net to "owing (filed returns)"; optionally closes the books through the period end',
      body: { type: 'object', additionalProperties: false, required: ['kind', 'from', 'to'], properties: { kind: { type: 'string', enum: Object.keys(TAX_KINDS) }, from: DAY, to: DAY, filedOn: DAY, reference: { type: 'string', maxLength: 100 }, lockBooks: { type: 'boolean' } } },
      response: errorResponses,
    },
  }, async (req) => {
    requireBooksAdmin(req);
    const b = req.body;
    if (b.to >= today()) throw badRequest('File a return once its period has ended.');
    return inTenant(req, async (tx) => {
      await requireOn(tx);
      const overlap = (await tx.query("SELECT to_char(period_from, 'YYYY-MM-DD') AS f, to_char(period_to, 'YYYY-MM-DD') AS t FROM gl_tax_returns WHERE tenant_id = $1 AND kind = $2 AND period_from <= $4 AND period_to >= $3", [tx.tenantId, b.kind, b.from, b.to])).rows[0];
      if (overlap) throw new ApiError(409, 'return_overlaps', `A ${TAX_KINDS[b.kind].label} return for ${overlap.f} to ${overlap.t} is already filed.`);
      const later = (await tx.query('SELECT 1 FROM gl_tax_returns WHERE tenant_id = $1 AND kind = $2 AND period_from > $3', [tx.tenantId, b.kind, b.to])).rows[0];
      if (later) throw badRequest('A later return is already filed. File returns in order.');
      const r = await figuresFor(tx, b);
      const id = (await tx.query(
        'INSERT INTO gl_tax_returns (tenant_id, kind, period_from, period_to, figures, net_cents, filed_on, reference, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id',
        [tx.tenantId, b.kind, b.from, b.to, JSON.stringify(r), r.netCents, b.filedOn || today(), b.reference || null, userId(req)])).rows[0].id;
      const lines = taxFilingLines(b.kind, r);
      let entry = null;
      if (lines.length >= 2) {
        entry = await postEntry(tx, { date: b.to, memo: `${r.label} return ${b.from} to ${b.to}`, source: `taxreturn:${id}`, lines, postedBy: userId(req), actor: 'user' });
        await tx.query('UPDATE gl_tax_returns SET entry_id = $2 WHERE id = $1', [id, entry.id]);
      }
      const booksThrough = b.lockBooks ? await lockThrough(tx, req, b.to, `${r.label} return filed for ${b.from} to ${b.to}`) : null;
      await audit(tx, req, 'ledger.tax.file', id, `Filed the ${r.label} return for ${b.from} to ${b.to}: net ${money(r.netCents)}${b.reference ? ` (confirmation ${b.reference})` : ''}`, { netCents: r.netCents });
      return { return: returnView((await tx.query('SELECT * FROM gl_tax_returns WHERE id = $1', [id])).rows[0]), entryId: entry?.id || null, booksThrough };
    }, { write: true });
  });

  app.post('/api/v1/ledger/tax/returns/:id/pay', {
    config: cfg, schema: { tags, summary: 'Record paying a filed return (or receiving its refund) from a bank account', params: idParam, body: { type: 'object', additionalProperties: false, required: ['date', 'accountId'], properties: { date: DAY, accountId: UUID } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const t = (await tx.query('SELECT * FROM gl_tax_returns WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, req.params.id])).rows[0];
      if (!t) throw notFound('No such return.');
      if (t.paid_on) throw new ApiError(409, 'already_paid', 'This return is already paid.');
      if (!Number(t.net_cents)) throw badRequest('Nothing to pay: the net tax is zero.');
      const a = await accountOf(tx, req.body.accountId);
      const label = TAX_KINDS[t.kind].label;
      const e = await postEntry(tx, { date: req.body.date, memo: `${Number(t.net_cents) < 0 ? 'Refund of' : 'Paid'} ${label} ${iso(t.period_from)} to ${iso(t.period_to)}`, source: `taxpay:${t.id}`, lines: taxPaymentLines(t.kind, Number(t.net_cents), a.id), postedBy: userId(req), actor: 'user' });
      await tx.query('UPDATE gl_tax_returns SET paid_on = $2, pay_account_id = $3, pay_entry_id = $4 WHERE id = $1', [t.id, req.body.date, a.id, e.id]);
      await audit(tx, req, 'ledger.tax.pay', t.id, `${Number(t.net_cents) < 0 ? 'Refund received' : 'Paid'}: ${label} ${iso(t.period_from)} to ${iso(t.period_to)}, ${money(Math.abs(Number(t.net_cents)))} from ${a.name}`);
      return { return: returnView((await tx.query('SELECT * FROM gl_tax_returns WHERE id = $1', [t.id])).rows[0]) };
    }, { write: true });
  });

  app.post('/api/v1/ledger/tax/returns/:id/undo', {
    config: cfg, schema: { tags, summary: 'Undo the latest return of its kind: reverses its filing and payment entries (the books lock stays)', params: idParam, body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 500 } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const t = (await tx.query('SELECT * FROM gl_tax_returns WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, req.params.id])).rows[0];
      if (!t) throw notFound('No such return.');
      if ((await tx.query('SELECT 1 FROM gl_tax_returns WHERE tenant_id = $1 AND kind = $2 AND period_from > $3', [tx.tenantId, t.kind, t.period_from])).rows[0]) throw new ApiError(409, 'not_latest', 'Only the latest return of each kind can be undone.');
      const why = req.body.reason.trim();
      if (t.pay_entry_id) await reverseEntry(tx, t.pay_entry_id, { memo: `Undo payment: ${why}`, postedBy: userId(req) });
      if (t.entry_id) await reverseEntry(tx, t.entry_id, { memo: `Undo return: ${why}`, postedBy: userId(req) });
      await tx.query('DELETE FROM gl_tax_returns WHERE id = $1', [t.id]);
      await audit(tx, req, 'ledger.tax.undo', t.id, `Undid the ${TAX_KINDS[t.kind].label} return for ${iso(t.period_from)} to ${iso(t.period_to)}: ${why}`);
      return { ok: true };
    }, { write: true });
  });

  // ---- year end -------------------------------------------------------------------------------------

  async function closes(tx) {
    const { rows } = await tx.query(
      `SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS date, e.memo, e.created_at, e.reverses, u.display_name,
              (SELECT r.id FROM gl_entries r WHERE r.reverses = e.id) AS reversed_by,
              (SELECT sum(l.cents) FROM gl_lines l JOIN gl_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id AND a.key = 'retained')::bigint AS retained
         FROM gl_entries e LEFT JOIN users u ON u.id = e.posted_by
        WHERE e.tenant_id = $1 AND e.source = 'yearend' AND e.reverses IS NULL ORDER BY e.date DESC, e.seq DESC`, [tx.tenantId]);
    return rows.map((r) => ({ id: r.id, date: r.date, memo: r.memo, netCents: -Number(r.retained || 0), reversedBy: r.reversed_by || null, by: r.display_name || null, createdAt: r.created_at }));
  }

  app.get('/api/v1/ledger/yearend', { config: cfg, schema: { tags, summary: 'Fiscal year ends that can be closed, and the closes posted', response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const s = await ledgerSettings(tx);
      const locks = await loadLocks(tx);
      return { fiscalYearStart: s.fiscalYearStart, startDate: s.startDate, ends: s.startDate ? fiscalYearEnds(s.startDate, s.fiscalYearStart, locks.today) : [], closes: await closes(tx), booksThrough: locks.booksThrough };
    });
  });

  app.get('/api/v1/ledger/yearend/preview', { config: cfg, schema: { tags, summary: 'What closing a year would post: the profit (or loss) going to retained earnings', querystring: { type: 'object', required: ['through'], properties: { through: DAY } }, response: errorResponses } }, async (req) => {
    requireReader(req);
    return inTenant(req, async (tx) => {
      const y = yearEndLines(await ledgerAccounts(tx), await ledgerLines(tx, { to: req.query.through }), { through: req.query.through });
      return { through: req.query.through, netCents: y.netCents, accounts: y.lines.filter((l) => l.accountId).length };
    });
  });

  app.post('/api/v1/ledger/yearend', {
    config: cfg,
    schema: { tags, summary: 'Close a fiscal year: income, cost of sales and expenses to retained earnings, dated the year\'s last day; optionally closes the books through it', body: { type: 'object', additionalProperties: false, required: ['through'], properties: { through: DAY, lockBooks: { type: 'boolean' } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    const { through } = req.body;
    return inTenant(req, async (tx) => {
      const s = await requireOn(tx);
      if (!isFiscalYearEnd(through, s.fiscalYearStart)) throw badRequest(`${through} is not the last day of a fiscal year (the year starts ${s.fiscalYearStart}).`);
      if (through >= (await loadLocks(tx)).today) throw badRequest('Close a year once it has ended.');
      const live = (await closes(tx)).filter((c) => !c.reversedBy);
      if (live.some((c) => c.date === through)) throw new ApiError(409, 'already_closed', `The year ending ${through} is already closed.`);
      const later = live.find((c) => c.date > through);
      if (later) throw new ApiError(409, 'later_close', `The year ending ${later.date} is closed. Reopen it first, then close the years in order.`);
      const y = yearEndLines(await ledgerAccounts(tx), await ledgerLines(tx, { to: through }), { through });
      if (!y.lines.length) throw badRequest('Nothing to close: no income or expenses up to that day.');
      const e = await postEntry(tx, { date: through, memo: `Year-end close ${through}`, source: 'yearend', lines: y.lines, postedBy: userId(req), actor: 'user', exactDate: true });
      const booksThrough = req.body.lockBooks ? await lockThrough(tx, req, through, `Year end ${through} closed`) : null;
      await audit(tx, req, 'ledger.yearend', e.id, `Closed the year ending ${through}: ${y.netCents < 0 ? 'loss' : 'profit'} of ${money(Math.abs(y.netCents))} to retained earnings`, { netCents: y.netCents });
      return { entryId: e.id, through, netCents: y.netCents, booksThrough };
    }, { write: true });
  });

  app.post('/api/v1/ledger/yearend/:id/reopen', {
    config: cfg, schema: { tags, summary: 'Reopen the latest closed year (reverses its closing entry on the same day; the books lock stays)', params: idParam, body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 10, maxLength: 500 } } }, response: errorResponses },
  }, async (req) => {
    requireBooksAdmin(req);
    return inTenant(req, async (tx) => {
      const live = (await closes(tx)).filter((c) => !c.reversedBy);
      const c = live.find((x) => x.id === req.params.id);
      if (!c) throw notFound('No such close, or it is already reopened.');
      if (live.some((x) => x.date > c.date)) throw new ApiError(409, 'not_latest', 'Reopen the later years first.');
      const r = await reverseEntry(tx, c.id, { memo: `Reopened ${c.date}: ${req.body.reason.trim()}`, postedBy: userId(req), exactDate: true });
      await audit(tx, req, 'ledger.yearend.reopen', c.id, `Reopened the year ending ${c.date}: ${req.body.reason.trim()}`);
      return { entryId: r?.id || null };
    }, { write: true });
  });
}

