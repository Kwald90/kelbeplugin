# Work plans (`workplan`)

Foremen break a job into phases over its working days, split the work into daily tasks per person, publish each day's lists, run the morning meeting and read crew KPIs.

## Purpose
A work plan covers one job: its working days (weekends and provincial holidays skipped), phases and crew. Tasks are one per worker per day. A foreman spreads a quantity or hours across days and people, warns on over-capacity days, and publishes a day (the evening before or that morning) so the tasks reach each worker's [Today](today.md) list. The meeting mode walks the crew through the day and records who said "Got it". KPIs report what was recorded (tasks done, on time, planned vs actual hours, quantity per hour, blocked time, evidence, rework), with a note that they are not a measure of how good anyone is.

## Screens
- `#/workplan` : the plan list (workplan.js:430)
- `#/workplan/new` : the list with the new-plan sheet open (workplan.js:51); `?jobId=` picks the job (workplan.js:510)
- `#/workplan/kpis` : crew KPIs across every plan, needs `kpis` (workplan.js:1062)
- `#/workplan/<id>?tab=board|tasks|kpis|setup` : one plan: day board with drag to move, task list, the plan's KPIs, setup (workplan.js:588)
- `#/workplan/<id>/meeting` : the daily meeting, full screen; `?date=` picks the day (workplan.js:975)
(Routes from the header of `electrical-app/js/modules/workplan.js:1-11`.)

## Server routes/API
Records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic record routes. Special endpoints and hooks:
- `GET /api/v1/kpis?from=&to=[&planId=&jobId=&employeeId=]` : crew KPIs and a plan's progress, computed with the PWA's own `lib/kpis.js`; at most 400 days and 20,000 tasks; read-only (`server/src/routes/v1/kpis.js:28`). The screen computes KPIs on the device and does not call it; it is for the API and HQ.
- After every work-task write, `afterTaskWrite()` raises bell notifications: "Your list for <day> is ready" to the worker when a day is published, and "<worker> is blocked on <task>" to people with `workplan` (`server/src/services/workplan-events.js:21`, called from `server/src/services/records.js:35`).

## Code
- `electrical-app/js/modules/workplan.js` : the screens
- `electrical-app/js/lib/workplan.js` : days, holidays, spreading, capacity, publishing, moving, task rules (shared with the server)
- `electrical-app/js/lib/kpis.js` : KPI and progress numbers, CSV (shared with the server)
- Key functions:
  - `spreadSheet()` at `electrical-app/js/modules/workplan.js:280` and `spreadTask()` at `electrical-app/js/lib/workplan.js:210` : split a quantity or hours across days and workers
  - `publishSheet()` at `electrical-app/js/modules/workplan.js:402` and `publishDay()` at `electrical-app/js/lib/workplan.js:280` : publish a day's lists
  - `moveTo()` at `electrical-app/js/modules/workplan.js:96` and `moveTask()` at `electrical-app/js/lib/workplan.js:303` : move a task to another day or person
  - `capacityWarnings()` at `electrical-app/js/lib/workplan.js:245` : over-capacity days per person
  - `renderMeeting()` at `electrical-app/js/modules/workplan.js:975` : the morning meeting and its huddle record
  - `taskWriteProblem()` at `electrical-app/js/lib/workplan.js:450` and `mergeTask()` at `:426` : what a worker may change on a task (used by `server/src/auth/access.js:112,341`)
  - `crewKpis()` at `electrical-app/js/lib/kpis.js:122` and `jobProgress()` at `:150`
  - `workplanTiles()` at `electrical-app/js/modules/workplan.js:1220` : tiles for the [dashboard](dashboard.md)

## Data
- `workPlans` (jobId, name, startDate, endDate, skipWeekends, holidays, province, dayHours, crewIds, phases, published, status).
- `workTasks` (planId, jobId, phaseId, title, taskType, date, employeeId, estHours, qty, unit, requiresPhoto, minPhotos, dependsOn, status draft, todo, in-progress, blocked or done, blocks, photos, actualHours, qtyDone, seenAt, ackAt).
- `taskTemplates` (reusable tasks with rate per hour) and `huddles` (date, planIds, ledBy, attendees, notes).
- Tables `work_plans`, `work_tasks`, `task_templates`, `huddles` (`server/migrations/0100_workplan.sql`). Reads `jobs` and `employees`.
- CSV downloads of tasks and KPIs (workplan.js:841, 1112, 1116).

## Permissions
- Module `perm: 'workplan'` (owner, admin, office, foreman). KPIs need `kpis` (same roles).
- Switch `workplan` (not core) in `electrical-app/js/lib/modules.js`; it also shows [Today](today.md) and the KPI screens.
- Plan tier `workplan: 'pro'`, `kpis: 'pro'` (`electrical-app/js/plans.js:55`).
- Server: plans, templates and huddles are `managerWrite`; `workTasks` is `ownRows` with drafts hidden from workers, and a worker may only record progress on their own published tasks (`server/src/collections.js:115-124`, `server/src/auth/access.js:341-342`). `/api/v1/kpis` needs the `kpis` permission or an API key that may read `workTasks`, plus the `kpis` plan feature (kpis.js:30-41).

## Tests
- Unit: `workplan.test.mjs`, `kpis.test.mjs`
- E2E: `workplan.e2e.mjs`
- Server: `workplan.test.js` (includes `/api/v1/kpis`), `notifications.test.js`

## Related docs
- [The flow guide](../ux/flow-guide.md)
- Sibling modules: [today](today.md), [schedule](schedule.md), [jobs](jobs.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- No push notifications: published lists and blocks reach the in-app bell only; no APNs or web-push sender was found in `server/src` (docs/releases/gap-analysis-2026-10.md:209-211).
- Evidence photos are downscaled data URLs inside task records, up to 6 at about 300 KB (`server/src/collections.js:118`; object storage in docs/BACKLOG.md:125).
- Provincial holiday lists need a yearly check against employment standards and collective agreements (VERIFY at `electrical-app/js/lib/workplan.js:75`).
- A 3-week look-ahead or Gantt view is not built (docs/BACKLOG.md:65-66).
