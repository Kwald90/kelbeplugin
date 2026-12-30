# AR tape (`measure`)

Measure a real-world length or area with the camera (or type a length in), then save it with a label and an optional job.

## Purpose
A standalone AR tape measure. A length is the distance along the tapped points; an area is the closed polygon through the tapped corners, shown in both m² and ft² with its perimeter (`electrical-app/js/modules/measure.js:1-6`). It reuses the AR session from `lib/ar-measure.js`: native ARKit (LiDAR when present) in the iOS app, WebXR on ARCore Android, otherwise "not available" with a type-in fallback. Electricians use it to record distances on site and read them back later by job.

## Screens
- `#/measure` : saved measurements grouped by job, newest first, with search (shown at 6 or more) and three actions: measure a length, measure an area, type a length in
- No sub-routes. Saving, editing and deleting happen in a sheet over the list.
- When AR is not available, a dialog explains what is needed and offers "Type a length". When the iPhone's AR screen can't find a surface it offers "Type the length", which opens the same sheet (lengths only).

## Server routes/API
None of its own: records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)). Generic record routes `/api/v1/measurements` also exist (`server/src/routes/v1/records.js:35`). The AR session runs on the device; the module records no video (unlike [wireruns](wireruns.md)).

## Code
- `electrical-app/js/modules/measure.js` : the screen
- `electrical-app/js/lib/measurements.js` : record shape, sorting, titles, validation, area formatting
- `electrical-app/js/lib/ar-measure.js` : the AR session (native plugin, then WebXR), geometry helpers
- `electrical-app/css/measure.css` : styles, loaded on first render
- Key functions:
  - `startMeasure()` at `electrical-app/js/modules/measure.js:78` : runs AR, then opens the save sheet
  - `saveSheet()` at `electrical-app/js/modules/measure.js:112` : create or edit a length or area
  - `newMeasurement()` at `electrical-app/js/lib/measurements.js:12` : a new record in SI units
  - `fmtArea()` at `electrical-app/js/lib/measurements.js:37` : m² and ft² text
  - `getArSupport()` at `electrical-app/js/lib/ar-measure.js:67` : native, WebXR or none
  - `measurePath()` at `electrical-app/js/lib/ar-measure.js:95` : the AR session; returns points and total
  - `polygonArea()` at `electrical-app/js/lib/ar-measure.js:500` and `closedPerimeter()` at `:514` : area maths

## Data
- Collection `measurements`. Key fields: `jobId`, `clientId`, `label`, `kind` (`length` or `area`), `lengthM`, `areaM2`, `perimeterM`, `unit` (display units when taken), `method` (`ar` or `manual`), `note`, `takenAt`, `createdBy`. Values are stored in metres. Schema: `electrical-app/js/schema/measurements.json`.
- Reads `jobs`.
- Server table `measurements` (`server/migrations/0183_measurements.sql`); registry `server/src/collections.js:272`, 64 KB per record.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/measure.js:37`).
- Switch `measure` in group `work`, not core (`electrical-app/js/lib/modules.js:37`).
- Plan tier `starter` (`electrical-app/js/plans.js:45`); server feature map `server/src/services/entitlements.js:146`.
- Server: read/write `jobs` (`server/src/collections.js:273`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `measurements.test.mjs` (also covers `ar-measure.js` geometry); `wireruns.test.mjs` and `wirerun-video.test.mjs` also exercise `ar-measure.js`
- E2E: None found
- Server: None found

## Related docs
- [AR / LiDAR measure: how it fits together](../mobile/ar-lidar-measure.md)
- [Wire runs field guide](../field/wire-runs.md) (AR accuracy and where the AR tape works)
- [wireruns](wireruns.md), [bending](bending.md), [jobs](jobs.md)

## Known gaps / next upgrades
- The typical AR error used for the on-screen caution (2%) is unverified on the crew's phones (`electrical-app/js/lib/wireruns.js:31`, `docs/field/wire-runs.md:120`).
- The WebXR tape has not been run on a real ARCore phone; tests used a scripted fake XR session (`docs/field/wire-runs.md:193`).
- `docs/mobile/ar-lidar-measure.md:112` says the native ARKit side was written but not compiled or run on a device. The Swift plugin is now in `mobile/ios/App/App/FishtapeMeasure/`; whether that status line is still current was not checked here.
- No TODO, VERIFY or FIXME comments in the module or `lib/measurements.js`. No end-to-end or server test.
