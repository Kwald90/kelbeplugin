# Get paid (`getpaid`)

One guided flow per job: quote, customer approval, invoice, payment.

## Purpose
A field tech or the office closes a sale at the customer's house without moving between screens.
The module owns no estimate, invoice or Stripe logic. It reuses the estimate sign and accept code
(`acceptSideEffects` and `lib/esign.js`), the invoice-from-estimate builder, and the Stripe pay-link
tools, and adds a four-step checklist with one primary action for the current step.

## Screens
- `#/getpaid` : jobs that have an estimate, split into "To close" and "Paid", with a four-dot progress
  meter, the next step, and the amount owing. Search by job, customer or quote number.
- `#/getpaid/:jobId` : the flow for one job. Status card ("Step n of 4"), the four steps as rows
  linking to the estimate and invoice, and the action bar for the current step:
  - Quote: "Start a quote" opens `#/estimates/new?jobId=`.
  - Customer approval: "Get signature" (on-device signature) or "Approved in person / by phone".
  - Invoice: "Create the invoice" opens `#/invoices/new?estimateId=`.
  - Get paid: card tools from `invoiceOnlineTools`, "Record cash / cheque" opens the invoice, and
    "Check for a payment" redraws.

## Server routes/API
- None of its own: records sync through /v1/sync (see [sync](sync.md)).
- At the pay step it uses `invoiceOnlineTools()` (`electrical-app/js/modules/integrations.js:379`),
  which calls `POST /api/v1/integrations/stripe/pay-link` (server/src/routes/v1/integrations.js:257).
  The card payment is recorded by the signed Stripe webhook (server/src/routes/v1/webhooks.js:43).

## Code
- `electrical-app/js/modules/getpaid.js` : the screen
- `electrical-app/js/lib/getpaid.js` : pure logic (no DOM, no store writes)
- Key functions:
  - `renderList()` at `electrical-app/js/modules/getpaid.js:41` and `renderFlow()` at `electrical-app/js/modules/getpaid.js:102`
  - `getSignature()` at `electrical-app/js/modules/getpaid.js:187` : same path as the Estimates screen's "Sign on this device"
  - `manualAccept()` at `electrical-app/js/modules/getpaid.js:217` : recorded approval, marks a linked lead won
  - `pickEstimate()` at `electrical-app/js/lib/getpaid.js:22` : accepted, else newest live, else newest estimate on the job
  - `invoiceForEstimate()` at `electrical-app/js/lib/getpaid.js:30` : newest non-void invoice with that `estimateId`
  - `owing()` at `electrical-app/js/lib/getpaid.js:39` : balance via `lib/receivables.js`
  - `steps()` at `electrical-app/js/lib/getpaid.js:49` : the four steps with states done, now, todo, blocked

## Data
- Reads `jobs`, `estimates`, `invoices`, `payments`, `clients`, `signatures`.
- Writes `estimates` (`status: 'accepted'`, `signatureId`, `signedAt`, `signedName`, `acceptedVia`),
  `signatures`, `leads` (stage `won`), and through `acceptSideEffects` the superseded estimate and
  `jobs.costing.budget`.
- No collection or table of its own.

## Permissions
- Module `perm: 'invoices'`. Switch `getpaid` in `electrical-app/js/lib/modules.js:54`, not `core`
  (off for a new company). Plan tier `pro` (`electrical-app/js/plans.js:52`).
- Server checks are those of the records it writes: `estimates` writes need the `estimates`
  permission (server/src/collections.js:82); the pay link needs `payments.online` and invoice write access.
- The pay step shows a hint to turn on Payments when the `integrations` switch is off.

## Tests
- Unit: `electrical-app/tests/getpaid.test.mjs`.
- E2E: None found for the module. (`e2e/get-paid.e2e.mjs` covers Release 1 receivables, not this screen.)
- Server: None found.

## Related docs
- [Getting paid](../office/getting-paid.md), [Release 1 contract](../releases/r1-get-paid.md) 4.2
- Sibling modules: [estimates](estimates.md), [invoices](invoices.md), [jobs](jobs.md)

## Known gaps / next upgrades
- `invoiceForEstimate()` does not look at the invoice kind (`electrical-app/js/lib/getpaid.js:30`). A
  deposit invoice made from the estimate also carries `estimateId`
  (`electrical-app/js/modules/invoices.js:307`), so a paid deposit can show the job as "Paid in full"
  when it is the newest invoice. Observed in code; not covered by a test.
- The flow tracks one invoice per estimate; progress invoices and holdback releases on the same job
  are not shown (`electrical-app/js/lib/getpaid.js:30`).
- Stripe refunds do not sync back (docs/BACKLOG.md:123).
- Consumer financing and Tap to Pay (gap-analysis-2026-10.md:223).
- No TODO, VERIFY or FIXME comments in `modules/getpaid.js` or `lib/getpaid.js`.
