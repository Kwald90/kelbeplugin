# Thermal / IR inspection (`irinspection`)

Infrared surveys of panels and gear: each hot spot with its temperatures, ΔT, severity band, recommended action, thermal and visible photos, and a printable report.

## Purpose
A thermographic survey of electrical gear such as panels, switchgear, connections and motors, mostly for service-agreement preventive maintenance. The header records the target, job or site asset, date, camera, emissivity and ambient temperature. Each finding records where the hot spot is, the measured and reference temperatures, the resulting ΔT, a severity band suggested from that ΔT (the tech can override it), a recommended action and photos. The office prints the report for the client and the service file (`electrical-app/js/modules/irinspection.js:1-10`).

## Screens
- `#/irinspection` : list with the job row (opens on the "Working on" job) and search, grouped by month; each row shows the worst severity
- `#/irinspection/new?jobId=` : creates a survey on that job (or the "Working on" job) with you as inspector, then opens it
- `#/irinspection/:id` : one survey. The worst finding as a status card, the target first, camera details behind a disclosure, findings as rows (each opens in a sheet where ΔT and the suggested severity update as you type), "Add finding" in the action bar, and the printable report.

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)). Generic record routes `/api/v1/irInspections` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/irinspection.js` : the screen
- `electrical-app/js/lib/irinspection.js` : pure logic (severity bands, ΔT, summaries)
- `electrical-app/js/modules/fielddocs/kit.js` : shared field-doc building blocks (see [fielddocs](fielddocs.md))
- `electrical-app/js/lib/safety-capture.js` : the photo strip
- Key functions:
  - `listView()` at `electrical-app/js/modules/irinspection.js:52` : list and job scope
  - `detail()` at `electrical-app/js/modules/irinspection.js:98` : the survey screen
  - `editFinding()` at `electrical-app/js/modules/irinspection.js:168` : the finding sheet with live ΔT
  - `printReport()` at `electrical-app/js/modules/irinspection.js:253` : the printable report
  - `SEVERITY_BANDS` at `electrical-app/js/lib/irinspection.js:20` : Normal (up to 1 °C), Investigate (up to 3), Repair scheduled (up to 15), Repair immediately (above 15)
  - `severityForDelta()` at `electrical-app/js/lib/irinspection.js:37` : band for a ΔT
  - `computeDelta()` at `electrical-app/js/lib/irinspection.js:48` : measured minus reference
  - `findingSeverity()` at `electrical-app/js/lib/irinspection.js:59` : manual override, else the band from ΔT

## Data
- Collection `irInspections`. Key fields: `jobId`, `clientId`, `assetId`, `target`, `date`, `inspector`, `instrument`, `emissivity`, `ambientC`, `findings[] { location, component, loadAmps, measuredC, referenceC, deltaC, severity, action, notes, thermalPhotos[], visiblePhotos[] }`, `summary`, `notes`, `signatureId`.
- Up to 50 findings per survey (`MAX_FINDINGS`, `electrical-app/js/lib/irinspection.js:31`).
- Reads `jobs`, `clients` and `assets` (the Service module's site assets).
- Server table `ir_inspections` (`server/migrations/0175_irinspection.sql`); registry `server/src/collections.js:238`, 64 MB per record; photos are stored in the record as JPEG data URLs. Schema: `electrical-app/js/schema/irInspections.json`.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/irinspection.js:31`).
- Switch `irinspection` in group `work`, not core (`electrical-app/js/lib/modules.js:46`).
- Plan tier `pro` (`electrical-app/js/plans.js:60`); server feature map `server/src/services/entitlements.js:155`.
- Server: read/write `jobs` (`server/src/collections.js:239`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `electrical-app/tests/irinspection.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [service](service.md) (site assets and agreements), [faverification](faverification.md), [testing](testing.md), [fielddocs](fielddocs.md)
- [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- VERIFY: the ΔT severity bands are the commonly cited NETA ATS Table 100.18 bands and must be confirmed against the current standard (`electrical-app/js/lib/irinspection.js:7-11`, `:18`, `:35`). Pending Kelvin in `docs/BACKLOG.md:60-62`.
- The record has a `signatureId` field, but the screen does not capture a signature (no signature code in `electrical-app/js/modules/irinspection.js`).
- Thermal and visible photos live inside the synced record rather than in file storage.
- Listed as a resi/service extra in `docs/BACKLOG.md:69`; shipped in v0.16.0 (`docs/BACKLOG.md:35`).
- No end-to-end or server test.
