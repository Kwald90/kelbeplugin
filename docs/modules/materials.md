# Material requests (`materials`)

Crew ask for material from the phone; the office gets one list a day, grouped by job, and orders, fills from stock or fulfils it.

## Purpose
Anyone on the crew asks for material during the day ("need 50 two-hole clamps") from the price book or as free text, with a quantity, a job, a note and an urgent flag. It works offline as an ordinary synced collection. Waiting requests go to the office once a day at the company's time (default 3:00 pm in the company's time zone) or straight away with "Send now". The office marks requests ordered or fulfilled, takes them from stock (a stock move onto the job), rolls them into a purchase list or purchase order, and records deliveries. Crew never see prices. Requests on warranty, callback or unbilled jobs are own use by default and feed the RST self-assessment view.

## Screens
- `#/materials` : crew get one field ("What do you need?") with suggestions from the price book, then their own requests; managers get the office list with segments Waiting, To order, Ordered, Done, search, one group per job, swipe actions and a bulk action (materials.js:496-519)
- `#/materials?new=1` : opens the composer (managers) or focuses the field (crew) (materials.js:522-525)
- `#/materials?jobId=<id>` : filter to one job, also the default job for a new request (materials.js:84-88)
- `#/materials?batch=<id>` : one sent batch, the link in the office's bell notification (materials.js:68-69)
- "More": Receive a delivery (against a purchase order), Purchase orders, Stock in the shop and vans (materials.js:503-506)

## Server routes/API
Records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic `/api/v1/materialRequests` routes. Own routes in `server/src/routes/v1/materials.js` (plan feature `materials`):
- `GET /api/v1/material-requests/schedule` : next send time, how many are waiting, the last send (materials.js:20)
- `POST /api/v1/material-requests/send` : "Send now": marks waiting requests sent, notifies the office bell, emails the list when an address is set; needs write on `materialRequests` and the module switch on (materials.js:31)
- Worker: `scheduleMaterialRequestSends()` queues each company's daily send hourly, at most one scheduled send per company per local day (`server/src/services/materials.js:138`, `:52-57`)
- Receiving: "Receive a delivery" posts to `POST /api/v1/receiving/:poId` (`server/src/routes/v1/receiving.js:36`) through `receiveSheet()` in `electrical-app/js/modules/purchasing.js:1253`

## Code
- `electrical-app/js/modules/materials.js` : the crew and office screens
- `electrical-app/js/lib/materials.js` : statuses, send-time maths, grouping, purchase list, item matching (shared with the server)
- `server/src/services/materials.js` : the send (batch, bell, email, audit) and the daily schedule
- Key functions:
  - `add()` at `electrical-app/js/modules/materials.js:191` : file a request
  - `sendNow()` at `electrical-app/js/modules/materials.js:224` : sync first, then call the send route (demo marks them sent on the device)
  - `fromStock()` at `electrical-app/js/modules/materials.js:252` : take from a stock location onto the job (uses `applyMove()` from inventory)
  - `setUse()` at `electrical-app/js/modules/materials.js:274` : tag own use with a reason
  - `nextSendAt()` at `electrical-app/js/lib/materials.js:91` and `requestSettings()` at `:32` : the company's send time and time zone
  - `groupByJob()` at `electrical-app/js/lib/materials.js:123` and `purchaseList()` at `:162`
  - `sendMaterialRequests()` at `server/src/services/materials.js:46` : one send; no email when nothing is waiting

## Data
- Writes `materialRequests` (jobId, itemId, employeeId, description, qty, unit, note, urgent, status requested, sent, ordered, fulfilled or cancelled, sentAt, batchId, orderedAt, fulfilledAt, stockMoveId, fromLocationId, costCents, use, ownUseReason, costCodeId). Table `material_requests` (`server/migrations/0130_material_requests.sql`); batches in `material_request_batches` (`0131_material_request_batches.sql`).
- Settings `settings.materialRequests` (sendAt, timeZone, emailTo) are edited in Settings (`electrical-app/js/modules/settings.js:425-441`). Up to 5 email recipients; the list never carries prices.
- Reads `items`, `jobs`, `employees`, `locations`, `purchaseOrders`; office actions also write `stockMoves` and purchase orders.

## Permissions
- Module `perm: 'jobs'` (every role). Office view for managers (`auth.isManager()`, materials.js:62); costs only for people who see money (materials.js:64).
- Switch `materials` (core) in `electrical-app/js/lib/modules.js`; it owns `materialRequests`.
- Plan tier `materials: 'pro'` (`electrical-app/js/plans.js:53`).
- Server: read and write by `jobs`, `inventory` or `today`; `ownRows`, so crew see and change only their own and only while unsent; `costCents` is stripped for readers without money permissions (`server/src/collections.js:125-131`). The bell goes to owner, admin and office (`server/src/services/materials.js:24`).

## Tests
- Unit: `materials.test.mjs`
- E2E: `modules.e2e.mjs`, `purchasing.e2e.mjs`
- Server: `materials.test.js`, `purchasing.test.js`, `leaks.test.js`

## Related docs
- [Job costing](../office/job-costing.md) (fulfilled requests and own-use RST), [R1 get paid spec](../releases/r1-get-paid.md) (3.5, 6.6)
- Sibling modules: [purchasing](purchasing.md), [inventory](inventory.md), [jobs](jobs.md), [today](today.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- The list is emailed through the platform outbox, not the company's own email integration (docs/BACKLOG.md:150).
- A changed send time is picked up when the worker re-reads it hourly, not at once (docs/BACKLOG.md:150).
- Kelvin to decide who in the office gets the bell (owner, admin, office today) and whether foremen should (docs/BACKLOG.md:151).
