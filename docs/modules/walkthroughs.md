# Site walkthroughs (`walkthroughs`)

Record a video walk of a job site, grab photos as you go, add a transcript, group the photos and print a report.

## Purpose
A walkthrough is a free-form video and photo record of a job site. The electrician walks the site talking while the phone records video and audio, takes stills along the way, and sorts the stills into named groups afterwards. There is no fixed room list. A walkthrough is internal by default; the office can mark it visible to the client (it then shows in the client portal) and anyone can print a report (`electrical-app/js/modules/walkthroughs.js:1-9`).

## Screens
- `#/walkthroughs` : the list, grouped and searchable by title, job, client and transcript text; optional `?jobId=` filter
- `#/walkthroughs/new?jobId=` : a sheet to pick a job and title, then opens the new record (`startNew()`)
- `#/walkthroughs/:id` : status card, record button, video player, transcript, photos by group, client share switch, Mark complete / Reopen, Report, Delete (office or manager)

## Server routes/API
The record itself syncs through `/api/v1/sync` like other collections (see [sync](sync.md)). The video is too large to sync, so it has its own routes:
- `POST /api/v1/walkthrough-media` : upload one recording as a raw body with `X-Walkthrough-Id` and `X-Duration-Ms` headers, queues a `walkthrough_transcode` job (`server/src/routes/v1/walkthrough-media.js:45`)
- `GET /api/v1/walkthrough-media/:id` : poll status and get signed playback URLs; also reports whether AI transcription is set up (`walkthrough-media.js:96`)
- `POST /api/v1/walkthrough-media/:id/transcribe` : queue a `walkthrough_transcribe` job that sends the audio to Gemini with the HQ platform key (`walkthrough-media.js:107`)
- `DELETE /api/v1/walkthrough-media/:id` : remove the video and its files (`walkthrough-media.js:135`)
- `GET /api/v1/media/:id/:kind` : serves the video or poster from a short-lived signed link (`server/src/routes/v1/media.js:18`)
- Worker handlers for transcode and transcribe: `server/src/services/walkthrough-media.js:215-296`

## Code
- `electrical-app/js/modules/walkthroughs.js` : the screen
- `electrical-app/js/lib/walkthroughs.js` : pure logic (record shape, captures, groups, recording and transcript state)
- `electrical-app/js/lib/walkthrough-recorder.js` : in-browser recording (`MAX_UPLOAD_BYTES` 70 MB at line 13)
- `electrical-app/js/lib/walkthrough-upload.js` : the media API client
- `electrical-app/js/lib/local-blobs.js` : keeps the video on the device until it uploads
- `electrical-app/js/lib/transcribe.js` : live dictation and the AI-transcription flag
- `electrical-app/js/lib/safety-capture.js` : photo picking and downscaling (shared with Safety)
- Key functions:
  - `listView()` at `electrical-app/js/modules/walkthroughs.js:52` : list, search and job filter
  - `detailView()` at `electrical-app/js/modules/walkthroughs.js:153` : the record screen
  - `uploadVideo()` at `electrical-app/js/modules/walkthroughs.js:211` : sends the local video to the server
  - `runAiTranscribe()` at `electrical-app/js/modules/walkthroughs.js:405` : starts AI transcription and polls for it
  - `shareGroup()` at `electrical-app/js/modules/walkthroughs.js:542` : the "Visible to client" switch (office or manager, needs a client)
  - `printReport()` at `electrical-app/js/modules/walkthroughs.js:595` : print or save a PDF
  - `newWalkthrough()` at `electrical-app/js/lib/walkthroughs.js:40` : a new record for a job
  - `groupsWithCaptures()` at `electrical-app/js/lib/walkthroughs.js:139` : photos sorted into their groups

## Data
- Collection `walkthroughs` (`store.list/get/add/update/remove('walkthroughs')`). Key fields: `jobId`, `clientId`, `title`, `date`, `status` (`active` or `complete`), `captures[]` (downscaled JPEG data URLs with label and group), `groups[]`, `recording { localId, mediaId, status, durationMs }`, `transcript`, `transcriptSource`, `sharedWithClient`, `sharedAt`, `sharedBy`. Schema: `electrical-app/js/schema/walkthroughs.json`.
- Limits: 240 stills and 40 groups per walkthrough (`electrical-app/js/lib/walkthroughs.js:18-19`); 64 MB per record (`server/src/collections.js:185-188`); 5000 videos per company (`server/src/services/walkthrough-media.js:19`).
- Server tables: `walkthroughs` (`server/migrations/0164_walkthroughs.sql`), `walkthrough_media` (`0168_walkthrough_media.sql`), transcript columns (`0170_walkthrough_transcript.sql`).
- Portal: `portal: 'clientShared'` (`server/src/collections.js:180-188`). The RLS policy lets a portal session read a walkthrough only when its `client_id` matches and `sharedWithClient` is true, and never write (`server/migrations/0164_walkthroughs.sql:32-33`).

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/walkthroughs.js:37`), so every role can use it.
- Switch `walkthroughs` in group `work`, `core: true` (`electrical-app/js/lib/modules.js:39`).
- Plan tier `pro` (`electrical-app/js/plans.js:57`); server feature `walkthroughs` (`server/src/services/entitlements.js:138`).
- Server: collection read/write `jobs` (`server/src/collections.js:186`). The media routes use `requireFeature(db, 'walkthroughs')` plus `canWrite`/`canRead(p, 'walkthroughs')` (`walkthrough-media.js:49,57,101,117,140`). The share switch and Delete show only to users with `invoices` or a manager role (`electrical-app/js/modules/walkthroughs.js:158`); the server does not add a separate check for sharing.

## Tests
- Unit: `electrical-app/tests/walkthroughs.test.mjs`
- E2E: None found
- Server: `server/test/walkthrough-media.test.js`, `server/test/media-url.test.js`, `server/test/unit.test.js`

## Related docs
- [jobs](jobs.md), [files](files.md), [safety](safety.md) (shares `lib/safety-capture.js`), [wireruns](wireruns.md) (shares the media pipeline)
- [AI](../ai/README.md), [data model](../architecture/data-model.md), [flow guide](../ux/flow-guide.md)

## Known gaps / next upgrades
- Photos are stored as data URLs inside the record and are meant to move to object storage later (`server/src/collections.js:180-184`).
- AI transcription spends Gemini credits. The route checks login, the plan feature and write access, and allows one run per video at a time, but no per-company daily or monthly cap was found in `walkthrough-media.js:107-133` or `services/walkthrough-media.js`. Kelvin's rule C.3 asks for one.
- "Visible to client" sets the flag, but no server code sets a portal client id (`portalClientId` is only read in `server/src/db.js:43`), so there is no client portal that shows shared walkthroughs yet. The screen text says shared walkthroughs "appear in the client's portal" (`electrical-app/js/modules/walkthroughs.js:551`).
- No end-to-end test drives the record, upload and transcribe flow.
