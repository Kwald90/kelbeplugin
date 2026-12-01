# Books (`books`)

Month-end controls: the closing date, payroll locks, the rules table and cost codes.

## Purpose
Books is where owners and the office close a period and keep the settings that month-end depends
on. It shows who closed the books through which day, QuickBooks' own closing date when connected,
the pre-close checklist, late postings and writes the server refused. It records and reopens
payroll runs, holds the vacation and holiday pay modes, shows the legal rules table with company
overrides, and manages cost codes and each job's current phase. It is not a ledger: no money is
shown here, and QuickBooks (or the accountant) stays the books.

## Screens
- `#/books` : closing dates (books closed through, payroll exported through), the pre-close
  checklist before "Close", late postings, refused writes with "Resolve", lock history. The demo
  shows a note; offline shows the last synced dates and no actions.
- `#/books/payroll` : payroll runs (reopen: owners and admins), the Late hours queue, payroll
  locks waiting for a connection, vacation and holiday pay modes (each cheque or accrued)
- `#/books/rules` : the rules table in force for the company's province, with company overrides
- `#/books/cost-codes` : the company's cost codes, "Add the standard codes", the "require on
  time" switch, and each open job's current phase

## Server routes/API
Rules, cost codes and payroll runs also sync through `/v1/sync` (see [sync](sync.md)). Special endpoints:
- `GET /api/v1/closing` : period locks, last 50 lock changes, late postings, open refused writes,
  QuickBooks dates (server/src/routes/v1/closing.js:37)
- `GET /api/v1/closing/preflight?through=` : the pre-close checklist (closing.js:82)
- `PUT /api/v1/closing/books` : move the books lock (closing.js:91, `setLock()` at server/src/services/period-lock.js:74)
- `GET /api/v1/closing/rejections` : writes the server refused (closing.js:117)
- `POST /api/v1/closing/rejections/:id/resolve` : mark one resolved (closing.js:135)
- `POST /api/v1/closing/payroll-runs` : record a payroll export and lock its entries (closing.js:150);
  Books retries runs that Time queued offline
- `POST /api/v1/closing/payroll-runs/:id/reopen` : reopen a run (closing.js:238)
- `GET /api/v1/rules/effective?province=` : platform rules with company overrides (server/src/routes/v1/rules.js:20)

## Code
- `electrical-app/js/modules/books.js` : the screens
- `electrical-app/js/lib/closing.js` : locks, late hours, posted collections (shared with the server)
- `electrical-app/js/lib/rules.js`, `electrical-app/js/lib/cost-codes.js` : rules and cost codes
- `closingSection()` at `electrical-app/js/modules/books.js:114` : closing date, checklist, refused writes
- `payrollSection()` at `electrical-app/js/modules/books.js:227` : runs, late hours, pay modes
- `retryPendingRuns()` at `electrical-app/js/modules/books.js:292` : sends offline payroll locks
- `rulesSection()` at `electrical-app/js/modules/books.js:322`, `costCodesSection()` at `:411`
- `locksFrom()` at `electrical-app/js/lib/closing.js:238`, `isLocked()` at `:231` : the lock test every money screen uses
- `resolveRules()` at `electrical-app/js/lib/rules.js:118` : platform rows plus company overrides
- `preflight()` at `server/src/services/period-lock.js:132` : what is still open before closing

## Data
- Writes: `settings` (`payroll.vacationPayMode`, `payroll.holidayPayMode`,
  `costCodes.requireOnTime`), `rules`, `costCodes`, `jobs.currentCostCodeId`.
- Reads: `settings.closing` (a mirror the server writes), `payrollRuns`, `timeEntries`,
  `employees`. Store meta: `pendingPayrollRuns`, `rules` (cache).
- Dated collections the books lock covers: `invoices`, `payments`, `bills`, `stockMoves`,
  `timeEntries`, `equipmentUse`, `stockCounts` (`DOC_DATE_FIELD`, electrical-app/js/lib/closing.js:15).
- Server tables: `period_locks`, `sync_rejections`, `platform_rules`
  (`server/migrations/0160_r1_platform.sql`); `rules`, `cost_codes`, `payroll_runs`
  (`server/migrations/0161_r1_collections.sql`).

## Permissions
- `perm: 'invoices'`. Always on: `books` is in `ALWAYS_ON` in `electrical-app/js/lib/modules.js`, so
  no switch hides it.
- Plan: `books: 'pro'` in `electrical-app/js/plans.js`.
- Server: `GET /closing` needs `invoices` or `employees`. Preflight, closing the books and reopening
  payroll need an owner or admin in a full session with two-step sign-in; closing also needs
  `settings`. Refused writes are office roles only. Recording a payroll run needs `employees`.

## Tests
- Unit: `electrical-app/tests/closing.test.mjs`, `rules.test.mjs`, `cost-codes.test.mjs` (no unit test imports `modules/books.js` itself)
- E2E: `electrical-app/tests/e2e/period-lock.e2e.mjs`
- Server: `server/test/period-lock.test.js`, `payroll-runs.test.js`, `rules.test.js`,
  `hq-rules.test.js`, `r1-collections.test.js`

## Related docs
- [Period lock](../office/period-lock.md), [Month-end](../office/month-end.md),
  [Rules table](../office/rules-table.md), [Cost codes](../office/cost-codes.md),
  [Timesheets](../field/timesheets.md), [QuickBooks contract](../integrations/quickbooks.md)
- Modules: [monthend](monthend.md), [time](time.md), [quickbooks](quickbooks.md),
  [purchasing](purchasing.md), [reports](reports.md)

## Known gaps / next upgrades
- No general ledger, bank reconciliation or financial statements: Kelvin and Travis want
  Sage-level accounting to replace QuickBooks, in three phases (AP and job costing, then bank
  feeds, GL and statements, then payroll through a provider) (docs/BACKLOG.md:147). The gap
  analysis ranks native books last because QuickBooks covers it (gap-analysis-2026-10.md:247).
- Rules marked `verify` never drive a deadline until confirmed (electrical-app/js/lib/rules.js:10).
- No TODO or FIXME comments in books.js.
