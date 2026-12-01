# Accounting (`ledger`)

The general ledger: double-entry books that post themselves from invoices, payments and bills.

## Purpose
Accounting is Fishtape's general ledger (design: [accounting-gl.md](../releases/accounting-gl.md)).
From a start date, every invoice, payment received, supplier bill, bill payment and paid receipt posts
one balanced journal entry on the server. This screen turns posting on, shows the headline numbers
and posting problems, runs the financial statements, lists the journal (with manual entries and
reversals), keeps the chart of accounts, and brings opening balances in from a QuickBooks trial
balance. QuickBooks stays the books until the two trial balances agree (phase 1 is shadow mode).

## Screens
- `#/ledger` : Overview. While posting is off: the start date (first of this month by default) and
  "Turn on the ledger". Once on: KPI tiles (cash, receivables, payables, tax owing, revenue YTD,
  gross margin, net income YTD, working capital, current ratio), the start date and entry count,
  and posting problems with "Re-post".
- `#/ledger/reports?r=tb|pl|bs|account&asOf=&from=&to=&account=` : trial balance, profit and loss,
  balance sheet, account detail. Dates default to the fiscal year to today. Section heads, totals,
  a Balanced / Out of balance mark, Download CSV and Print. Tapping an account opens its detail
  for the same period; date changes update the address without a new history entry.
- `#/ledger/journal` : the latest 200 entries, newest first: date, memo, source badge (Invoice,
  Payment, Bill, Bill paid, Manual, Opening, Reversal), total. Tap to open the lines in place, a
  link to the record, and "Reverse" on manual and opening entries. "New journal entry" opens a
  sheet with dynamic lines (account, debit, credit), live totals, and `manualEntryProblems()` before
  it posts.
- `#/ledger/accounts` : the chart grouped by type with balances (natural sign); add and edit
  (number, name, active; the type is fixed once made); "Import from QuickBooks" reads the Account
  List export (CSV or .xlsx) and previews it before posting.
- `#/ledger/setup` : status (start date, fiscal year, counts, books closed through), opening
  balances from a QuickBooks or Sage trial balance (steps, file, matched/missing preview, post),
  and "Re-post everything".

The demo (not signed in to a company) shows "Accounting needs your company signed in" and makes no
API calls. Nothing works offline: the ledger lives on the server.

## Server routes/API
All under `/api/v1/ledger`, JSON, integer cents (signed cents are debit-positive). Routes are in
`server/src/routes/v1/ledger.js`; posting in `server/src/services/ledger.js`.
- `GET /status`, `POST /setup { startDate }`, `POST /sync`
- `GET /accounts`, `POST /accounts`, `PATCH /accounts/:id`, `POST /accounts/import { rows }`
- `GET /entries?from&to&accountId&limit`, `POST /entries`, `POST /entries/:id/reverse { date, memo }`
- `POST /opening { date, rows: [{ account, debit, credit }] }`
- `GET /reports/trial-balance?asOf`, `/reports/profit-loss?from&to`, `/reports/balance-sheet?asOf`,
  `/reports/account/:id?from&to`, `/reports/kpis?asOf`

Turning it on, manual entries, reversals and opening balances need two-step sign-in: a 403
`mfa_required` shows "Turn on and verify two-step sign-in first (Account)".

## Code
- `electrical-app/js/modules/ledger.js` : the screens; pure helpers exported for tests
  (`accountListFromRows()`, `trialBalanceFromRows()`, `reportModel()`, `reportCsv()`,
  `fiscalYearStart()`, `sourceKind()`, `sourceName()`, `canReverse()`, `errorText()`)
- `electrical-app/js/lib/ledger.js` : posting rules and reports shared with the server; the screen
  uses `TYPE_LABEL`, `ACCOUNT_TYPES`, `sortAccounts()`, `manualEntryProblems()`, `parseCents()`,
  `typeFromQuickBooks()` and `openingFromTrialBalance()` (the opening preview is the same match the
  server makes)
- `electrical-app/css/ledger.css` : styles (tokens only), loaded by the module
- `electrical-app/js/lib/csv.js` (`rowsFromBuffer`, `toCSV`), `lib/doc-view.js` (`printNode`, loaded
  only to print), `lib/money-ui.js` (`summary`, `note`, `card`)

## Data
- Reads and writes only through the API above; nothing in the synced store. Store reads: the
  company name (print header) and invoice/bill numbers for problem rows.
- Server tables: chart, entries and lines (see the design doc's data model).

## Permissions
- `perm: 'invoices'` (owner, admin, office); people who do not see money get an empty state.
- Always on: `ledger` is in `ALWAYS_ON` with `books` in `electrical-app/js/lib/modules.js`.
- Plan: `ledger: 'pro'` in `electrical-app/js/plans.js`, the same as `books`.

## Tests
- Unit: `electrical-app/tests/ledger-ui.test.mjs` (screen helpers, registration),
  `electrical-app/tests/ledger.test.mjs` (posting rules and reports)

## Related docs
- [Accounting GL design](../releases/accounting-gl.md), [books](books.md), [reports](reports.md),
  [quickbooks](quickbooks.md), [import](import.md)

## Known gaps / next upgrades
- The journal shows the latest 200 entries; no paging or date/account filter on screen yet (the
  API takes `from`, `to`, `accountId`).
- Account import sends QuickBooks' type text only; the detail type is used only when the type is
  not recognised.
- No comparative or by-month statements, cash flow, aging or tax returns yet (phases 2 to 4).
