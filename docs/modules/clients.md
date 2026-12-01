# Clients (`clients`)

The customer list, and one page per client with their jobs, quotes, invoices, leads, drawings, tax-exemption evidence and credit terms.

## Purpose
The office keeps every customer here: name, contact details, type (residential, commercial, industrial), tags and notes. A client page shows what they owe, their open jobs and every record linked to them, and starts a new job, estimate or lead for them. Release 1 added the tax-exemption evidence group and the credit group (application, limit, terms, statement email, reminders, hold override) plus a printable blank credit application (see [r1-get-paid](../releases/r1-get-paid.md) 3.2 and 4.6). The file also holds small form helpers (`moreFields`, `switchRow`, `controlRow`) that the leads, sequences and service screens reuse.

## Screens
- `#/clients` : search, a type segment (All, Residential, Commercial, Industrial), and rows grouped A to Z once there are more than 12. Swipe a row to call, email or edit. `?type=` preselects the segment; `?new=1` opens the new-client sheet.
- `#/clients/:id` : status card (credit hold, amount owed, or open jobs), contact rows, "Work with this client" rows, tax exemption group, credit group, a QuickBooks lookup row when available, and Delete.
- `#/clients/:id?tab=jobs|estimates|invoices|leads|drawings` : one record type for the client, with sibling tabs. A tab for a module that is switched off is left out; its records are kept.

## Server routes/API
- None of its own: records sync through `/v1/sync` (see [sync](sync.md)). The screen makes no direct API calls.
- The credit hold shown on the page is written by the server, not the device. `POST /api/v1/receivables/recheck/:clientId` (server/src/routes/v1/receivables.js:83) queues the recompute; the Invoices screen calls it after a payment (electrical-app/js/modules/invoices.js:67).
- `GET /api/v1/statements/:clientId` and `POST /api/v1/statements/:clientId/send` (receivables.js:28, :49) build and email a statement; they are called from Invoices, not from this screen.

## Code
- `electrical-app/js/modules/clients.js` : the screen
- `electrical-app/js/lib/exemption.js` : exemption bases (`EXEMPT_BASES`, line 16) and checks
- `electrical-app/js/lib/tax.js` : `PROVINCES`, `provincialTaxId`, `exemptNumberProblem`
- `electrical-app/js/lib/qbo-ui.js` : `qboBadge`, `lookupAction` for the QuickBooks link
- Key functions:
  - `clientBalanceCents()` at `electrical-app/js/modules/clients.js:31` : sum of open balances on sent invoices for a client
  - `invoiceClientId()` at `electrical-app/js/modules/clients.js:26` : an invoice's client, else its job's client
  - `openClientSheet()` at `electrical-app/js/modules/clients.js:70` : add or edit a client (used by leads too)
  - `listView()` at `electrical-app/js/modules/clients.js:112` and `detailView()` at `:188` : the two screens
  - `exemptionRows()` at `electrical-app/js/modules/clients.js:347` and `openExemptionSheet()` at `:373` : exemption evidence
  - `creditLimitFrom()` at `electrical-app/js/modules/clients.js:453` : blank means no limit, $0 is a real limit
  - `openCreditSheet()` at `electrical-app/js/modules/clients.js:459` : credit details and the hold override (a forced hold needs a reason)
  - `creditApplicationNode()` at `electrical-app/js/modules/clients.js:510` : the printable credit application

## Data
- Writes `clients`: `name`, `phone`, `email`, `address`, `type`, `billingMode` (`tm`, `fixed` or null), `tags`, `notes`, the `taxExempt*` fields (`taxExemptBasis`, `taxExemptNumber`, `taxExemptProvince`, `taxExemptDetails`, `taxExemptCheckedAt`) and `credit` (`applicationStatus`, dates, `limitCents`, `termsDays`, `statementEmail`, `remindersPaused`, `holdOverride`, `note`).
- `credit.hold` is read only: the server restores it on every device write unless the writer is the receivables system (server/src/auth/access.js:644).
- Reads `jobs`, `estimates`, `invoices`, `payments`, `leads`, `drawings` (heavy drawing fields omitted).
- Deleting a client keeps its jobs; they lose the client link.
- Table `clients` from server/migrations/0003_collections.sql; schema electrical-app/js/schema/clients.json; registry server/src/collections.js:75.

## Permissions
- Module `perm`: `clients`. Switch `clients` in electrical-app/js/lib/modules.js, `core: true`. Plan tier `pro` (electrical-app/js/plans.js:51).
- Editing exemption evidence needs `clients`; editing credit needs `invoices`. The credit limit shows only to people who see money.
- Server: read and write rules at server/src/collections.js:75 (write needs `clients` or `leads`). `credit.limitCents` is a money field stripped for readers who do not see money (server/src/auth/access.js:195).

## Tests
- Unit: electrical-app/tests/exemption.test.mjs, electrical-app/tests/receivables.test.mjs (pure logic the screen uses). No unit test imports the module itself.
- E2E: electrical-app/tests/e2e/rst.e2e.mjs (exemption card), electrical-app/tests/e2e/accounts.e2e.mjs, electrical-app/tests/e2e/collections.e2e.mjs, electrical-app/tests/e2e/get-paid.e2e.mjs.
- Server: server/test/receivables.test.js (credit hold), server/test/leaks.test.js, server/test/unit.test.js.

## Related docs
- [r1-get-paid](../releases/r1-get-paid.md), [getting paid](../office/getting-paid.md), [flow guide](../ux/flow-guide.md), [QuickBooks](../integrations/quickbooks.md)
- Sibling modules: [leads](leads.md), [sequences](sequences.md), [jobs](jobs.md), [invoices](invoices.md), [estimates](estimates.md)

## Known gaps / next upgrades
- A client portal (view, sign and pay) is not built (docs/BACKLOG.md:132), and it must hide records in `needs_review` or pulled from QuickBooks until released (docs/BACKLOG.md:177).
- A two-way SMS inbox per client is listed under service dispatch (docs/releases/gap-analysis-2026-10.md:179).
- No TODO or VERIFY comments in clients.js.
