# Pipe bending (`bending`)

Conduit bend calculator: where to mark the pipe for offsets, kicks, saddles, 90s and more, a diagram drawn to scale, saved bends and the crew's own bender numbers.

## Purpose
Covers offsets, kicks, 3- and 4-point saddles, 90° stubs, back-to-backs, box/bracket offsets, rolling and parallel offsets, segment and concentric bends, plus a 360° check between pull points (`electrical-app/js/modules/bending.js:1-3`, `:152-226`). It shows the marks to put on the pipe and draws the bent pipe. Bends can be saved against a job with up to 4 photos. Crews can save bender profiles (take-up, gain, marks) and calibrate a bender from a test bend. A phone bubble level and an AR distance tape are in the tools sheet. The formulas, sources and VERIFY list are in [the field guide](../field/bending.md); this page does not repeat them.

## Screens
- `#/bending` : the calculator on the last-used bend kind (default `offset`)
- `#/bending/:kind` : the calculator on one kind: `offset`, `kick`, `saddle3`, `saddle4`, `stub90`, `backToBack`, `boxOffset`, `rolling`, `parallel`, `segment`, `concentric`, or `pull` (360° check)
- `#/bending/saved` : saved bends, optional `?jobId=` filter
- `#/bending/open/:id` : load a saved bend into the calculator (the hash is then replaced with `#/bending/:kind`)
- `#/bending/profiles` : the crew's bender profiles
- Sheets: save bend, bend details and print, bender profile, calibrate a bender, level, AR measure.

## Server routes/API
None of its own: records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)). Generic record routes `/api/v1/bends` and `/api/v1/benderProfiles` also exist (`server/src/routes/v1/records.js:35`). AR measuring runs on the device (`electrical-app/js/lib/ar-measure.js`).

## Code
- `electrical-app/js/modules/bending.js` : the screen
- `electrical-app/js/lib/bending.js` : bend maths, conduit sizes and ODs, path tracing, clearance
- `electrical-app/js/lib/bending-profiles.js` : minimum radii, default profiles, calibration
- `electrical-app/js/lib/bending-svg.js` : the bent-pipe, marks and roll diagrams
- `electrical-app/js/lib/level.js` : the bubble level; `electrical-app/js/lib/ar-measure.js` : the AR tape
- Key functions:
  - `renderView()` at `electrical-app/js/modules/bending.js:1210` : picks calculator, saved list or profiles from the route
  - `calculatorView()` at `electrical-app/js/modules/bending.js:640` : form, results, marks and diagram
  - `saveSheet()` at `electrical-app/js/modules/bending.js:799` : save a bend (job, name, photos)
  - `profilesView()` at `electrical-app/js/modules/bending.js:1052` and `calibrateSheet()` at `:1147` : bender numbers
  - `offset()` at `electrical-app/js/lib/bending.js:379`, `saddle3()` at `:480`, `stub90()` at `:621` : the main bend maths
  - `pullCheck()` at `electrical-app/js/lib/bending.js:1033` : 360° between pull points
  - `calibrate()` at `electrical-app/js/lib/bending-profiles.js:139` : take-up and gain from a test bend

## Data
- Collection `bends`: `name`, `jobId`, `kind`, `conduit` (type, tradeSize), `benderProfileId`, `inputs`, `result` (marks, shrink, developed length, warnings), `notes`, plus `photos[]` (written by `saveSheet()`, not listed in `electrical-app/js/schema/bends.json`, which allows extra properties).
- Collection `benderProfiles`: `name`, `brand`, `model`, `conduitType`, `tradeSize`, `takeUpM`, `gainM`, `backToBackMark`, `centreMark`, `minRadiusM`, `isDefault`, `notes`.
- Reads `jobs`. The last kind, conduit type and size are kept in browser storage under `ft.bend.*` (`electrical-app/js/modules/bending.js:126`).
- Server tables `bends` and `bender_profiles` (`server/migrations/0003_collections.sql:742`, `:770`); registry `server/src/collections.js:101-102`.

## Permissions
- Module `perm: 'calcs'` (`electrical-app/js/modules/bending.js:1233`). Every built-in role has it (`server/src/auth/permissions.js:14-20`).
- Switch `bending` in group `work`, not core (`electrical-app/js/lib/modules.js:36`).
- Plan tier `starter` (`electrical-app/js/plans.js:45`); server feature map `server/src/services/entitlements.js:104-105` (`bending` or `calcs`).
- Server: `bends` read `calcs` or `jobs`, write `calcs`; `benderProfiles` read/write `calcs` (`server/src/collections.js:101-102`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `bending.test.mjs`, `level.test.mjs`
- E2E: `ux-navigation.e2e.mjs` (finds `#/bending`)
- Server: `unit.test.js` (schema validation of `bends` and `benderProfiles`)

## Related docs
- [Pipe bending field guide](../field/bending.md) (formulas, sources, VERIFY list)
- [AR / LiDAR measure](../mobile/ar-lidar-measure.md)
- [calcs](calcs.md), [measure](measure.md), [wireruns](wireruns.md), [jobs](jobs.md)

## Known gaps / next upgrades
- Which benders the crew uses and the field box-offset rule are open questions for Kelvin (`docs/BACKLOG.md:89`).
- Saddle multiplier and shrink conflict between sources (`electrical-app/js/lib/bending.js:54`); PVC and conduit OD sources VERIFY (`electrical-app/js/lib/bending.js:111`).
- Minimum radii: CEC Table 7 and PVC field-bend radius VERIFY (`electrical-app/js/lib/bending-profiles.js:18`, `:23`); default bender radius borrowed from Greenlee (`:39`); rigid aluminum taken as RMC (`:46`).
- The full VERIFY list is in `docs/field/bending.md:296`. Buy CSA C22.1:24 to clear them (`docs/BACKLOG.md:90`).
- `photos` on a bend is not declared in the `bends` schema (observed in `electrical-app/js/schema/bends.json`).
