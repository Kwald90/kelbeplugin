# Month-end (`monthend`)

The month-end cutoff export for the accountant: accruals, balances, inventory by location and a suggested journal.

## Purpose
Shows what the accountant needs to close a month that the books do not show on their own. For a
cutoff day it lists revenue not billed yet (WIP and unbilled T&M), material received but not billed,
payroll worked but not paid, holdback, deposits, on-account credit, disputes, self-assessed RST,
bad-debt credit notes, and inventory value by location. It suggests a journal with named accounts to
enter as of the cutoff and reverse on the 1st. It prints and exports CSV; nothing is sent to
QuickBooks. Office money roles use it.

## Screens
- `#/monthend` : one page. Cutoff date (`?asOf=YYYY-MM-DD`, default the end of last month in the
  company's time zone), three summary tiles (not billed yet, payroll owed, received not billed), then
  grouped lists: revenue not billed, received not billed, payroll not paid, balances, inventory by
  location, and the suggested journal. Detail lists open in sheets. Action bar: Export CSV and Print.

## Server routes/API
- None of its own. It reads synced records (see [sync](sync.md)) and computes on the device.
- Closing the books after month-end is on Books (`PUT /api/v1/closing/books`,
  server/src/routes/v1/closing.js:91; see [books](books.md)). The cutoff reads the lock state through
  `locksFrom()` in `electrical-app/js/lib/closing.js`.

## Code
- `electrical-app/js/modules/monthend.js` : the screen
- `electrical-app/js/lib/month-end.js` : pure logic
- Key functions:
  - `render()` at `electrical-app/js/modules/monthend.js:20` : the page; redraws on changes to the source collections
  - `cutoff()` at `electrical-app/js/lib/month-end.js:51` : every block of the cutoff and the journal
  - `cutoffCsv()` at `electrical-app/js/lib/month-end.js:160` : the CSV export
  - `ACCOUNTS` at `electrical-app/js/lib/month-end.js:26` : default journal account labels
  - `costSources()` at `electrical-app/js/modules/reports.js:48` : the records it reads (shared with Job costing)
  - `wipReport()` and `receivedNotBilled()` in `electrical-app/js/lib/costing.js`, `rstSelfAssessment()` in
    `lib/rst.js`, `valuationByLocation()` in `lib/stock-counts.js`

## Data
- Reads `jobs`, `estimates`, `invoices`, `payments`, `timeEntries`, `payrollRuns`, `stockMoves`,
  `materialRequests`, `bills`, `purchaseOrders`, `items`, `employees`, `equipment`, `equipmentUse`,
  `vendors`, `locations`, `fieldTickets`, `rules`, settings (`payroll.vacationPayMode`,
  `payroll.holidayPayMode`, `company.province`).
- Writes nothing except an audit log line on export (`store.log('export', ...)`).
- No tables of its own.

## Permissions
- Module `perm: 'invoices'`; the screen also requires `auth.seesMoney()`.
- Switch `monthend` in `electrical-app/js/lib/modules.js:60`, not `core`. Plan tier `pro`
  (`electrical-app/js/plans.js:56`).
- Server: none specific; reads use the normal collection read permissions.

## Tests
- Unit: `electrical-app/tests/month-end.test.mjs`.
- E2E: `electrical-app/tests/e2e/costing.e2e.mjs` (uses the PWA's month-end library).
- Server: None found.

## Related docs
- [Month-end](../office/month-end.md), [Period lock](../office/period-lock.md),
  [Job costing](../office/job-costing.md), [Release 1 contract](../releases/r1-get-paid.md) 8.3, 8.4
- Sibling modules: [reports](reports.md), [books](books.md), [inventory](inventory.md), [invoices](invoices.md)

## Known gaps / next upgrades
- VERIFY items in [month-end.md](../office/month-end.md): vacation and holiday pay paid on each cheque
  in accrued payroll, bad-debt credit notes (listed, no tax computed), inventory cost method.
- The journal is not posted to QuickBooks; the accountant enters it by hand
  (`electrical-app/js/modules/monthend.js:47`).
- No TODO, VERIFY or FIXME comments in `modules/monthend.js` or `lib/month-end.js`.
