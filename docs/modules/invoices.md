# Invoices (`invoices`)

Invoices, payments and receivables: billing, ageing, deposits, credit notes, holdback, statements, collections and ready-to-bill.

## Purpose
The office bills jobs and estimates, records payments and tracks what is owed. Beyond the invoice
builder it covers deposit and holdback release invoices, disputes, credit notes, back-charges and
bad debt, one cheque across several invoices, on-account credit, customer statements, interest and
reminder settings, the credit hold, prompt-payment dates, and the period lock. Card payments come in
through a Stripe pay link. Owners, admins and office staff use it.

## Screens
- `#/invoices` : summary tiles and ageing of collectible amounts (disputes and holdback kept on their
  own lines), quick actions, segments Open, Drafts, Paid, All (`?status=`), search.
- `#/invoices/new` : creates a draft and redirects. Query: `estimateId` (lines, tax and markup from the
  estimate), `jobId` (offers unbilled change orders), `clientId`, `kind=deposit` (deposit sheet:
  prepayment or security, % or amount) or `kind=release` (holdback release).
- `#/invoices/:id` : builder, payments, pay online tools, credit notes and their application,
  disputes, back-charges, bad debt, deposits (apply, refund, keep), holdback, field tickets billed,
  prompt-payment dates, and the closed-period notice with the reversal action.
- `#/invoices/receive` : one payment across several invoices, on-account credit, apply credit. `?clientId=`.
- `#/invoices/statements` : a client's statement for a period (print, email).
- `#/invoices/collections` : deposit defaults, terms and interest, reminder steps, hold rules,
  closeout reminder and prompt-payment switch; "Charge interest" makes interest invoices.
- `#/invoices/ready` : the ready-to-bill queue with invoice lag and DSO.

## Server routes/API
- Records sync through /v1/sync (see [sync](sync.md)). Period-lock refusals come from
  server/src/services/write-guards.js:59 (`409 period_locked`).
- `POST /api/v1/receivables/recheck/:clientId` : queue a hold recheck after a payment (server/src/routes/v1/receivables.js:83), called by `recheckHold()`.
- `POST /api/v1/statements/:clientId/send` : email a statement through the outbox (server/src/routes/v1/receivables.js:49). `GET /api/v1/statements/:clientId` (receivables.js:28) returns the same data; the PWA builds its copy locally.
- `GET /api/v1/rules/effective` : the rules in force for prompt-payment dates (server/src/routes/v1/rules.js:20).
- `POST /api/v1/integrations/stripe/pay-link` : pay link and Checkout page (server/src/routes/v1/integrations.js:257), via `invoiceOnlineTools()` in `electrical-app/js/modules/integrations.js:379`.
- `POST /api/v1/integrations/email/document` : email the invoice (server/src/routes/v1/integrations.js:394).
- Stripe payments arrive at `POST /api/v1/webhooks/stripe/:tenantId` (server/src/routes/v1/webhooks.js:43), which checks `Stripe-Signature` (`verifyStripeEvent()` at server/src/integrations/stripe.js:119) and records the payment (`recordStripePayment()` at server/src/integrations/payments.js:137).
- Daily reminders, holds and alarms: `runReceivablesDaily()` at server/src/services/receivables.js:168.

## Code
- `electrical-app/js/modules/invoices.js` : the screens
- Pure logic: `lib/receivables.js` (balances, allocation, statements, interest, holds, ready to bill),
  `lib/money.js`, `lib/tax.js`, `lib/prompt-payment.js`, `lib/closing.js`, `lib/exemption.js`, `lib/tm.js`.
- Key functions:
  - `syncInvoiceStatus()` at `electrical-app/js/modules/invoices.js:56` : status from payments
  - `createNew()` at `electrical-app/js/modules/invoices.js:231` and `depositSheet()` at `electrical-app/js/modules/invoices.js:282`
  - `creditNoteForAmount()` at `electrical-app/js/modules/invoices.js:339` and `applyCreditNote()` at `electrical-app/js/modules/invoices.js:357`
  - `renderDetail()` at `electrical-app/js/modules/invoices.js:366`
  - `receiveView()` at `electrical-app/js/modules/invoices.js:942` (uses `allocateReceipt()` at `electrical-app/js/lib/receivables.js:97`)
  - `statementsView()` at `electrical-app/js/modules/invoices.js:1029` (uses `statement()` at `electrical-app/js/lib/receivables.js:174`)
  - `collectionsView()` at `electrical-app/js/modules/invoices.js:1086` and `readyView()` at `electrical-app/js/modules/invoices.js:1180`

## Data
- Writes `invoices` (kinds include deposit, holdback-release, credit, interest; `lines`, tax fields,
  `issueDate`, `dueDate`, `estimateId`, `jobId`, `holdback`, `disputes`, `ticketIds`), `payments`
  (`invoiceId` or null for on account, `method`, `amountCents`, `creditNoteId`, `appliedFromId`),
  `fieldTickets` (status `billed`), and settings (`deposits`, `collections`, `closeout`, `promptPayment`).
- Reads `jobs`, `clients`, `estimates`, `timeEntries`, `stockMoves`, `materialRequests`, `items`,
  `employees`, `payrollRuns` (locks).
- Server tables `invoices`, `payments` (server/migrations/0003_collections.sql); `period_locks`
  (0160_r1_platform.sql); `stripe_payouts` (0150_qbo.sql).

## Permissions
- Module `perm: 'invoices'`. Switch `invoices` in `electrical-app/js/lib/modules.js:53`, `core: true`.
  Plan tier `pro` (`electrical-app/js/plans.js:51`); online payments need `payments.online` (pro).
- Server: `invoices` and `payments` writes need the `invoices` permission (server/src/collections.js:83-84).
  The statement and recheck routes check `invoices` (server/src/routes/v1/receivables.js:22); statement
  email also needs `integrations.email`. The pay-link route needs `canWrite(p, 'invoices')`.

## Tests
- Unit: `deposit-refund.test.mjs`, `receivables.test.mjs`, `prompt-payment.test.mjs`, `closing.test.mjs`,
  `money.test.mjs`, `tax.test.mjs`, `exemption.test.mjs`, `tm.test.mjs`, `qbo-ui.test.mjs`.
- E2E: `get-paid.e2e.mjs`, `collections.e2e.mjs`, `prompt-payment.e2e.mjs`, `period-lock.e2e.mjs`,
  `quickbooks.e2e.mjs`, `rst.e2e.mjs`.
- Server: `statements.test.js`, `receivables.test.js`, `period-lock.test.js`, `stripe-fees.test.js`,
  `integrations.test.js`, `exemption-send.test.js`, `rules.test.js`.

## Related docs
- [Getting paid](../office/getting-paid.md), [Prompt payment](../office/prompt-payment.md),
  [Period lock](../office/period-lock.md), [Rules table](../office/rules-table.md),
  [Sales tax](../code/tax.md), [Release 1 contract](../releases/r1-get-paid.md) 4.3 to 4.8, 7.3 to 7.5
- Sibling modules: [getpaid](getpaid.md), [estimates](estimates.md), [reports](reports.md),
  [monthend](monthend.md), [jobs](jobs.md)

## Known gaps / next upgrades
- Emailing a statement and the hold recheck work since v0.34.1 (their routes were never registered before): the company's own
  email must be connected, at most 200 customer emails a day, and the app shows the address and asks first.
- `receivables_daily` (reminders by email or text, credit holds, prompt-payment alarms) is written and tested but not scheduled in
  `server/src/worker.js`, so the reminder steps in Collections do nothing yet. It emails customers by itself: waits for Kelvin's yes.
- Stripe refunds do not sync back; emailed invoices carry no PDF (docs/BACKLOG.md:123).
- Stripe refunds and disputes are not booked to QuickBooks (docs/BACKLOG.md:179).
- Company logo not printed on invoices (docs/BACKLOG.md:134).
- BC mixed-treatment jobs need tax per line (docs/BACKLOG.md:130).
- Client portal to view and pay online (docs/BACKLOG.md:132).
- Schedule of values and progress billing (gap-analysis-2026-10.md:182); full prompt-payment kit with
  notices and statutory declarations (gap-analysis-2026-10.md:228); lien alarm (gap-analysis-2026-10.md:113).
- VERIFY in code: RST timing on security deposits (`electrical-app/js/modules/invoices.js:306`), bad-debt
  GST/RST relief (`invoices.js:611`, `invoices.js:863`), tax on a kept security deposit (`invoices.js:725`,
  `invoices.js:853`), interest invoices as exempt (`electrical-app/js/lib/receivables.js:298`).
