# Service (`service`)

Recurring maintenance agreements and a registry of the equipment installed at customer sites.

## Purpose
The office keeps service agreements (for example quarterly generator maintenance) with a frequency and a next-due date. "Log a visit" records the visit, moves the due date one interval on, and can create a job for the crew. Everyone can see and edit the site assets list: panels, generators, EV chargers and other gear with make, model, serial, warranty and nameplate photos. There is no background scheduler; the Due list is worked out from `nextDueDate` and visits are logged by hand (`electrical-app/js/lib/service.js:1-9`).

## Screens
- `#/service?tab=due` : active agreements due for a visit, swipe to log a visit (office)
- `#/service?tab=agreements` : the agreement list, New agreement in the action bar (office)
- `#/service?tab=assets` : equipment grouped by site (customer), search shows once there are more than 8 (everyone)
- `#/service/asset/<id>` : one asset: equipment, site, nameplate, nameplate photos, dates and notes; edits save as you type
(Routes from the header of `electrical-app/js/modules/service.js:1-5`. People without the `clients` permission only get the assets tab, service.js:46-51.)

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic `/api/v1/serviceAgreements` and `/api/v1/assets` record routes (`server/src/routes/v1/records.js:35-99`).

## Code
- `electrical-app/js/modules/service.js` : the screen
- `electrical-app/js/lib/service.js` : frequencies, new records, due check, visit patch, warranty state (pure)
- Key functions:
  - `home()` at `electrical-app/js/modules/service.js:43` : segments, Due count and the tab views
  - `editAgreement()` at `electrical-app/js/modules/service.js:106` : new and edit agreement sheet
  - `logVisit()` at `electrical-app/js/modules/service.js:167` : record a visit and optionally create a job
  - `assetsTab()` at `electrical-app/js/modules/service.js:205` and `assetView()` at `:237` : the asset list and one asset
  - `isDue()` at `electrical-app/js/lib/service.js:65` : is an active agreement due on or before a date
  - `logVisitPatch()` at `electrical-app/js/lib/service.js:71` : add the visit and move `nextDueDate` one interval on
  - `warrantyState()` at `electrical-app/js/lib/service.js:104` : expired, expiring (60 days) or ok

## Data
- Writes `serviceAgreements` (clientId, jobId, title, frequency, intervalMonths, priceCents, billing per-visit, monthly or annual, status active, paused or ended, startDate, nextDueDate, lastVisitAt, visits, assetIds, notes). Table `service_agreements` (`server/migrations/0166_service.sql`).
- Writes `assets` (clientId, jobId, name, type, location, make, model, serial, specs, installedAt, warrantyUntil, lastServiceAt, status, notes, photos). Table `assets` (`server/migrations/0166_service.sql`).
- "Log a visit" with "Also create a job" adds a `jobs` record with status scheduled (service.js:183-186).
- Reads `clients` and `jobs`.

## Permissions
- Module `perm: 'jobs'`. The Due and Agreements tabs need `clients` (service.js:46).
- Switch `service` (core) in `electrical-app/js/lib/modules.js`; it owns the `serviceAgreements` and `assets` collections.
- Plan tier `service: 'pro'` (`electrical-app/js/plans.js:57`).
- Server: `serviceAgreements` read and write need `clients`; `assets` read and write need `jobs` (`server/src/collections.js:200-207`).

## Tests
- Unit: `service.test.mjs`
- E2E: None found
- Server: `unit.test.js` (schema validation of agreements and assets, line 172)

## Related docs
- [The flow guide](../ux/flow-guide.md)
- Sibling modules: [memberships](memberships.md) (the recurring-billing cousin), [jobs](jobs.md), [clients](clients.md)

## Known gaps / next upgrades
- Agreements store a price and a billing choice, but nothing bills them; auto-billing depends on the client portal (docs/releases/gap-analysis-2026-10.md:202-207). Confirmed: `service.js` creates no invoices.
- No scheduler: due visits do not raise a notification or a job on their own (`electrical-app/js/lib/service.js:7-9`).
- Warranty and callback (RMA) loop is listed as not built (docs/BACKLOG.md:69). Jobs can be tagged warranty or callback (jobs.js:686), but no field links a callback to the original job or asset.
- No end-to-end test covers this screen.
