# RFI log (`rfis`)

Requests for information to the GC or engineer, tracked by job and status, with a printable RFI and a printable register.

## Purpose
On commercial work the electrical contractor raises RFIs when the drawings or specs leave a question. Each RFI has a number per job, a subject and question, a discipline, who it is to, the date raised and the date the answer is needed, a status (open, answered, closed), the answer and its date, cost and schedule impact flags, and photo attachments. The office or foreman tracks what is still waiting and prints a single RFI to send or the full register (`electrical-app/js/modules/rfis.js:1-8`).

## Screens
- `#/rfis` : the list. Job row on top (opens on the "Working on" job), a status card (open, overdue, waiting to close), status segments, rows that swipe to the next step (Answered, Close out, Reopen), "New RFI" in the action bar. The nav bar prints the register.
- `#/rfis?jobId=:id` : the same list for one job
- An RFI opens in a sheet (`editRfi()`) with a print button for that RFI; there is no per-RFI route.
- Also reachable from the "Working on" job shortcuts (`electrical-app/js/lib/job-focus-ui.js:16`).

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/rfis` also exist (`server/src/routes/v1/records.js:35`). Nothing is emailed from the app; the RFI is printed or saved as a PDF and sent by hand.

## Code
- `electrical-app/js/modules/rfis.js` : the screen
- `electrical-app/js/lib/rfis.js` : pure logic
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `nextStep()` at `electrical-app/js/modules/rfis.js:38` : the swipe action for the RFI's status
  - `listView()` at `electrical-app/js/modules/rfis.js:44` : list, status card, segments
  - `editRfi()` at `electrical-app/js/modules/rfis.js:117` : the RFI sheet
  - `printOne()` / `printRegister()` at `electrical-app/js/modules/rfis.js:242` / `:272` : one RFI, or the register
  - `nextNumber()` at `electrical-app/js/lib/rfis.js:26` : next number on the job (highest + 1)
  - `newRfi()` at `electrical-app/js/lib/rfis.js:32` : a new open RFI
  - `answerPatch()` / `closePatch()` at `electrical-app/js/lib/rfis.js:69` / `:75` : status moves
  - `summarize()` at `electrical-app/js/lib/rfis.js:103` : counts for the status card

## Data
- Collection `rfis`. Key fields: `number` (shown as `RFI-001`), `jobId`, `clientId`, `subject`, `discipline` (suggestions in `DISCIPLINES`, `electrical-app/js/lib/rfis.js:20`), `question`, `status`, `dateRaised`, `neededBy`, `toName`, `answer`, `answeredDate`, `answeredBy`, `costImpact`, `scheduleImpact`, `notes`, `photos[]` (up to 8).
- Reads `jobs` and `clients`.
- Server table `rfis` (`server/migrations/0177_rfis.sql`); registry `server/src/collections.js:243`, 4 MB per record. Schema: `electrical-app/js/schema/rfis.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/rfis.js:26`).
- Switch `rfis` in group `office` ("Office & project admin"), not core (`electrical-app/js/lib/modules.js:47`).
- Plan tier `pro` (`electrical-app/js/plans.js:61`); server feature map `server/src/services/entitlements.js:156`.
- Server: read/write `jobs` (`server/src/collections.js:244`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/rfis.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [submittals](submittals.md), [procurement](procurement.md), [jobs](jobs.md), [drawings](drawings.md), [fielddocs](fielddocs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- Light commercial project management (RFIs, submittals, punch lists on drawings, closeout package) is item 25 of the gap analysis (`docs/releases/gap-analysis-2026-10.md:237`); this log covers the RFI part only.
- RFI numbers are worked out on the device from the RFIs it has (`electrical-app/js/lib/rfis.js:26-29`). Two devices that raise an RFI on the same job while offline can give the same number; the server does not renumber.
- No email send to the GC or engineer; print or PDF only.
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
