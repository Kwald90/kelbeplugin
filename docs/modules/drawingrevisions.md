# Drawing register (`drawingrevisions`)

A register of the construction drawings on a job and which revision of each is current, with revision history, supersede/void and a printable register and transmittal.

## Purpose
One row per drawing: number, title, discipline, the revision in force and a revision history, with a status of current, superseded or void (`electrical-app/js/modules/drawingrevisions.js:1-7`). It is a transmittal register for commercial work, not the canvas drawings in [drawings](drawings.md); the two collections are not linked. The office or foreman logs each revision as it arrives from the engineer or GC, so the crew builds from the current set.

## Screens
- `#/drawingrevisions` : the register, opened on the "Working on" job; a Job filter, All / Current / Superseded / Void, search by number, title or discipline; one list per discipline
- `#/drawingrevisions?jobId=:id` : the register for one job (`__none` for drawings not on a job)
- Tap a row: a sheet to edit the drawing, log a revision, mark superseded or void, reinstate, or delete. Swipe a row to supersede or reinstate.
- Print register: the printer button in the nav bar.

## Server routes/API
None of its own: records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)). Generic record routes `/api/v1/drawingRevisions` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/drawingrevisions.js` : the screen
- `electrical-app/js/lib/drawing-revisions.js` : pure logic (record shapes, status patches, filters, grouping, summary)
- `electrical-app/css/drawingrevisions.css` : styles, loaded on first render
- Key functions:
  - `listView()` at `electrical-app/js/modules/drawingrevisions.js:44` : the register, filters and swipe actions
  - `editDrawing()` at `electrical-app/js/modules/drawingrevisions.js:136` : the drawing sheet and revision form
  - `printRegister()` at `electrical-app/js/modules/drawingrevisions.js:273` : the printed register / transmittal
  - `newDrawing()` at `electrical-app/js/lib/drawing-revisions.js:57` : a new register row
  - `addRevision()` at `electrical-app/js/lib/drawing-revisions.js:78` : log a revision and make it current
  - `markSupersededPatch()` / `markVoidPatch()` / `reinstatePatch()` at `electrical-app/js/lib/drawing-revisions.js:86` / `:88` / `:90`
  - `groupByDiscipline()` at `electrical-app/js/lib/drawing-revisions.js:138` and `summarize()` at `:151`

## Data
- Collection `drawingRevisions`. Key fields: `jobId`, `clientId`, `number`, `title`, `discipline` (E, A, S, M, P, FA, T, I, C, O; `electrical-app/js/lib/drawing-revisions.js:23`), `currentRev`, `status` (`current`, `superseded`, `void`), `notes`, `createdBy`, `revHistory[]` (rev, date, description, receivedFrom, superseded). Up to 100 revisions per drawing (`:39`). Schema: `electrical-app/js/schema/drawingRevisions.json`.
- Reads `jobs` and `clients` (print), and `settings.company` for the print header.
- Server table `drawing_revisions` (`server/migrations/0179_drawing_revisions.sql`); registry `server/src/collections.js:253`, 256 KB per record.

## Permissions
- Module `perm: 'drawings'` (`electrical-app/js/modules/drawingrevisions.js:29`).
- Switch `drawingrevisions` in group `office` ("Office & project admin"), not core (`electrical-app/js/lib/modules.js:49`).
- Plan tier `pro` (`electrical-app/js/plans.js:62`); server feature map `server/src/services/entitlements.js:158`.
- Server: read/write `jobs` (`server/src/collections.js:254`), not `drawings` as the screen uses. Every built-in role has both (`server/src/auth/permissions.js:14-20`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `drawing-revisions.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [drawings](drawings.md), [submittals](submittals.md), [rfis](rfis.md), [jobs](jobs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- A register row does not link to a sheet in [drawings](drawings.md), by design (`electrical-app/js/modules/drawingrevisions.js:4`).
- A closeout package (as-builts, panel directories, O&M manuals, final permit) is not built (`docs/releases/gap-analysis-2026-10.md:237`).
- `docs/BACKLOG.md:66` still lists drawing revision control as not built; it shipped in v0.16.0 (`docs/BACKLOG.md:35-36`).
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
