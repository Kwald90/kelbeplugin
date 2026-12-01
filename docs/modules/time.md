# Time clock (`time`)

Clock in and out against jobs, travel between jobs, breaks, weekly timesheets with provincial overtime, approval, payroll export and the payroll lock.

## Purpose
Crews clock in to a job, start travel to the next job, mark arrival, take breaks and clock out. With the worker's consent, one location fix is taken at each clock change (only while clocked in) to suggest the job, flag off-site clock-ins and notice travel; "Automatic day" can do it with no taps (lib/auto-day.js). Managers see who is on the clock, review flags, recode cost codes, approve weeks and export payroll (Wagepoint, QuickBooks or generic CSV). Release 1 added cost code and truck on each shift, read-only entries once exported or in a closed period (changed only by a correction entry), and "Lock these timesheets" on export ([r1-get-paid](../releases/r1-get-paid.md) 2.6, 2.8, 8.2). The full field behaviour is in [timesheets](../field/timesheets.md).

## Screens
- `#/time` : one live status card (off the clock, on the clock, travelling with km, on break), the shift's rows (job, cost code and truck, note), "Your day" timeline, who is on the clock and flags to review (managers), and one big action (Clock in, Clock out, Arrived, End break).
- `#/time/week` : timesheets. Week segments (last week, this week, arrows). Managers see the crew with totals, approve per person or everyone, recode, add corrections and export payroll; `?week=YYYY-MM-DD&who=<employee id>` opens one person's week. Others see their own week.
- `#/time/location` : My location: the Automatic day opt-in and the worker's own location records.
- `#/time/settings` : people with `settings`: location policy, payroll rules and supplier stops.
- `#/time/map` : the opt-in live crew map (managers, only when the company turned it on).
- The dashboard tile "Hours this week by person" (`weekHoursTile()`) links to `#/time/week`.

## Server routes/API
- Time entries, location points and consents sync through `/v1/sync` (see [sync](sync.md)).
- `POST /api/v1/closing/payroll-runs` (server/src/routes/v1/closing.js:150) : record a payroll export and lock its entries; 409 `unexported_entries` lists entries left out unless `leftOutAck`. Called by `lockRun()`; offline, the run waits under Books, Payroll.
- `POST /api/v1/closing/payroll-runs/:id/reopen` (closing.js:238) : owner or admin with two-step sign-in; used from Books, not this screen.
- `GET /api/v1/location/live` (server/src/routes/v1/location.js:44) : the crew map. Managers in a signed-in session only, off unless `settings.location.liveCrewMap`, last point within 12 hours of people clocked in now who agreed to the current notice; every view is audited as `location.live.view`.
- `GET /api/v1/location/stops` (location.js:18) : supplier names and circles for Automatic day; signed-in session with `time`.
- `PATCH /api/v1/members/:id` and `GET /api/v1/me` (server/src/routes/v1/admin.js:104, server/src/routes/v1/me.js:77) : "Set up my timecard" links a manager's login to a new employee record.
- Server side effect: entering travel for a job with a customer can queue an "on the way" email (`afterTimeEntryWrite()`, server/src/services/customer-comms.js:74), off by default.

## Code
- `electrical-app/js/modules/time.js` : the screen
- `electrical-app/js/lib/timesheet.js` : overtime rules, week sheets, payroll CSV; `electrical-app/js/lib/clock.js` : store writes; `electrical-app/js/lib/shift-tracker.js` : clock flows and location checks; `electrical-app/js/lib/location-policy.js`, `location-ui.js` : consent and location screens; `electrical-app/js/lib/closing.js` : locks
- `server/src/services/location.js` : retention purge and `liveCrew()` (line 100)
- Key functions:
  - `clockInWith()` at `electrical-app/js/modules/time.js:139` : clock in, asking for a cost code only when required and the job has none
  - `correctionSheet()` at `electrical-app/js/modules/time.js:165` : a `kind: 'correction'` entry for a locked entry
  - `exportPayroll()` at `electrical-app/js/modules/time.js:620` and `lockRun()` at `:673` : the CSV, then the lock
  - `crewSheet()` at `electrical-app/js/modules/time.js:712` : crew totals, approval, export
  - `weekSheet()` at `electrical-app/js/lib/timesheet.js:217` and `allocateOvertime()` at `:154` : weekly totals and overtime by province
  - `payrollCsv()` at `electrical-app/js/lib/timesheet.js:431` and `fillWagepointTemplate()` at `:443`
  - `clockInFlow()` at `electrical-app/js/lib/shift-tracker.js:116`, `startTravelFlow()` at `:177`, `arriveFlow()` at `:193`

## Data
- Writes `timeEntries`: `employeeId`, `jobId`, `clockIn`, `clockOut`, `breakMins`, `breakStart`, `note`, `kind` (travel or correction), `costCodeId`, `equipmentId`, `approved`, `approvedAt`, `approvedBy`, `flag`, `siteCheck`, `locStatus`, `source`; corrections carry `correctsId`, `workDay`, `adjustMinutes`.
- Writes `locationPoints` and `locationConsents` (the worker's own only); reads `payrollRuns`, `costCodes`, `equipment`, `jobs`, `employees`, `vendors`.
- Tables: `time_entries` (server/migrations/0003_collections.sql), `location_points` and `location_consents` (0140_location_access.sql, 0141_location.sql), `payroll_runs` (0161_r1_collections.sql). Registry server/src/collections.js:89, :136-141, :163.

## Permissions
- Module `perm`: `time`; approval uses `time-approve` (owner, admin, office, foreman). Switch `time` in electrical-app/js/lib/modules.js, `core: true`. Plan tier `pro` (electrical-app/js/plans.js:53).
- Server rules in server/src/auth/access.js: non-managers write only their own entries (:373); approving needs `time-approve` (:378); approved entries are locked for others (:382); corrections need `time-approve` (:366); only managers review off-site flags.
- `locationPoints` are readable only by their owner, managers included (`ownRowsAlways`, RLS on the employee id, no API keys; collections.js:136).

## Tests
- Unit: electrical-app/tests/timesheet.test.mjs, shift-tracker.test.mjs, location.test.mjs, auto-day.test.mjs, auto-day-tracker.test.mjs, closing.test.mjs, cost-codes.test.mjs, customer-comms.test.mjs, navigation.test.mjs, dashboard-actions.test.mjs.
- E2E: electrical-app/tests/e2e/location.e2e.mjs, period-lock.e2e.mjs, quickbooks.e2e.mjs, ux-navigation.e2e.mjs.
- Server: server/test/location.test.js, payroll-runs.test.js, period-lock.test.js, customer-comms.test.js, records.test.js, unit.test.js.

## Related docs
- [timesheets](../field/timesheets.md), [period lock](../office/period-lock.md), [cost codes](../office/cost-codes.md), [privacy](../compliance/privacy.md), [r1-get-paid](../releases/r1-get-paid.md), [flow guide](../ux/flow-guide.md)
- Sibling modules: [employees](employees.md), [books](books.md), [schedule](schedule.md), [jobs](jobs.md), [settings](settings.md)

## Known gaps / next upgrades
- Overtime not automated: SK holiday weeks (32 h) and 10-hour-day schedules, NS construction (110 h per 2 weeks) and apprentices, Ontario averaging (docs/BACKLOG.md:161; VERIFY notes at electrical-app/js/lib/timesheet.js:46, :69, :75, :81).
- A shift past midnight counts on the day it started (docs/BACKLOG.md:162, docs/field/timesheets.md:132).
- Check "Fill my Wagepoint template" against a real template (docs/BACKLOG.md:159; electrical-app/js/lib/timesheet.js:277).
- VERIFY that Canadian QuickBooks payroll reads approved time sent as TimeActivity (docs/BACKLOG.md:160).
- Flag implausible fixes (0 m accuracy, impossible speed) as possible spoofing (docs/BACKLOG.md:163).
- Geofence plugin on an iPhone, and legal review of the consent model and notice by province (docs/BACKLOG.md:157-158).
- Payroll handoff with Manitoba construction rules (docs/releases/gap-analysis-2026-10.md:131-142).
