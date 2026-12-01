# Plans & drawings (`drawings`)

The drawing gallery and the endless-canvas editor: sketch or mark up plans, import PDF plan sets, place symbols, auto-place boxes in rooms with a code check, and take off counts for an estimate.

## Purpose
A drawing is one sheet: paper style, scale, layers, pen strokes, symbol objects, text, rooms and an optional underlay image. A multi-page PDF imports as a plan set, one drawing per sheet, shown in the gallery as one card that opens to its sheets. Each customer gets their own set, opened from a client or job (`electrical-app/js/modules/drawings.js:1-9`). The editor counts symbols for a takeoff into an estimate. Several people can edit the same sheet; changes are stamped with who and when, and the server merges object by object. Used by electricians on site and by estimators in the office.

## Screens
- `#/drawings` : the gallery, opened on the "Working on" job; `?jobId=` (or `__none`), `?clientId=` and `?set=` (expand a plan set) filter it
- `#/drawings/new` : a new sheet on `?jobId=` (else the "Working on" job; an empty `jobId` means none), then opens it
- `#/drawings/customer?clientId=&jobId=` : opens the customer's set, making its first sheet when there is none
- `#/drawings/:id` : the canvas editor (tools, layers, underlay, scale, rooms and code check, changes, takeoff)
- From the takeoff sheet: `#/estimates/new?fromDrawing=:id` or `?fromPlanSet=:setId` (`electrical-app/js/canvas/editor.js:1644-1645`).

## Server routes/API
Records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)); generic record routes `/api/v1/drawings` also exist (`server/src/routes/v1/records.js:35`). Drawings merge item by item on a stale push (`server/src/services/records.js:480`).
- `GET /api/v1/drawings/:id/cost-impact` : the job's drawings compared with its estimate and change orders; money roles get prices, other readers get only the changed counts (`server/src/routes/v1/drawings.js:23`). The PWA does not call it; it is for API clients.

## Code
- `electrical-app/js/modules/drawings.js` : the gallery and route handling
- `electrical-app/js/canvas/editor.js` : the editor; `engine.js`, `gestures.js`, `ink.js`, `stabilizer.js`, `erase.js`, `symbols.js` : drawing core
- `electrical-app/js/canvas/rooms.js` : rooms, auto-place and the code check, using `lib/placement.js`, `lib/placement-check.js`, `lib/placement-rules.js`
- `electrical-app/js/canvas/collab.js`, `electrical-app/js/lib/drawing-collab.js` : who changed what
- `electrical-app/js/canvas/plansets-ui.js`, `electrical-app/js/lib/plansets.js` : PDF plan-set import and grouping
- `electrical-app/js/lib/drawing-costs.js` : cost impact (shared with the server route)
- Key functions:
  - `gallery()` at `electrical-app/js/modules/drawings.js:69` : cards, sets, filters, import
  - `openCustomerSet()` at `electrical-app/js/modules/drawings.js:43` : a customer's set
  - `openEditor()` at `electrical-app/js/canvas/editor.js:142` : the editor
  - `takeoffSheet()` at `electrical-app/js/canvas/editor.js:1616` : symbol counts, wire length, to estimate
  - `createRooms()` at `electrical-app/js/canvas/rooms.js:42` : rooms, auto-place, findings
  - `importPages()` at `electrical-app/js/canvas/plansets-ui.js:284` : one sheet per PDF page
  - `groupDrawings()` at `electrical-app/js/lib/plansets.js:208` : sets and single drawings for the gallery
  - `stampChanges()` at `electrical-app/js/lib/drawing-collab.js:114` : edit stamps and history

## Data
- Collection `drawings`. Key fields: `name`, `jobId`, `clientId`, `paper`, `scale`, `scaleSet`, `planSet` (id, name, page, label, pageCount, customer), `layers`, `strokes`, `objects`, `rooms`, `codeOptions`, `placement`, `texts`, `underlay` (image data URL, up to 8 M characters, `electrical-app/js/lib/plansets.js:26`), `view`, `thumb`, `editedBy`, `editedAt`, `tombstones`, `history`. Schema: `electrical-app/js/schema/drawings.json`.
- Reads `jobs`, `clients`, `items` (symbols linked to price-book items for takeoff).
- Server table `drawings` (`server/migrations/0003_collections.sql:484`); registry `server/src/collections.js:91`, 24 MB per record.

## Permissions
- Module `perm: 'drawings'` (`electrical-app/js/modules/drawings.js:335`). Every built-in role has it (`server/src/auth/permissions.js:14-20`).
- Switch `drawings` in group `work`, core (`electrical-app/js/lib/modules.js:29`); also in Simple mode (`:90`).
- Plan tier `starter`; the feature key `drawings.rooms` (auto-place in rooms) is `pro` (`electrical-app/js/plans.js:45`, `:64`). Server feature map `server/src/services/entitlements.js:94`.
- Estimate buttons in the takeoff sheet need `auth.can('estimates')` (`electrical-app/js/canvas/editor.js:1644-1645`).
- Server: read `drawings` or `jobs`, write `drawings` (`server/src/collections.js:91`). Cost impact redacts money for non-money roles (`server/src/routes/v1/drawings.js:6-8`).

## Tests
- Unit: `plansets.test.mjs`, `drawing-collab.test.mjs` (also `drawing-costs.js`), `placement.test.mjs`, `canvas-paper.test.mjs`, `gestures.test.mjs`, `ink.test.mjs`, `stabilizer.test.mjs`, `erase.test.mjs`
- E2E: `pen.e2e.mjs`, `drawings-collab.e2e.mjs`, `ux-navigation.e2e.mjs`
- Server: `drawings.test.js` (merge and cost impact), `me.test.js`

## Related docs
- [Box placement and the drawing code check](../field/box-placement.md)
- [drawingrevisions](drawingrevisions.md) (the transmittal register, a separate collection), [wireruns](wireruns.md), [estimates](estimates.md), [jobs](jobs.md), [clients](clients.md)

## Known gaps / next upgrades
- Underlays and photos are data URLs; a 20-sheet plan set is about 140 MB, synced as whole records. Move to object storage (`docs/BACKLOG.md:125`, `docs/releases/gap-analysis-2026-10.md:127-129`).
- Plan sets: job and client tabs list sheets one by one; read sheet numbers from the title block when a PDF has no page labels (`docs/BACKLOG.md:126`).
- Canvas tool polish: precision, selection, eraser, lasso, undo (`docs/BACKLOG.md:148`).
- The `drawings.rooms` plan key is not checked anywhere in the PWA or server; only the billing screen names it (`electrical-app/js/plans.js:64`, `electrical-app/js/modules/billing.js:17`). Observed by search.
- Code-check rules marked VERIFY are not confirmed against the 2024 text (`electrical-app/js/canvas/rooms.js:564`, `:654`).
- Auto-count takeoff on PDFs and punch items pinned on drawings are not built (`docs/releases/gap-analysis-2026-10.md:237`, `:241`).
