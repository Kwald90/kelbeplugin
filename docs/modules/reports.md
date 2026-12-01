# Job costing (`reports`)

Job profit, one job's budget against actual, WIP, the RST self-assessment worksheet, supplier price variances, and burden and break-even rates.

## Purpose
Tells the office whether each job made money. It is computed on the device from synced records with
the same libraries the server's `/api/v1/reports` routes use, so it works offline and agrees with the
exports. Labour is costed with burden from the rules table; bills, receipts and open purchase orders
count as cost or committed cost. Office money roles use it; others see a "for the office" page.

## Screens
- `#/reports` : job profit for a period (`?from`, `?to`), revenue, cost and margin per job, CSV export.
- `#/reports/jobs/:id` : one job by cost type and cost code: budget against actual, accrued, committed.
- `#/reports/wip` : work in progress as of a day (`?asOf`), plus contracts completed this fiscal year.
  Gated by the `reports.wip` plan feature (`wipAllowed()`). CSV and print.
- `#/reports/rst` : the RST self-assessment worksheet and supplier credits to claim; a resale RST
  credit can be written off to cost on the bill.
- `#/reports/variances` : supplier bills priced above the PO or the price book, with an acknowledge note.
- `#/reports/rates` : burden per employee, break-even rate against your labour rate, trucks and
  equipment with rate history and recovery, and the costing settings.

## Server routes/API
- `GET /api/v1/reports/job-profit` (server/src/routes/v1/reports.js:44), `GET /api/v1/reports/wip`
  (reports.js:63, plan feature `reports.wip`), `GET /api/v1/reports/rst` (reports.js:80),
  `GET /api/v1/reports/break-even` (reports.js:98). JSON or `format=csv`; computed in
  server/src/services/reports.js (`loadCostSources()` at :21, `jobProfitReport()` at :45, `wip()` at :55,
  `rst()` at :64, `breakEvenReport()` at :82). The PWA screen does not call them; they serve API
  keys and exports.
- The screen calls `GET /api/v1/rules/effective` once when signed in (server/src/routes/v1/rules.js:20)
  and keeps the answer in store meta `rules`.
- Edits to `bills`, `equipment` and settings sync through /v1/sync (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/reports.js` : the screens
- Pure logic: `electrical-app/js/lib/costing.js`, `lib/burden.js`, `lib/rst.js`, `lib/cost-codes.js`, `lib/closing.js`.
- Key functions:
  - `costSources()` at `electrical-app/js/modules/reports.js:48` : every collection in `COST_COLLECTIONS` (`electrical-app/js/lib/costing.js:30`); also used by Month-end
  - `costingRules()` at `electrical-app/js/modules/reports.js:41` : platform rules from meta plus the company's `rules`
  - `profitSection()` at `electrical-app/js/modules/reports.js:145` and `jobDetail()` at `electrical-app/js/modules/reports.js:179`
  - `wipSection()` at `electrical-app/js/modules/reports.js:215`, `rstSection()` at `electrical-app/js/modules/reports.js:259`, `variancesSection()` at `electrical-app/js/modules/reports.js:302`, `ratesSection()` at `electrical-app/js/modules/reports.js:336`
  - `equipmentSheet()` at `electrical-app/js/modules/reports.js:408` : add or edit a truck or tool with rate history
  - `jobProfit()` at `electrical-app/js/lib/costing.js:579`, `wipReport()` at `electrical-app/js/lib/costing.js:651`, `breakEven()` at `electrical-app/js/lib/costing.js:504`, `rstSelfAssessment()` at `electrical-app/js/lib/rst.js:144`

## Data
- Reads `jobs`, `estimates`, `invoices`, `payments`, `timeEntries`, `stockMoves`, `materialRequests`,
  `bills`, `purchaseOrders`, `items`, `employees`, `equipment`, `equipmentUse`, `vendors`, `locations`,
  `payrollRuns`, `fieldTickets`, `rules`, settings.
- Writes `bills` (`lines` when an RST credit is written off; `varianceAck`), `equipment`
  (`rateHistory`), and settings `costing`.
- Server tables: `rules` and `payroll_runs` (0161_r1_collections.sql), `platform_rules` (0160_r1_platform.sql).

## Permissions
- Module `perm: 'invoices'`, and the screen also requires `auth.seesMoney()`.
- Switch `reports` in `electrical-app/js/lib/modules.js:59`, `core: true`. Plan tier `pro`, WIP
  `reports.wip` pro (`electrical-app/js/plans.js:56`).
- Server: `requireMoney()` (server/src/routes/v1/reports.js:22) needs the `invoices` permission or an
  API key that may read invoices; the routes also check the `reports` feature and module switch.

## Tests
- Unit: `costing.test.mjs`, `rst.test.mjs`, `closing.test.mjs`.
- E2E: `costing.e2e.mjs`, `rst.e2e.mjs`, `purchasing.e2e.mjs`.
- Server: `server/test/reports.test.js`, `rules.test.js`.

## Related docs
- [Job costing](../office/job-costing.md), [Cost codes](../office/cost-codes.md),
  [Rules table](../office/rules-table.md), [Sales tax](../code/tax.md),
  [Release 1 contract](../releases/r1-get-paid.md) 3.5, 6, 11
- Sibling modules: [monthend](monthend.md), [invoices](invoices.md), [labour](labour.md),
  [purchasing](purchasing.md), [jobs](jobs.md)

## Known gaps / next upgrades
- WIP %-complete billing and schedule-of-values progress draws (docs/BACKLOG.md:65,
  gap-analysis-2026-10.md:182).
- Accounting beyond job costing (bank feeds, general ledger, payroll) (docs/BACKLOG.md:147).
- VERIFY items in [job-costing.md](../office/job-costing.md): warranty material RST, overtime vacation
  pay, hour/day equipment conversion at 8 hours, fiscal year start.
- docs/BACKLOG.md:72 lists overhead-recovery and break-even as not built; `#/reports/rates` now shows
  a break-even rate, so that line is out of date.
- No TODO, VERIFY or FIXME comments in `modules/reports.js`.
