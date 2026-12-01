# Fire-alarm verification (`faverification`)

CAN/ULC S537 fire-alarm verifications: a device-by-device checklist, the standby-battery check, an overall result and a printable certificate.

## Purpose
A tech uses this to record the verification of a building's fire-alarm system: the building and panel, every device with what was checked and observed, the standby-battery readings and an overall result. It is a documentation and checklist tool. It records what the tech observed and does not compute S537 pass/fail thresholds (`electrical-app/js/modules/faverification.js:1-4`, `electrical-app/js/lib/faverification.js:1-7`). The office prints the certificate for the client or the AHJ.

## Screens
- `#/faverification` : list with the job row (opens on the "Working on" job) and search, grouped by month
- `#/faverification/new?jobId=` : creates a verification on that job (or the "Working on" job), fills building, address and verifier name, then opens it
- `#/faverification/:id` : one verification. Result as a status card, the building first, panel and verifier behind a disclosure, battery checks as big Pass / Fail / N/A buttons, devices as rows (each opens in a sheet), "Add device" in the action bar, and the certificate print.

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/faVerifications` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/faverification.js` : the screen
- `electrical-app/js/lib/faverification.js` : pure logic (device types, checks, results)
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- Key functions:
  - `listView()` at `electrical-app/js/modules/faverification.js:53` : list and job scope
  - `detail()` at `electrical-app/js/modules/faverification.js:100` : the verification screen
  - `editDevice()` at `electrical-app/js/modules/faverification.js:194` : the device sheet
  - `printCertificate()` at `electrical-app/js/modules/faverification.js:261` : the printable certificate
  - `DEVICE_TYPES` / `DEVICE_CHECKS` at `electrical-app/js/lib/faverification.js:16` / `:36` : device categories and per-device checks
  - `newVerification()` at `electrical-app/js/lib/faverification.js:59` : a new record on a job
  - `deviceResult()` at `electrical-app/js/lib/faverification.js:90` : fail if any check fails, pass if one passes, else pending
  - `resultFrom()` at `electrical-app/js/lib/faverification.js:116` : the suggested overall result (`pass`, `fail`, `incomplete`)

## Data
- Collection `faVerifications`. Key fields: `jobId`, `clientId`, `building`, `address`, `stage` (`initial`, `reverification`, `annual`), `panelMake`, `panelModel`, `panelType`, `zones`, `date`, `verifierName`, `verifierCert`, `devices[]` (type, location, checks), `battery { voltageV, alarmVoltageV, batteryAh, standbyOk, alarmOk, notes }`, `overallResult`, `notes`, `signatureId`.
- Up to 400 devices per verification (`MAX_DEVICES`, `electrical-app/js/lib/faverification.js:48`).
- Reads `jobs` and `clients`.
- Server table `fa_verifications` (`server/migrations/0174_faverification.sql`); registry `server/src/collections.js:233`, 512 KB per record. Schema: `electrical-app/js/schema/faVerifications.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/faverification.js:30`).
- Switch `faverification` in group `work`, not core (`electrical-app/js/lib/modules.js:45`).
- Plan tier `pro` (`electrical-app/js/plans.js:60`); server feature map `server/src/services/entitlements.js:154`.
- Server: read/write `jobs` (`server/src/collections.js:234`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/faverification.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [irinspection](irinspection.md), [testing](testing.md), [jobs](jobs.md), [fielddocs](fielddocs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- VERIFY: the device list, the check list and the battery fields are a working set; confirm them against the current CAN/ULC S537 edition and the local AHJ (`electrical-app/js/lib/faverification.js:9-11`, `:15`, `:34`). Listed as pending Kelvin in `docs/BACKLOG.md:60-62`.
- VERIFY: the stage wording (`electrical-app/js/lib/faverification.js:66`) and panel type values (`:69`).
- The record has a `signatureId` field, but the screen does not capture a signature (no signature code in `electrical-app/js/modules/faverification.js`).
- No end-to-end or server test.
