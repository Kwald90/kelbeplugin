# Today (`today`)

The field worker's home: where you are now, the one next action (Clock in, Clock out, Arrived), your tasks for today and the jobs on your day.

## Purpose
Electricians and apprentices land here instead of the dashboard (`electrical-app/js/app.js:175`, also on compact screens). A status card on top says where you are ("Working at 1234 · Smith reno · 2 h 14 m") and the big next action sits at the bottom in thumb reach. Below: the day timeline, the job you are working on, your published tasks with Start, Done and Blocked, today's jobs and schedule, field tickets, tomorrow's list and quick actions. Managers can switch to the crew's day. Tasks are progress only: starting one never starts payroll time; the time clock does that (`electrical-app/js/modules/today.js:6-9`). Everything is a store write, so it works offline and syncs later.

**Needs you** comes before all of it (hidden when there is nothing): what to follow up on, marked red, then unread notifications. The Today tab shows the same number.

## Screens
- `#/today` : my day (`mine()`, today.js:412)
- `#/today?view=crew` : the crew's day, managers only (`crew()`, today.js:461; view chosen at today.js:50)

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)).
- The clock flows in `lib/shift-tracker.js` write `timeEntries` like the [time](time.md) module does.
- Automatic day (when the worker turned it on) loads supplier stops from `GET /api/v1/location/stops` (`server/src/routes/v1/location.js:18`), called by `refreshSupplierSites()` at `electrical-app/js/lib/auto-day-device.js:96`. It needs a session with the `time` permission.
- Task writes trigger the server's work-plan notifications (see [workplan](workplan.md)).

## Code
- `electrical-app/js/modules/today.js` : the screen
- `electrical-app/js/lib/attention.js` : what needs someone (rules, pure); `lib/needs-you-ui.js` draws it here and on the dashboard
- `electrical-app/js/lib/workplan.js` : task rules (start, block, complete, evidence)
- `electrical-app/js/lib/shift-tracker.js` : clock in, clock out, travel and arrival flows
- `electrical-app/js/lib/day-timeline.js` : "Your day" timeline, loaded on demand
- `electrical-app/js/lib/field-status.js` : sync and shift status lines
- Key functions:
  - `suggestedJob()` at `electrical-app/js/modules/today.js:67` : the job to offer at clock-in (picked, Working on, today's schedule or first task)
  - `clockInNow()` at `electrical-app/js/modules/today.js:105` and `clockOut()` at `:167` : call `clockInFlow()` and `clockOutFlow()` (`electrical-app/js/lib/shift-tracker.js:116`, `:155`)
  - `shiftParts()` at `electrical-app/js/modules/today.js:119` : the status card and its next action
  - `start()` at `:197`, `finish()` at `:203`, `blockSheet()` at `:269` : task progress
  - `quickTaskSheet()` at `electrical-app/js/modules/today.js:631` : add a task on the spot (also used by work plans)
  - `downscalePhoto()` at `electrical-app/js/modules/today.js:598` : evidence photos before they are stored
  - `mountDayTimeline()` at `electrical-app/js/modules/today.js:29` : loads the day timeline; Today still works if it fails

## Data
- Reads and updates `workTasks` (own tasks; status, startedAt, completedAt, actualHours, qtyDone, blocks, photos, seenAt). Adds tasks through `quickTaskSheet()`.
- Clock flows write `timeEntries`.
- Reads `jobs`, `schedule`, `fieldTickets`, `timeEntries`, `costCodes`, `employees`, `workPlans`, `taskTemplates`.

## Permissions
- Module `perm: 'today'` (every role). Group `home`.
- No switch of its own: it is shown by the `workplan` switch (not core) in `electrical-app/js/lib/modules.js`, so turning Work plans off hides Today too.
- Plan tier `today: 'starter'` (`electrical-app/js/plans.js:48`).
- Sections depend on other permissions: the clock needs `time`, job sections need `jobs` (today.js:55-56).
- Server: `workTasks` is `ownRows`; a worker may only record progress on their own published tasks (`server/src/collections.js:119-122`, `server/src/auth/access.js:341-342`).

## Tests
- Unit: `attention.test.mjs`, `workplan.test.mjs`, `shift-tracker.test.mjs`, `field-status.test.mjs`, `auto-day-tracker.test.mjs`
- E2E: `workplan.e2e.mjs`, `ux-navigation.e2e.mjs`, `location.e2e.mjs`
- Server: `workplan.test.js`, `location.test.js`

## Related docs
- [Timesheets](../field/timesheets.md), [field tickets](../field/tickets.md), [privacy (location)](../compliance/privacy.md), [the flow guide](../ux/flow-guide.md)
- Sibling modules: [workplan](workplan.md), [time](time.md), [dashboard](dashboard.md), [jobs](jobs.md), [materials](materials.md)

## Known gaps / next upgrades
- No push notifications to the phone when a list is published (docs/releases/gap-analysis-2026-10.md:209-211).
- Job-assigned and other reminders are worked out on each device (docs/BACKLOG.md:136).
- The geofence plugin for Automatic day still needs a test on an iPhone: prompts, background relaunch, battery (docs/BACKLOG.md:158).
- A shift past midnight counts on the day it started (docs/BACKLOG.md:162).
- The header of `mountDayTimeline()` still calls the day timeline "another workstream", although `lib/day-timeline.js` now exists (today.js:28).
