# Wire runs (`wireruns`)

Named, saved cable or conduit runs measured with the AR tape, traced on a drawing or typed in, with allowances, totals per conductor, suggested rolls, video, a PDF report and "add to estimate".

## Purpose
A run is a list of measured segments plus drops and box allowances. The app totals each conductor, adds waste, suggests coil sizes and can push the wire (and conduit) into an estimate priced from the price book. The AR tape can record the camera while it measures; a run can hold videos to play back with a marker at each measured point (`electrical-app/js/modules/wireruns.js:1-13`). Electricians and estimators use it for takeoff from the field. How the totals and allowances work is in [the field guide](../field/wire-runs.md); this page does not repeat it.

## Screens
- `#/wireruns` : the runs, filtered to the "Working on" job when one is chosen; `?jobId=:id` for one job, `?jobId=__none` for runs not on a job; search
- `#/wireruns/new` : makes `Run N` on `?jobId=` (else the "Working on" job) and opens `#/wireruns/:id?fresh=1`
- `#/wireruns/:id` : the editor (details, segments, allowances, conductors, totals, photos, videos, exports, add to estimate)
- `#/wireruns/recordings` : videos on this device: unattached recordings and storage use
- Exports from the editor: download or share PDF, CSV, print.

## Server routes/API
Records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)); generic record routes `/api/v1/wireRuns` also exist (`server/src/routes/v1/records.js:35`). Video has its own resumable upload routes:
- `POST /api/v1/wirerun-media` : start an upload (`server/src/routes/v1/wirerun-media.js:41`)
- `PUT /api/v1/wirerun-media/:id/data` : one chunk, with `X-Upload-Offset` (`server/src/routes/v1/wirerun-media.js:90`)
- `GET /api/v1/wirerun-media/:id` : status, resume offset, signed playback URLs (`server/src/routes/v1/wirerun-media.js:178`)
- `DELETE /api/v1/wirerun-media/:id` : remove the video and its files (`server/src/routes/v1/wirerun-media.js:188`)
- Playback: `GET /api/v1/media/:id/:kind` with a signed, expiring URL (`server/src/routes/v1/media.js:18`)

## Code
- `electrical-app/js/modules/wireruns.js` : the screen
- `electrical-app/js/lib/wireruns.js` : totals, rolls, allowances, estimate lines, file names
- `electrical-app/js/lib/wirerun-video.js` (rules), `wirerun-recordings.js` (device storage), `wirerun-video-upload.js` (server upload)
- `electrical-app/js/lib/ar-measure.js` : the AR tape; `server/src/services/wirerun-media.js` : upload checks and chunk handling
- Key functions:
  - `renderList()` at `electrical-app/js/modules/wireruns.js:92` and `renderEditor()` at `:207` : list and editor
  - `addFromPlan()` at `electrical-app/js/modules/wireruns.js:403` and `traceSheet()` at `:1410` : trace a run on a drawing
  - `addToEstimate()` at `electrical-app/js/modules/wireruns.js:960` : wire and conduit lines into an estimate
  - `renderRecordings()` at `electrical-app/js/modules/wireruns.js:1159` : videos on this device
  - `runTotals()` at `electrical-app/js/lib/wireruns.js:230` and `suggestRolls()` at `:193` : the totals
  - `estimateLines()` at `electrical-app/js/lib/wireruns.js:416` : priced lines from price-book items
  - `uploadVideo()` at `electrical-app/js/lib/wirerun-video-upload.js:86` and `resumeUploads()` at `:138` : chunked upload that resumes after a dropped signal

## Data
- Collection `wireRuns`. Key fields: `name`, `jobId`, `drawingId`, `location`, `wiringMethod`, `conduit`, `segments[]`, `allowances`, `conductors[]`, `photos[]` (inline data URLs), `videos[]` (each keeps the server `mediaId`), `notes`, `totalM`. Schema: `electrical-app/js/schema/wireRuns.json`.
- Reads `jobs`, `drawings`, `items`, `estimates`, `clients`; writes `estimates` from Add to estimate.
- Unattached recordings stay on the device (`lib/local-blobs.js`).
- Server table `wire_runs` (`server/migrations/0003_collections.sql:712`); registry `server/src/collections.js:100`, 64 MB per record. Video rows live in `walkthrough_media` with `owner_kind = 'wirerun'` (`server/migrations/0184_wirerun_media.sql`). Up to 12 videos per run (`server/src/services/wirerun-media.js:26`).

## Permissions
- Module `perm: 'drawings'` (`electrical-app/js/modules/wireruns.js:43`).
- Switch `wireruns` in group `work`, not core (`electrical-app/js/lib/modules.js:33`).
- Plan tier `starter`; the feature key `wireruns.trace` (trace on a drawing) is `pro` (`electrical-app/js/plans.js:45`, `:64`). Server feature map `server/src/services/entitlements.js:103`.
- Add to estimate shows only with `auth.can('estimates')` (`electrical-app/js/modules/wireruns.js:1041`).
- Server: read `drawings`, `jobs` or `estimates`; write `drawings` (`server/src/collections.js:100`). Video upload needs the `wireruns` feature and write on `wireRuns`; reading video needs read on `wireRuns` (`server/src/routes/v1/wirerun-media.js:35`, `:44`, `:182`).

## Tests
- Unit: `wireruns.test.mjs`, `wirerun-video.test.mjs`; on the Mac `mobile/scripts/measure-aim-test.sh` (AR fallback maths)
- E2E: `wirerun-video.e2e.mjs`
- Server: `wirerun-media.test.js`, `records.test.js`, `isolation.test.js`, `unit.test.js`

## Related docs
- [Wire runs field guide](../field/wire-runs.md) (totals, allowances, exports, AR accuracy, native plugin contract)
- [AR / LiDAR measure](../mobile/ar-lidar-measure.md)
- [walkthroughs](walkthroughs.md) (shares the video store), [drawings](drawings.md), [estimates](estimates.md), [measure](measure.md)

## Known gaps / next upgrades
- The `wireruns.trace` plan key is not checked anywhere in the PWA or server; only the billing screen names it (`electrical-app/js/plans.js:64`, `electrical-app/js/modules/billing.js:18`). Observed by search.
- The plan picker still copies full drawings (`docs/BACKLOG.md:126`).
- Photos are inline data URLs; move to object storage (`docs/field/wire-runs.md:199`, `docs/BACKLOG.md:125`).
- The plan trace is a simplified view, not the full editor rendering; WebXR has not been run on a real ARCore phone (`docs/field/wire-runs.md:193`, `:201`).
- VERIFY: free-conductor rule 12-3000(6) for the 2024 edition (`electrical-app/js/lib/wireruns.js:13`), coil sizes (`:26`), conduit stick length (`:29`), typical AR error (`:31`).
