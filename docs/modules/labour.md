# Labour and rates (`labour`)

Crew levels with cost rate, charge rate and productivity; assembly time by level; apprentice hours by level and ratio; certified payroll CSV.

## Purpose
Each crew level (apprentice years, journeyman, foreman, other) carries a cost rate, a charge rate and
a productivity factor, so the same work takes a 1st-year apprentice longer than a journeyman and
costs a different amount. The office sets the levels and the baseline level that assembly hours are
quoted at, sees how one assembly's time, cost, charge and margin change by level, and rolls real
timesheet hours up by level with the apprentice to journeyman ratio. It shows pay rates, so it is
office only.

## Screens
- `#/labour?tab=levels` (default) : the level table (productivity, cost, charge), add and edit in a
  form sheet, swipe to archive or restore, and the baseline level for assembly hours.
- `#/labour?tab=assembly` : pick an assembly or type journeyman hours; one row per active level with
  hours, cost, charge and margin.
- `#/labour?tab=apprentices` : a date range (default the last 14 days), tiles for total, apprentice,
  journeyman plus foreman hours and the ratio, hours by level, a level picker per person, and the
  "Certified payroll CSV" export (hours by project, worker and classification).

## Server routes/API
- None of its own: settings and employee changes sync through /v1/sync (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/labour.js` : the screen
- `electrical-app/js/lib/labour-levels.js` : pure logic
- Key functions:
  - `drawLevels()` at `electrical-app/js/modules/labour.js:64`, `drawAssembly()` at `electrical-app/js/modules/labour.js:142`, `drawApprentices()` at `electrical-app/js/modules/labour.js:208`
  - `peopleFromEmployees()` at `electrical-app/js/modules/labour.js:194` : folds employee records that share a name into one person
  - `normalizeLevels()` at `electrical-app/js/lib/labour-levels.js:48` and `baselineLevel()` at `electrical-app/js/lib/labour-levels.js:80`
  - `effectiveHours()` at `electrical-app/js/lib/labour-levels.js:94` : hours scaled by productivity
  - `labourByLevel()` at `electrical-app/js/lib/labour-levels.js:116` : one assembly across every level
  - `apprenticeHours()` at `electrical-app/js/lib/labour-levels.js:165` : hours by level and the ratio
  - `certifiedRows()` and `certifiedCsv()` at `electrical-app/js/lib/certified-payroll.js:19` and `:53`
- The estimate builder uses `activeLevels()` and `levelById()` for its optional crew level
  (`electrical-app/js/modules/estimates.js:372`).

## Data
- Writes settings `labourLevels` (normalized list: `id`, `name`, `kind`, `year`, `productivityPct`,
  `costCents`, `chargeCents`, `archived`) and `baselineLevelId`, via `store.saveSettings`.
- Writes `employees.labourLevelId` on every record folded into one person.
- Reads `assemblies` (`labourHours`), `employees` (`active`, `role`, `rateCents`), `timeEntries`
  (correction entries skipped), `jobs`.
- No tables of its own. Defaults are `DEFAULT_LEVELS` (`electrical-app/js/lib/labour-levels.js:24`).

## Permissions
- Module `perm: 'employees'` (group `people`). Switch `labour` in `electrical-app/js/lib/modules.js:63`,
  `core: true`. Plan tier `pro` (`electrical-app/js/plans.js:53`).
- Server: `employees` writes need the `employees` permission (server/src/collections.js:88). The
  `settings` record accepts writes from `settings`, `estimates`, `invoices` or `jobs`
  (server/src/collections.js:98).

## Tests
- Unit: `electrical-app/tests/labour-levels.test.mjs` (also imports `modules/labour.js`),
  `certified-payroll.test.mjs`.
- E2E: None found.
- Server: None found.

## Related docs
- [Job costing](../office/job-costing.md) (burden and labour cost)
- [Rules table](../office/rules-table.md)
- Sibling modules: [assemblies](assemblies.md), [estimates](estimates.md), [employees](employees.md),
  [time](time.md)

## Known gaps / next upgrades
- Apprentice ratio warning at dispatch, school-block dates, and the 15-day notice when an apprentice
  leaves (gap-analysis-2026-10.md:167). The ratio shows only on this screen.
- The gap analysis asks for hours from approved timesheets (gap-analysis-2026-10.md:167); the roll-up
  counts every non-correction entry without checking approval (`electrical-app/js/modules/labour.js:252`).
- VERIFY the 1:1 ratio for agreements registered since 2024-10-30 (gap-analysis-2026-10.md:168).
- Apprentice logbook in the provincial board format (docs/BACKLOG.md:73).
- No TODO, VERIFY or FIXME comments in `modules/labour.js` or `lib/labour-levels.js`.
