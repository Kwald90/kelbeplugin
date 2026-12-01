# Test & commissioning (`testing`)

Record megger, bonding, GFCI trip, torque and other readings on a job, with pass/fail against a limit and the instrument used.

## Purpose
A test report holds the readings that prove an install: insulation resistance, continuity and bonding, ground bond, GFCI/RCD trip time, loop impedance, torque, polarity, phase rotation and functional checks. Each reading is judged against a limit where the test type has a direction, and the report suggests an overall result. The report records the test instrument and its calibration date and warns when the calibration looks more than a year old. Electricians use it on site; it can be tied to a job and optionally to a site asset from the Service module.

## Screens
- `#/testing` : list of reports grouped by month, with the job row (opens on the "Working on" job) and search
- `#/testing/new?jobId=` : creates a report on that job (or the "Working on" job), copies the instrument from your last report, then opens it
- `#/testing/:id` : one report. Result as a status card, test type and date, instrument behind a disclosure, readings as rows; each reading opens in a sheet that shows pass/fail live and can save and start the next one

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). The generic record routes `/api/v1/commissioningTests` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/testing.js` : the screen
- `electrical-app/js/lib/testing.js` : pure logic (test types, readings, pass/fail, calibration)
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `listView()` at `electrical-app/js/modules/testing.js:51` : list, job scope and search
  - `detail()` at `electrical-app/js/modules/testing.js:98` : the report screen
  - `editReading()` at `electrical-app/js/modules/testing.js:167` : the reading sheet
  - `TEST_TYPES` at `electrical-app/js/lib/testing.js:14` : types with unit, limit direction and default limit
  - `newTestReport()` at `electrical-app/js/lib/testing.js:32` : a new report for a job
  - `readingPasses()` at `electrical-app/js/lib/testing.js:63` : judge one reading against its limit
  - `resultFrom()` at `electrical-app/js/lib/testing.js:73` : the suggested overall result
  - `calibrationStale()` at `electrical-app/js/lib/testing.js:85` : annual calibration check

## Data
- Collection `commissioningTests`. Key fields: `jobId`, `clientId`, `assetId`, `title`, `type`, `date`, `technician`, `instrument`, `instrumentCalDate`, `result` (`pass`, `fail`, `conditional`), `readings[] { value, unit, limit, direction }`, `notes`. Up to 100 readings per report (`MAX_READINGS`, `electrical-app/js/lib/testing.js:29`).
- Reads `jobs` and `assets` (the asset picker lists the client's assets).
- Server table `commissioning_tests` (`server/migrations/0167_commissioning.sql`); registry entry at `server/src/collections.js:210`, 256 KB per record. Schema: `electrical-app/js/schema/commissioningTests.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/testing.js:26`).
- Switch `testing` in group `work`, `core: true` (`electrical-app/js/lib/modules.js:42`).
- Plan tier `pro` (`electrical-app/js/plans.js:57`); server feature map `server/src/services/entitlements.js:148`.
- Server: read/write `jobs` (`server/src/collections.js:211`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/testing.test.mjs`
- E2E: None found
- Server: `server/test/unit.test.js` (collection registry checks)

## Related docs
- [service](service.md) (site assets), [jobs](jobs.md), [faverification](faverification.md), [irinspection](irinspection.md), [fielddocs](fielddocs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- No printable report or certificate. The screen has no print path, unlike the fire-alarm and IR modules (checked `electrical-app/js/modules/testing.js`).
- No TODO, VERIFY or FIXME comments in the module or its lib, and no entry in `docs/BACKLOG.md` or `docs/releases/gap-analysis-2026-10.md`.
- No end-to-end test.
