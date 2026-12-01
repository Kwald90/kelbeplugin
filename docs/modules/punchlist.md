# Punch list (`punchlist`)

The end-of-job deficiency list: items by area, trade and severity, with photos, resolve/reopen and a printable report.

## Purpose
A punch item is one deficiency on a job: an area, a description, the trade responsible, a severity (high, medium, low) and a status (open or closed). It can be assigned to an employee, given a due date and carry before/after photos. Resolving an item closes it and stamps who closed it and when. Crews and foremen use it to work down the snag list before handover, and the office prints it for the client (`electrical-app/js/modules/punchlist.js:1-8`).

## Screens
- `#/punchlist` : the list. Job row on top (opens on the "Working on" job), a status card (open, high severity, overdue, resolved counts), Open / Closed / All, search, items grouped by area. Swipe a row to Resolve or Reopen.
- `#/punchlist?jobId=:id` : the same list for one job
- Add or edit an item opens a sheet (`editItem()`); there is no per-item route.
- Print punch report: the printer button in the nav bar.
- Also reachable from the "Working on" job shortcuts (`electrical-app/js/lib/job-focus-ui.js:14`).

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/punchItems` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/punchlist.js` : the screen
- `electrical-app/js/lib/punchlist.js` : pure logic
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- `electrical-app/js/lib/safety-capture.js` : the photo strip (`photoStrip`)
- Key functions:
  - `listView()` at `electrical-app/js/modules/punchlist.js:37` : list, status card, filters, swipe to resolve
  - `editItem()` at `electrical-app/js/modules/punchlist.js:118` : the add/edit sheet
  - `printReport()` at `electrical-app/js/modules/punchlist.js:203` : the printable report grouped by area
  - `newPunchItem()` at `electrical-app/js/lib/punchlist.js:28` : a new item on a job
  - `resolvePatch()` / `reopenPatch()` at `electrical-app/js/lib/punchlist.js:59` / `:65` : close and reopen
  - `groupByArea()` at `electrical-app/js/lib/punchlist.js:90` : rows by area
  - `summarize()` at `electrical-app/js/lib/punchlist.js:103` : counts for the status card

## Data
- Collection `punchItems`. Key fields: `jobId`, `clientId`, `area`, `description`, `trade` (free text with a suggestion list, `TRADES` at `electrical-app/js/lib/punchlist.js:19`), `severity`, `status`, `assigneeId`, `dueDate`, `photos[]`, `notes`, `openedAt`, `resolvedAt`, `resolvedBy`.
- Reads `jobs`, `employees` (assignee) and `clients`.
- Server table `punch_items` (`server/migrations/0172_punchlist.sql`); registry `server/src/collections.js:222`, 4 MB per record. Schema: `electrical-app/js/schema/punchItems.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/punchlist.js:26`).
- Switch `punchlist` in group `work`, not core, so off for a new company (`electrical-app/js/lib/modules.js:43`).
- Plan tier `pro` (`electrical-app/js/plans.js:59`); server feature map `server/src/services/entitlements.js:152`.
- Server: read/write `jobs` (`server/src/collections.js:223`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/punchlist.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [jobs](jobs.md), [dailylog](dailylog.md), [rfis](rfis.md), [fielddocs](fielddocs.md), [drawings](drawings.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- Punch items are not pinned on the drawings, and there is no closeout package that pulls them in (`docs/releases/gap-analysis-2026-10.md:237`).
- Shipped in v0.15.0, off by default (`docs/BACKLOG.md:33`, `docs/BACKLOG.md:59`).
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
