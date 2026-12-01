# Procurement / long-lead log (`procurement`)

Long-lead gear tracked from order to delivery on each job, with at-risk flags and a printable log.

## Purpose
Switchgear, transformers, panels and large breakers can take weeks or months to arrive and hold up a whole job if ordered late. This log keeps one record per item: the job, description, vendor, an optional link to a purchase order, quantity, where it is in the buying pipeline (to order, quoted, ordered, released, shipped, delivered), order, promised and need-by dates, lead time in weeks, a delivered flag and notes. It flags items at risk and prints a log for the PM or a site meeting (`electrical-app/js/modules/procurement.js:1-8`).

## Screens
- `#/procurement` : the log. Status card with what is at risk, a job row that opens a picker (opens on the "Working on" job), segments (Outstanding, Delivered, All), search over description, vendor, notes, job and PO number, then one group per job with a row per item. Tap to edit in a sheet; swipe to mark delivered. "Add item" in the action bar. The nav bar prints the log.
- `#/procurement?jobId=:id` : the log for one job
- Items open in a sheet (`editItem()`); there is no per-item route.

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/procurementItems` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/procurement.js` : the screen (does not use the fielddocs kit; it has its own list layout)
- `electrical-app/js/lib/procurement.js` : pure logic
- Key functions:
  - `listView()` at `electrical-app/js/modules/procurement.js:42` : the log, status card, segments, search
  - `editItem()` at `electrical-app/js/modules/procurement.js:162` : the item sheet, with a PO picker from `purchaseOrders` (line 169)
  - `printLog()` at `electrical-app/js/modules/procurement.js:275` : the printable log
  - `PROC_STATUSES` at `electrical-app/js/lib/procurement.js:11` : the buying pipeline; `committed` once money is spent
  - `newProcurementItem()` at `electrical-app/js/lib/procurement.js:26` : a new item on a job
  - `atRiskReason()` at `electrical-app/js/lib/procurement.js:60` : promised after need-by, promised date passed, or need-by passed
  - `markDeliveredPatch()` at `electrical-app/js/lib/procurement.js:84` : mark delivered with a date
  - `summarize()` at `electrical-app/js/lib/procurement.js:119` : counts for the status card

## Data
- Collection `procurementItems`. Key fields: `jobId`, `clientId`, `description`, `vendor`, `purchaseOrderId`, `quantity`, `status`, `orderDate`, `promisedDate`, `needByDate`, `leadTimeWeeks`, `delivered`, `deliveredDate`, `notes`.
- Reads `jobs`, `clients` and `purchaseOrders` (from the Purchasing module, for the PO number and picker).
- Server table `procurement_items` (`server/migrations/0180_procurement.sql`); registry `server/src/collections.js:258`, 128 KB per record; `purchase_order_id` is a generated column. Schema: `electrical-app/js/schema/procurementItems.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/procurement.js:28`).
- Switch `procurement` in group `office` ("Office & project admin"), not core (`electrical-app/js/lib/modules.js:50`).
- Plan tier `pro` (`electrical-app/js/plans.js:62`); server feature map `server/src/services/entitlements.js:159`.
- Server: read/write `jobs` (`server/src/collections.js:259`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/procurement.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [purchasing](purchasing.md) (purchase orders), [submittals](submittals.md), [rfis](rfis.md), [jobs](jobs.md)
- [supplier email](../office/supplier-email.md), [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- The PO link is one-way and by id only. A PO's status or delivery does not update the procurement item; the delivered flag is set by hand (no purchasing or receiving code reads `procurementItems`).
- At-risk flags show only in the app; there is no notification when an item becomes at risk.
- Shipped in v0.16.0 under the "Office & project admin" switch group (`docs/BACKLOG.md:35-36`, `docs/BACKLOG.md:59`).
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
