# Schedule (`schedule`)

Who is on which job and when, as a Day timeline, a Week board of crew by days, or a Month calendar.

## Purpose
Managers assign crew to jobs with a start and end time, move shifts by dragging (long-press then drag on touch), and filter by person or job. Phones get a week strip and the selected day as an agenda; iPad and desktop keep the board and timeline. The numeric `hours` is still written on each assignment because the job, employee, dashboard and safety screens read it. Assigning a job whose client is on a past-due hold asks for "Dispatch anyway".

## Screens
- `#/schedule` : opens on the saved view (Day, Week or Month, default Week) at today
- `#/schedule?view=day|week|month` : a given view
- `#/schedule?day=YYYY-MM-DD` : Day view on that date
- `#/schedule?week=YYYY-MM-DD` : Week view on the week holding that date
- `#/schedule?month=YYYY-MM` or `?month=YYYY-MM-DD` : Month view
(Parsed by `initialState()` at `electrical-app/js/lib/schedule.js:184`; the last view is kept in localStorage key `kc.schedule.view`.)

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic `/api/v1/schedule` record routes (`server/src/routes/v1/records.js:35-99`).

## Code
- `electrical-app/js/modules/schedule.js` : the screen (all views live inside `render()`)
- `electrical-app/js/lib/schedule.js` : times, ranges, lanes, moves (pure)
- `electrical-app/js/lib/planning-ui.js` : picker sheets and filter pills shared with work plans
- Key functions:
  - `assign()` at `electrical-app/js/modules/schedule.js:65` : the assign or edit sheet, with live hours, next-day note and overlap warning
  - `overlaps()` at `electrical-app/js/modules/schedule.js:141` : another shift of the same person that overlaps, including overnight
  - `heldClient()` at `electrical-app/js/modules/schedule.js:159` : the job's client when it is on a credit hold
  - `moveEntry()` at `electrical-app/js/modules/schedule.js:165` : drag to another day, person or time
  - `weekView()` at `electrical-app/js/modules/schedule.js:344`, `dayView()` at `:468`, `monthView()` at `:536`, `agenda()` at `:410` : the views
  - `assignLanes()` at `electrical-app/js/lib/schedule.js:221` : side-by-side lanes for overlapping shifts
  - `movePatch()` at `electrical-app/js/lib/schedule.js:262` : the record change for a move

## Data
- Writes `schedule` (jobId, employeeId, date, startTime, endTime, hours, note, holdAck; schema `electrical-app/js/schema/schedule.json`). Table `schedule` from `server/migrations/0003_collections.sql`.
- Adding a person to a shift also adds them to the job's `crewIds` (`addToCrew()`, schedule.js:153).
- `holdAck` records who chose "Dispatch anyway" for a held client and when (schedule.js:107-111).
- Reads `jobs` (active ones), `employees` (active ones) and `clients` (credit hold flag only).

## Permissions
- Module `perm: 'schedule'` (owner, admin, office, foreman). Only managers edit (`canEdit = auth.isManager()`, schedule.js:47).
- Switch `schedule` (core) in `electrical-app/js/lib/modules.js`; collection `schedule` is owned by that switch, so writes are refused when it is off.
- Plan tier `schedule: 'pro'` (`electrical-app/js/plans.js:51`).
- Server: collection `schedule` writes by `schedule` or `jobs` with `managerWrite: true` (`server/src/collections.js:81`).

## Tests
- Unit: `schedule.test.mjs`
- E2E: `accounts.e2e.mjs` (opens `#/schedule`)
- Server: None found

## Related docs
- [Getting paid](../office/getting-paid.md) (past-due hold at dispatch), [the flow guide](../ux/flow-guide.md)
- Sibling modules: [jobs](jobs.md), [workplan](workplan.md), [today](today.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- Service dispatch is partial: no map board and no two-way SMS inbox per client in this screen (docs/releases/gap-analysis-2026-10.md:178-180; "deeper dispatch/booking polish remains", docs/BACKLOG.md:53).
- "Jobs assigned" notifications are worked out on each device, not server-side (docs/BACKLOG.md:136).
- A 3-week look-ahead or Gantt view is not built (docs/BACKLOG.md:65-66).
