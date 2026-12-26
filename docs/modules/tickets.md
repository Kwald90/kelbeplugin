# Field tickets (`tickets`)

Signed extra-work and T&M tickets written on the phone, offline, with no prices on them; the office prices and bills them afterwards.

## Purpose
When a customer asks for work that is not in the job, the electrician writes a ticket (labour, material, equipment, photos), and the customer or the GC's super signs it on the phone or refuses. The office then prices it into a change order (fixed-price job), bills it with the T&M invoice, or drafts a service invoice. Signed and refused tickets cannot be changed or deleted, only voided by the office. The user guide is [docs/field/tickets.md](../field/tickets.md); the build contract is [r1-get-paid.md](../releases/r1-get-paid.md) section 4.1.

## Screens
- `#/tickets` : the list. Crew see their own tickets; the office sees everyone's, stale drafts and Settings. Job row, segments (All, Drafts, Signed, Done), rows by day, "New ticket" in the action bar. A `?status=` link opens on one status.
- `#/tickets/new?jobId=` : creates a draft on the job with labour prefilled from today's time
- `#/tickets/:id` : write the ticket, "Get it signed" or "Customer won't sign"; office rows to send a copy or written notice, record an email acceptance, price it into a change order, print, void
- `#/tickets/batch?jobId=` : the super signs up to 30 of a job's drafts at once
- `#/tickets/settings` : agreement text, record location with signatures, notice on refusal, stale-draft days, T&M billing source
- Entry points: the Field tickets block on My day (`electrical-app/js/modules/today.js:379`) and the job's Tickets tab.

## Server routes/API
Records sync through `/api/v1/sync` (see [sync](sync.md)); signatures sync first through the `signatures` collection.
- `POST /api/v1/tickets/:id/send` `{ kind: 'copy' | 'notice' }` : email a copy to the signer or the written notice to the GC; office only (`invoices`), full sign-in, plan feature `integrations.email`; audited (`server/src/routes/v1/tickets.js:15`, `server/src/services/tickets.js:161`). Called from `electrical-app/js/modules/tickets.js:349`.
- Ticket numbers T-1001 onward are given by the server on the first sync (`nextTicketNumber()`, `server/src/services/write-guards.js:141`, used at `:82`).
- `tickets_sweep` worker job, every 15 minutes per company: tells the office about signed tickets, emails the signer a copy, queues the refusal notice, drafts a service invoice (`runTicketsSweep()`, `server/src/services/tickets.js:82`).

## Code
- `electrical-app/js/modules/tickets.js` : the screen
- `electrical-app/js/lib/tickets.js` : pure logic (shared with the server)
- `electrical-app/js/lib/esign.js` : signature capture, email acceptance, signing notice
- `electrical-app/js/lib/tm.js` : job billing mode (T&M or fixed)
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `listView()` / `detailView()` at `electrical-app/js/modules/tickets.js:58` / `:147`
  - `batchView()` / `settingsView()` at `electrical-app/js/modules/tickets.js:478` / `:525`
  - `newTicket()` at `electrical-app/js/lib/tickets.js:46` : a draft for a job
  - `prefillLabour()` at `electrical-app/js/lib/tickets.js:63` : hours from today's time entries
  - `ticketProblems()` at `electrical-app/js/lib/tickets.js:82` : what blocks signing
  - `ticketToChangeOrder()` at `electrical-app/js/lib/tickets.js:154` : pricing into a change order
  - `ticketRule()` at `server/src/auth/access.js:507` : server rules on who may change a ticket and how

## Data
- Collection `fieldTickets`. Key fields: `number`, `jobId`, `clientId`, `employeeId`, `kind` (`tm`, `extra`), `status` (`draft`, `signed`, `refused`, `priced`, `billed`, `void`), labour, material and equipment lines, up to 4 photos of 250 KB (`electrical-app/js/lib/tickets.js:17-18`), `pricingBasis`, `signatureId`, `signedAt`, `signerName`, `refusal`, `notice`, `changeOrderId`, `invoiceId`, `office`.
- Also writes `signatures`, `stockMoves` (van stock onto the job), and `jobs.changeOrders`; reads `timeEntries`, `items`, `equipment`, `materialRequests`, `employees`.
- Settings: `settings.tickets` (`electrical-app/js/modules/tickets.js:545`).
- Server table `field_tickets` (`server/migrations/0161_r1_collections.sql`); registry `server/src/collections.js:168`, `ownRows: true`, 1.5 MB per record. Schema: `electrical-app/js/schema/fieldTickets.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/tickets.js:42`). Office actions need `invoices` and money visibility (`:54`).
- Switch `tickets` in group `work`, `core: true` (`electrical-app/js/lib/modules.js:38`).
- Plan tier `pro` (`electrical-app/js/plans.js:56`); server feature map `server/src/services/entitlements.js:133`.
- Server: read `jobs`, `today`, `invoices`, `estimates`; write `jobs`, `today`; non-managers write only their own rows (`server/src/collections.js:168-171`). After signing, only the office prices, bills or voids (`server/src/auth/access.js:507-529`).

## Tests
- Unit: `electrical-app/tests/tickets.test.mjs`, `signing.test.mjs`, `tm.test.mjs`, `closeout.test.mjs`, `month-end.test.mjs`, `receivables.test.mjs`, `modules.test.mjs`
- E2E: `electrical-app/tests/e2e/get-paid.e2e.mjs`, `collections.e2e.mjs`, `costing.e2e.mjs`
- Server: `server/test/tickets-flow.test.js`, `r1-collections.test.js`, `isolation.test.js`, `unit.test.js`

## Related docs
- [Field tickets user guide](../field/tickets.md), [getting paid](../office/getting-paid.md), [job costing](../office/job-costing.md), [r1-get-paid.md](../releases/r1-get-paid.md)
- [jobs](jobs.md), [invoices](invoices.md), [dailylog](dailylog.md), [fielddocs](fielddocs.md)

## Known gaps / next upgrades
- Sending a copy or a written notice by hand works since v0.34.1 (the route was never registered before). The company needs its own email connected; at most 200 customer emails a day (`server/src/services/send-cap.js`); the app shows the address and asks first.
- `createTicketHandlers()` and `scheduleTicketsSweep()` (`server/src/services/tickets.js:197`, `:213`) are not wired into `server/src/worker.js`, so the 15-minute sweep (office alerts, signer copies, refusal notices, service draft invoices) does not run. It emails customers with nobody pressing a button, so it waits for Kelvin's yes. [docs/field/tickets.md](../field/tickets.md) describes that behaviour as live.
- The adjudication evidence pack built from signed tickets, the daily log and change orders is not built (`docs/releases/gap-analysis-2026-10.md:231`).
- Photos and signatures stay small data URLs until object storage lands (`docs/releases/r1-get-paid.md:91`).
