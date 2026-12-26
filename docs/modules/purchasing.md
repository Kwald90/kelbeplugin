# Purchasing (`purchasing`)

Supplier bills and paid receipts, suppliers, purchase orders and receiving, for the office.

## Purpose
Purchasing holds what the company buys: supplier bills (pay later), paid receipts with a photo or
PDF of the slip, supplier refunds as negative receipts, the supplier list, and purchase orders.
POs can be made by hand, from the crew's material requests (the Materials screen calls
`purchaseOrderSheet`) or from low stock (Inventory auto-reorder). Supplier invoices can also arrive
by email and are filed on a job. It is office only: field crews never receive these records, so
they never see a cost. It works with or without QuickBooks; when connected, bills, receipts and POs
sync (contract section 4.10).

## Screens
- `#/purchasing` : status card of what is owed, links to orders and suppliers, the "From email"
  list, and bills and receipts with tabs (`?tab=all|open|overdue|receipt|draft|paid|void`). Opens
  on the "Working on" job. `?supplierMail=address` opens the email address sheet.
- `#/purchasing/bills/new` : creates a draft bill (`?poId=` builds it from what is left on a PO)
- `#/purchasing/bills/:id` : one bill or receipt: lines, taxes, job and cost code, PO link,
  price variances, QuickBooks badge, the source email
- `#/purchasing/vendors` and `#/purchasing/vendors/:id` : suppliers, and one supplier's bills
  and orders (terms, T5018 flag)
- `#/purchasing/orders`, `#/purchasing/orders/new`, `#/purchasing/orders/:id` : purchase
  orders: lines, billed and received quantities, "Receive", "Bill from PO", copy as text
- Quick action wheel "Receipt" runs `quickReceipt()` (photo first, then a draft receipt)

## Server routes/API
Bills, vendors and POs sync through `/v1/sync` (see [sync](sync.md)). Special endpoints:
- `GET /api/v1/receiving` : open PO lines to receive, quantities only (server/src/routes/v1/receiving.js:22)
- `POST /api/v1/receiving/:poId` : record what arrived; the server writes as system actor
  `receiving` (receiving.js:36, services/receiving.js:42)
- `GET /api/v1/supplier-mail/address` : the company's inbound address (server/src/routes/v1/supplier-mail.js:55)
- `POST /api/v1/supplier-mail/address/new` : a new address, old one stops (supplier-mail.js:61)
- `GET /api/v1/supplier-mail?view=inbox|filed|all` : supplier emails (supplier-mail.js:72)
- `GET /api/v1/supplier-mail/:id` : one email with job suggestions (supplier-mail.js:81)
- `GET /api/v1/supplier-mail/:id/files/:n` : an attachment or the original .eml, download only (supplier-mail.js:96)
- `POST /api/v1/supplier-mail/:id/file` : file it as a bill on a job (supplier-mail.js:111)
- `POST /api/v1/supplier-mail/:id/dismiss` : take it off the list (supplier-mail.js:121)
- Invoices added as files, scans or from a folder share this list and `fileSupplierEmail()`; their routes are in [parts](parts.md)
- Inbound email arrives through the signed Inbound Parse webhook in routes/mail-webhooks.js, then
  `ingestSupplierMail()` (server/src/services/supplier-mail.js:123) and the worker job
  `importSupplierEmail()` (supplier-mail.js:340).

## Code
- `electrical-app/js/modules/purchasing.js` : the screens
- `electrical-app/js/lib/purchasing.js` : pure logic (totals, status, problems, PO numbering, receiving)
- `electrical-app/js/lib/supplier-mail-ui.js` : the "From email" list and address sheet
- `electrical-app/js/lib/supplier-mail.js` : parses supplier email text (shared with the server)
- `renderBill()` at `electrical-app/js/modules/purchasing.js:289` : bill and receipt editor
- `quickReceipt()` at `electrical-app/js/modules/purchasing.js:698` : wheel receipt capture
- `receiveSheet()` at `electrical-app/js/modules/purchasing.js:1253` : receive against POs (also used by Inventory and Materials)
- `purchaseOrderSheet()` at `electrical-app/js/modules/purchasing.js:1339` : POs from material requests
- `takePoNumber()` at `electrical-app/js/modules/purchasing.js:987` : next PO- number from settings
- `billTotals()` at `electrical-app/js/lib/purchasing.js:140`, `billProblems()` at `:184` : totals and save checks
- `billFromPo()` at `electrical-app/js/lib/purchasing.js:423` : draft bill for the unbilled part of a PO
- `receiveLines()` at `electrical-app/js/lib/purchasing.js:584` : raises received quantities

## Data
- Collections: `vendors`, `bills` (kind `bill` or `receipt`, lines with job, cost code, tax use,
  `receipt` data URL up to 2.5 MB), `purchaseOrders` (lines with ordered, received, item, job).
  Tables from `server/migrations/0151_purchasing.sql`.
- Also reads `jobs`, `items`, `costCodes`, `equipment`, `materialRequests` (sets them `ordered`),
  `payrollRuns` and settings (period locks, `nextNumbers.po`), and writes `stockMoves` in demo receiving.
- Supplier email tables: `supplier_mail_addresses`, `supplier_emails` (`server/migrations/0186_supplier_mail.sql`).

## Permissions
- `perm: 'invoices'` (owner, admin, office). `canPurchase()` (purchasing.js:70) also checks the
  switch and plan through `purchasingAllowed()` (lib/purchasing.js:67).
- Switch `purchasing` in `electrical-app/js/lib/modules.js` (not `core`, so off for new companies).
- Plan: `purchasing: 'pro'` in `electrical-app/js/plans.js`. `vendors` and `bills` can also be written with
  [Parts & prices](parts.md), which is on every plan; `purchaseOrders` can not.
- Server: `vendors`, `bills`, `purchaseOrders` read and write need `invoices` (server/src/collections.js:146).
  Receiving needs `inventory` or `jobs`. Supplier mail needs a session with `invoices`; API keys refused.

## Tests
- Unit: `electrical-app/tests/purchasing.test.mjs`, `supplier-mail.test.mjs`
- E2E: `electrical-app/tests/e2e/purchasing.e2e.mjs`, `costing.e2e.mjs`
- Server: `server/test/purchasing.test.js`, `receiving.test.js`, `supplier-mail.test.js`, `qbo-r1.test.js`

## Related docs
- [QuickBooks contract](../integrations/quickbooks.md) sections 3.5, 4.10 and 8.9
- [Supplier invoices by email](../office/supplier-email.md), [Job costing](../office/job-costing.md),
  [Period lock](../office/period-lock.md), [Month-end](../office/month-end.md)
- Modules: [parts](parts.md), [materials](materials.md), [inventory](inventory.md), [quickbooks](quickbooks.md),
  [reports](reports.md), [books](books.md)

## Known gaps / next upgrades
- No bill payments are made or recorded as payments: without QuickBooks a bill is only marked paid
  by hand; with QuickBooks the paid status comes back from it (purchasing.js:493). AP bill pay is
  listed as not built (docs/BACKLOG.md:71).
- Receipt photos and PDFs are stored as data URLs in the record until object storage exists
  (electrical-app/js/lib/purchasing.js:44, server/src/collections.js:145).
- Vendors carry a T5018 flag but no T5018 slips are produced (gap-analysis-2026-10.md:152).
- The assistant cannot read vendors, bills or POs; decision pending (docs/BACKLOG.md:191).
- QuickBooks bill line pairing is by position (docs/BACKLOG.md:187).
