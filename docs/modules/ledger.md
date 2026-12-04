# Accounting (`ledger`)

The general ledger: double-entry books that post themselves from invoices, payments and bills.

## Purpose
Accounting is Fishtape's general ledger (design: [accounting-gl.md](../releases/accounting-gl.md)).
From a start date, every invoice, payment received, supplier bill, bill payment and paid receipt posts
one balanced journal entry on the server. This screen turns posting on, shows the headline numbers
and posting problems, runs the financial statements, lists the journal (with manual entries and
reversals), keeps the chart of accounts, and brings opening balances in from a QuickBooks trial
balance. Since v0.30.0 it also pays bills by cheque or EFT (with AP aging, printed cheques and
remittances), reconciles bank and card accounts to statements, works out and records GST/HST, PST and
QST returns, and closes the fiscal year. QuickBooks can run alongside it: while QuickBooks Online is
connected, bills are paid there and come back paid.

## Screens
- `#/ledger` : Overview. While posting is off: the start date (first of this month by default) and
  "Turn on the ledger". Once on: KPI tiles (cash, receivables, payables, tax owing, revenue YTD,
  gross margin, net income YTD, working capital, current ratio), the start date and entry count,
  and posting problems with "Re-post".
- `#/ledger/pay` : Pay bills. AP aging tiles (owed, overdue, current, 1-30, 31-60, 61-90, over 90),
  then pay from (bank or card), cheque or EFT, first cheque number (next unused per account), and
  the payment date. Open bills by supplier with tick boxes ("All" per supplier, "Select what's due"
  within 7 days of the payment date, credits net against bills). "Pay selected bills" confirms,
  then writes one cheque (or EFT) per supplier, biggest first, marks the bills paid and shows
  "Print cheques" (cheque on top, two stubs, amount in words) and "Print remittances". The register
  below lists payments; tap one to reprint or void it (the entry is reversed, the bills reopen, the
  number stays used). While QuickBooks is connected the screen shows the aging only.
- `#/ledger/bank` and `#/ledger/bank/<recId>` : Bank. Bank and cash, credit cards and other balance
  sheet accounts, each with its balance, last reconciled date and unmatched statement lines. Tap
  one to start: statement date and ending balance. The reconciliation shows statement balance,
  cleared in the books (with the opening from the last one) and the difference; "Import statement"
  (CSV or OFX/QFX, with a sign flip, de-duplicated) auto-matches lines by amount within 10 days;
  money in and money out lists with tick boxes and "Tick all"; statement lines not in the books
  can be recorded against an account in one tap or ignored. "Finish" only when the difference is
  zero; the latest finished one can be reopened with a reason.
- `#/ledger/tax` : Tax. Filed-not-paid totals by tax, then a new return: GST/HST, PST or QST, the
  period (last month, last quarter, last fiscal year presets or any dates), and the worked lines
  (GST/HST: 101 sales, 105 collected, 108 ITCs, 109 net). Amounts come from the tax accounts'
  balances, so a late entry is picked up by the next return (shown as a warning). "File this
  return" (only once the period has ended) records it with the filing date and confirmation number
  and, by default, closes the books through the period end. Filed returns: record the payment or
  refund, print, or undo the latest.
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
  year-end close (preview the closing entry for a fiscal year end, close it, optionally lock the
  books; reopen the latest with a reason), and "Re-post everything".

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

Pay bills, bank, tax and year end are in `server/src/routes/v1/ledger-ops.js`:
- `GET /payables?asOf` (aging, next cheque numbers, `quickbooksPays`), `POST /pay-run { date,
  accountId, method, firstNumber, billIds, memo }` (409 `quickbooks_pays_bills`, 409
  `cheque_number_used`), `GET /payments`, `POST /payments/:id/void { reason, date }`
- `GET /bank`, `POST /bank/:id/import { lines }`, `POST /recs`, `GET /recs?accountId`,
  `GET|PATCH|DELETE /recs/:id`, `POST /recs/:id/clear { lineIds, cleared }`, `/match`,
  `/record { bankLineId, accountId, memo }`, `/finish` (422 `rec_difference`), `/reopen { reason }`,
  `POST /bank-lines/:id/ignore { ignored }`
- `GET /tax`, `GET /tax/preview?kind&from&to`, `POST /tax/returns { kind, from, to, filedOn,
  reference, lockBooks }` (overlapping or earlier periods refused), `POST /tax/returns/:id/pay
  { date, accountId }`, `POST /tax/returns/:id/undo { reason }` (latest only)
- `GET /yearend`, `GET /yearend/preview?through`, `POST /yearend { through, lockBooks }` (a fiscal
  year end in the past, not already closed), `POST /yearend/:id/reopen { reason }`

Reads need a signed-in office user (`invoices`). Every write needs an owner or admin with verified
two-step sign-in and is audited (`ledger.payrun`, `ledger.payment.void`, `ledger.bank.import`,
`ledger.rec.*`, `ledger.bank.record`, `ledger.tax.file|pay|undo`, `ledger.yearend`,
`ledger.yearend.reopen`). Cheques are recorded and printed only: nothing is sent to a bank.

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
- `electrical-app/js/lib/ledger-ui.js` : shared screen pieces (API calls, one-at-a-time buttons,
  account pickers, printing)
- `electrical-app/js/lib/ledger-ops.js` : pure rules shared with the server: AP aging, pay-run
  grouping and lines, amount in words, statement parsing (CSV with RBC/TD/debit-credit layouts,
  OFX/QFX) and de-duplication keys, auto-match, reconciliation summary, tax returns
  (`TAX_KINDS`, `taxReturn`, filing and payment lines, periods), year-end closing lines and fiscal
  year ends
- `electrical-app/js/lib/ledger-ops-ui.js` : the Pay bills, Bank and Tax tabs, the year-end block,
  cheque and remittance print layouts
- `server/src/routes/v1/ledger-ops.js` : the routes above; `server/src/services/ledger.js` adds
  `reverseEntry()` and `postEntry({ exactDate })`
- `electrical-app/css/ledger.css` : styles (tokens only), loaded by the module
- `electrical-app/js/lib/csv.js` (`rowsFromBuffer`, `toCSV`), `lib/doc-view.js` (`printNode`, loaded
  only to print), `lib/money-ui.js` (`summary`, `note`, `card`)

## Data
- Reads and writes only through the API above; nothing in the synced store. Store reads: the
  company name (print header) and invoice/bill numbers for problem rows.
- Server tables: chart, entries and lines (see the design doc's data model). Migration 0190 adds
  `gl_payments` (cheques and EFTs, unique number per account), `gl_bank_lines` (imported statement
  lines, de-duplicated), `gl_recs` (one open per account), `gl_cleared` (ticked ledger lines) and
  `gl_tax_returns` (unique per tax and period start), all with RLS, plus entry sources `cheque`,
  `bankline`, `taxreturn` and `taxpay`. The default chart gains 2130/2140/2150 for filed GST/HST,
  PST and QST owing.
- A bill paid by a run keeps `payment { paymentId, runId, method, number, date, accountId }`; the
  cheque's entry is the payment, so the bill's own posting skips it. "Mark paid" on a bill records
  `payment { date, method: 'manual' }`.
- Year-end entries (source `yearend`) are dated the fiscal year end exactly, even in a locked
  period; the P&L leaves them out, the balance sheet shows the profit in retained earnings.

## Permissions
- `perm: 'invoices'` (owner, admin, office); people who do not see money get an empty state.
- Always on: `ledger` is in `ALWAYS_ON` with `books` in `electrical-app/js/lib/modules.js`.
- Plan: `ledger: 'pro'` in `electrical-app/js/plans.js`, the same as `books`.

## Tests
- Unit: `electrical-app/tests/ledger-ui.test.mjs` (screen helpers, registration),
  `electrical-app/tests/ledger.test.mjs` (posting rules and reports),
  `electrical-app/tests/ledger-ops.test.mjs` (aging, pay runs, words, statements, matching, tax
  returns, year end, screen helpers)
- Server: `server/test/ledger.test.js`, `server/test/ledger-ops.test.js` (payables, cheque run and
  number reuse, void, reconciliation, GST return, year end, audit)
- Browser: `electrical-app/tests/e2e/ledger.e2e.mjs` (turn on, reports, journal, chart, opening
  balances, pay a bill by cheque, reconcile the bank, GST preview, phone width)

## Related docs
- [Accounting GL design](../releases/accounting-gl.md), [books](books.md), [reports](reports.md),
  [quickbooks](quickbooks.md), [import](import.md)

## Known gaps / next upgrades
- The journal shows the latest 200 entries; no paging or date/account filter on screen yet (the
  API takes `from`, `to`, `accountId`).
- Account import sends QuickBooks' type text only; the detail type is used only when the type is
  not recognised.
- No comparative or by-month statements, cash flow or budgets yet; payroll posting is phase 4.
- Cheques print on plain paper in a generic top-cheque layout; no MICR line or per-bank alignment
  settings yet. EFT payments are recorded, not sent (no bank file export).
- Partial bill payments are not supported in a run (a bill is paid in full).
- Tax returns are worked out from the ledger; filing with CRA or the province is still done by
  hand on their site. No HST quick method or PST self-assessment yet.
- No bank feeds: statements come in by file.
