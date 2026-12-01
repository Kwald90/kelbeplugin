# Submittal log (`submittals`)

Shop drawings, product data and samples tracked through the GC or engineer's review cycle, with a printable register.

## Purpose
On commercial jobs the contractor submits shop drawings, product data and samples for review before ordering or installing. Each submittal has a number per job, a spec section and description, a type, a status through the review cycle, submitted and returned dates, the reviewer and a revision number. Submitting stamps the submitted date, a review outcome stamps the returned date, and "Revise & resubmit" bumps the revision (`electrical-app/js/lib/submittals.js:1-5`). The office or PM uses it to see what is still out for review and to print the register.

## Screens
- `#/submittals` : the list. Job row on top (opens on the "Working on" job), a status card (outstanding, to revise), Open / Drafts / Closed / All, rows that swipe to the next step (Submit, record the review, resubmit), "New submittal" in the action bar. The nav bar prints the register.
- `#/submittals?jobId=:id` : the same list for one job
- A submittal opens in a sheet (`editSubmittal()`); recording a review opens a dialog to pick the outcome (`pickOutcome()`). There is no per-submittal route.

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/submittals` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/submittals.js` : the screen
- `electrical-app/js/lib/submittals.js` : pure logic
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `pickOutcome()` at `electrical-app/js/modules/submittals.js:41` : the review outcome dialog
  - `nextStep()` / `runStep()` at `electrical-app/js/modules/submittals.js:54` / `:62` : the swipe action for the status
  - `listView()` at `electrical-app/js/modules/submittals.js:73` : list, status card, segments
  - `editSubmittal()` at `electrical-app/js/modules/submittals.js:155` : the submittal sheet
  - `printRegister()` at `electrical-app/js/modules/submittals.js:239` : the printable register
  - `STATUSES` at `electrical-app/js/lib/submittals.js:22` : draft, submitted, under review, approved, approved as noted, revise & resubmit, rejected
  - `newSubmittal()` at `electrical-app/js/lib/submittals.js:54` : a new draft, numbered on the job
  - `submitPatch()` / `reviewPatch()` / `revisePatch()` at `electrical-app/js/lib/submittals.js:75` / `:81` / `:91`

## Data
- Collection `submittals`. Key fields: `number` (shown as `SUB-003 R1`), `jobId`, `clientId`, `specSection`, `description`, `type` (`product-data`, `shop-drawing`, `sample`), `status`, `submittedDate`, `returnedDate`, `reviewer`, `revision`, `notes`, `photos[]`.
- Reads `jobs` and `clients`.
- Server table `submittals` (`server/migrations/0178_submittals.sql`); registry `server/src/collections.js:248`, 4 MB per record. Schema: `electrical-app/js/schema/submittals.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/submittals.js:26`).
- Switch `submittals` in group `office` ("Office & project admin"), not core (`electrical-app/js/lib/modules.js:48`).
- Plan tier `pro` (`electrical-app/js/plans.js:61`); server feature map `server/src/services/entitlements.js:157`.
- Server: read/write `jobs` (`server/src/collections.js:249`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/submittals.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [rfis](rfis.md), [procurement](procurement.md), [files](files.md) (has a "Specs & submittals" folder category, `electrical-app/js/lib/files-classify.js:24`, not linked to this log), [jobs](jobs.md), [fielddocs](fielddocs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- Part of item 25, light commercial project management (`docs/releases/gap-analysis-2026-10.md:237`); listed under Commercial/GC in `docs/BACKLOG.md:65`.
- Submittal numbers are worked out on the device (`nextNumber()`, `electrical-app/js/lib/submittals.js:48`). Two offline devices can give the same number on one job.
- The submittal does not link to the actual PDF in Files or to a procurement item; attachments are photos only.
- No single-submittal print or transmittal; only the register prints.
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
