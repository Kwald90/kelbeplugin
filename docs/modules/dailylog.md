# Daily log (`dailylog`)

A site diary: one entry per job per day with weather, crew on site, visitors, deliveries, delays, notes and photos.

## Purpose
The daily log is the running record a contractor keeps for each job: what the weather was, who was on site, who visited, what was delivered and what held the work up. It is the record the office reaches for in a dispute or a delay claim. There is no scheduler; whoever opens today's entry fills it in, and the crew is pre-ticked from today's clock-ins on that job (`electrical-app/js/lib/dailylog.js:1-4`, `electrical-app/js/modules/dailylog.js:133`).

## Screens
- `#/dailylog` : the list. Job row on top (opens on the "Working on" job), a status card for today (logged or not, crew count), search over notes, weather and delays, days grouped by month. "Log today" in the action bar.
- `#/dailylog?jobId=:id` : the same list for one job
- A day opens in a sheet (`openDay()`); there is no per-entry route. The sheet keeps one entry per job per day.
- Print: a daily report from the nav bar.
- Also reachable from the "Working on" job shortcuts (`electrical-app/js/lib/job-focus-ui.js:12`).

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/dailyLogs` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/dailylog.js` : the screen
- `electrical-app/js/lib/dailylog.js` : pure logic
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `listView()` at `electrical-app/js/modules/dailylog.js:36` : list, today's status card, search
  - `openDay()` at `electrical-app/js/modules/dailylog.js:122` : the day sheet; ticks the crew from `timeEntries` (line 133)
  - `printReport()` at `electrical-app/js/modules/dailylog.js:226` : printable daily report
  - `newDailyLog()` at `electrical-app/js/lib/dailylog.js:12` : a new entry for a job and day
  - `findForDay()` at `electrical-app/js/lib/dailylog.js:31` : the one existing entry for a job and day
  - `summarize()` at `electrical-app/js/lib/dailylog.js:65` : counts for the status card

## Data
- Collection `dailyLogs`. Key fields: `jobId`, `clientId`, `date`, `weather` (suggestions in `WEATHER`, `electrical-app/js/lib/dailylog.js:9`), `temperature`, `crewIds[]`, `visitors`, `deliveries`, `delays`, `notes`, `photos[]`, `createdBy`.
- Reads `jobs`, `employees`, `clients` and `timeEntries` (to pre-fill the crew).
- Server table `daily_logs` (`server/migrations/0173_daily_logs.sql`); registry `server/src/collections.js:228`, 6 MB per record. Schema: `electrical-app/js/schema/dailyLogs.json`.
- One entry per job per day is enforced by the screen (`findForDay()`), not by the server.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/dailylog.js:25`).
- Switch `dailylog` in group `work`, not core (`electrical-app/js/lib/modules.js:44`).
- Plan tier `pro` (`electrical-app/js/plans.js:59`); server feature map `server/src/services/entitlements.js:153`.
- Server: read/write `jobs` (`server/src/collections.js:229`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/dailylog.test.mjs`; `electrical-app/tests/job-focus-usage.test.mjs` covers job-use counting from daily-log writes
- E2E: None found
- Server: None found

## Related docs
- [jobs](jobs.md), [time](time.md) (crew from clock-ins), [punchlist](punchlist.md), [tickets](tickets.md), [fielddocs](fielddocs.md)
- [prompt payment](../office/prompt-payment.md), [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- The adjudication evidence pack (Form 6) that would build on signed tickets, the daily log and change orders is not built (`docs/releases/gap-analysis-2026-10.md:231`).
- The gap analysis asks for "who is waiting on whom" for delay claims (`docs/releases/gap-analysis-2026-10.md:219`); today delays are one free-text field.
- No server rule stops two entries for the same job and day if two devices create one offline.
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
