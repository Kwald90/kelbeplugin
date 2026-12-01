# Files (`files`)

A Drive-like home for the company's documents, in folders by customer and job, filed by AI or keyword rules.

## Purpose
Files holds plans, permits, quotes, invoices, photos, specs, contracts and letters. People import with a button, drag and drop, or "Send to Fishtape" from another app, and the server files each document into a customer, job and standard folder with a clean name. Anything it is not sure of waits in "Inbox · needs sorting". People can undo, move, rename and delete (to Recently deleted). Office and crew both use it; money folders and company files are limited by role.

## Screens
- `#/files` : the top, or the focused job's folder when "Working on" a job is set
- `#/files?top=1` : the top even when a job is focused
- `#/files?c=<client>&cat=<category>` : a customer or one of its folders; `?j=<job>&cat=<category>` a job folder; `?f=<folder>` a custom folder
- `#/files?at=inbox|company|trash|nocustomer` : Inbox (needs sorting), company files, Recently deleted, files with no customer
- `#/files?shared=1` : files shared from another app; opens the Import sheet
(Routes from the header of `electrical-app/js/modules/files.js:1-15`; parsed by `parseLoc()` in `electrical-app/js/lib/files-tree.js:21`.)

## Server routes/API

- Checklist photos (2026-12-01, migration 0188): upload headers `X-Proof-Req`, `X-Caption`, `X-Taken-At`, `X-Geo`;
  `PATCH /api/v1/files/:id { caption }`; `POST /api/v1/files/:id/review`. The upload queue carries `proof`; `startProofUploader`
  sends checklist photos app-wide. See [field/photo-proof.md](../field/photo-proof.md).
Files are not a synced collection. They go through their own routes in `server/src/routes/v1/files.js` (signed-in sessions only, no API keys, line 31):
- `GET /api/v1/files` : every file and folder the person may see, plus storage use (files.js:108)
- `POST /api/v1/files` : upload one file as a raw body, name and place in headers (files.js:127)
- `POST /api/v1/files/:id/organize` : file it with AI, or the keyword rules when no AI is set up (files.js:187)
- `PATCH /api/v1/files/:id` : rename or move (files.js:247)
- `DELETE /api/v1/files/:id` : move to Recently deleted; `?forever=1` purges, managers only (files.js:295)
- `POST /api/v1/files/:id/restore` : bring back from Recently deleted (files.js:324)
- `GET /api/v1/files/:id/content` : the bytes, `?inline=1` for safe previews (files.js:344)
- `POST /api/v1/file-folders`, `PATCH` and `DELETE /api/v1/file-folders/:id` : folders (files.js:372, 407, 429)
- Worker job `files_purge_trash` removes files past `FILES_TRASH_DAYS` (default 30) daily (`server/src/services/files-jobs.js:8-17`).

## Code
- `electrical-app/js/modules/files.js` : the screen
- `electrical-app/js/lib/files-tree.js` : locations, tiles, crumbs, search, sort
- `electrical-app/js/lib/files-classify.js` : folders, keyword classifier, clean names (shared with the server)
- `electrical-app/js/lib/files-api.js` : server or on-device backend and the offline upload queue
- `electrical-app/js/lib/files-text.js`, `files-share.js` : text for filing; shares from the service worker and the iOS and Android apps
- Key functions:
  - `filesView()` at `electrical-app/js/modules/files.js:80` : the whole screen
  - `runImport()` at `electrical-app/js/modules/files.js:804` : upload, then file each document
  - `pickPlace()` at `electrical-app/js/modules/files.js:689` : choose where an import or move goes
  - `filesBackend()` at `electrical-app/js/lib/files-api.js:192` : server when signed in, this device in the demo
  - `createQueue()` at `electrical-app/js/lib/files-api.js:202` : offline uploads kept in IndexedDB, flushed when back online
  - `rulesClassify()` at `electrical-app/js/lib/files-classify.js:319` : the deterministic classifier that always runs first
  - `classifyFile()` at `server/src/services/files-ai.js:165` : AI filing; answers outside the offered customers and jobs are thrown away
  - `canSeeRow()` at `server/src/services/files.js:268` : who may see a file or folder

## Data
- Server tables `files` and `file_folders` (`server/migrations/0185_files.sql`, with forced row-level security). The storage key never leaves the server (`services/files.js` `fileView()`).
- Bytes live in `FILES_DIR`, outside the code checkout and every web root, mode 600, random names (`server/src/services/files.js:1-13`). Limits: `FILES_MAX_MB` default 70, `FILES_QUOTA_GB` default 20.
- Reads `clients` and `jobs` from the store for folders and names. Setting `settings.files.ai === false` turns AI filing off (`server/src/services/files-ai.js:9-11`). AI calls count against the company's monthly AI cap and are logged in `ai_usage` as feature `files`.
- Demo mode keeps everything on the device and files with the keyword rules.

## Permissions
- Module `perm: 'jobs'`; switch `files` (core, on for new companies) in `electrical-app/js/lib/modules.js`; plan tier `files: 'pro'` (`electrical-app/js/plans.js:57`).
- Server: reading needs the `jobs` permission (files.js:52); writes also need the `files` plan feature and the module switch, reads never do (files.js:53-56).
- Money folders (quotes, invoices, contracts) need a manager or the `invoices` or `estimates` permission; company files need a manager, `invoices` or `settings` (`server/src/services/files.js:259-266`).
- Deleting for good is managers only (files.js:306).

## Tests
- Unit: `files.test.mjs`
- E2E: None found
- Server: `files.test.js`

## Related docs
- [Send to Fishtape (mobile share)](../mobile/send-to-fishtape.md), [AI](../ai/README.md)
- Sibling modules: [jobs](jobs.md), [clients](clients.md)

## Known gaps / next upgrades
- Photos and drawing underlays are still data URLs inside records; Files does not hold them yet (docs/BACKLOG.md:125, docs/releases/gap-analysis-2026-10.md:127-129).
- No end-to-end test drives the Files screen (none found in `electrical-app/tests/e2e/`).
