# Offline store and sync (`sync`)

The local-first data layer in the PWA and the push/pull protocol that keeps it in step with the server.

## Purpose
Every screen reads and writes records through `store` in memory, persisted to IndexedDB, so the app works offline. Each local write becomes a queued mutation; the sync engine pulls the company's changes by cursor and pushes the queue in batches. On the server, REST CRUD and sync share one records service, so validation, access rules, write guards, history and audit are the same on both paths. All staff on a synced company use this; demo mode uses the store with no sync.

## Screens
No screen of its own. Sync state shows in the shell:
- Rail sync button and label: offline, error, waiting and refused counts (`electrical-app/js/app.js:312`, `app.js:481-491`)
- `#/account` : sync status (see [auth](auth.md))
- `#/books` : "Refused writes" panel listing server-refused mutations, with resolve (`electrical-app/js/modules/books.js:204-211`)

## Server routes/API
- `POST /api/v1/sync/push` : apply up to 500 mutations in order, each on its own; idempotent by `mid` (sync.js:37)
- `GET /api/v1/sync/pull?since=&limit=` : changes in change order across readable collections, with `cursor` and `more` (sync.js:56)
- `GET/POST /api/v1/{collection}`, `GET/PATCH/DELETE /api/v1/{collection}/:id` : REST CRUD generated for every collection; `auditLog` is read-only (records.js:34-99)
- `GET /api/v1/closing/rejections` and resolve : refused writes for Books (`server/src/routes/v1/closing.js:117`)
- Both sync routes use `auth: 'tenant'` and run in `db.withTenant()`; pull uses REPEATABLE READ (sync.js:79).

## Code
- `electrical-app/js/store.js` : one IndexedDB database per scope (`kelbe-circuit` for demo, `fishtape:<userId>:<tenantId>` for a company), stores `records`, `meta`, `queue`
- `electrical-app/js/sync.js` : pure queue logic plus `createSync()` timers and events; constants `BATCH_MAX` 200, `BATCH_BYTES` 4 MB, `PULL_LIMIT` 500, `POLL_MS` 30 s, backoff ladder (sync.js:13-21)
- `server/src/routes/v1/sync.js`, `server/src/routes/v1/records.js` : HTTP layer
- `server/src/services/records.js` : shared write path; `server/src/services/write-guards.js` : database rules; `server/src/services/period-lock.js` : closing and payroll locks
- `server/src/collections.js` : the collection registry that drives tables, routes, sync and access
- `enqueue()` at `electrical-app/js/sync.js:38` : local change to queued mutation with a client mutation id
- `nextBatch()` at `sync.js:98`, `applyPushResults()` at `sync.js:122`, `applyPullPage()` at `sync.js:190`, `createSync()` at `sync.js:228`
- `store.update()` at `electrical-app/js/store.js:409`, `store.applyRemote()` at `store.js:476`
- `applyMutation()` at `server/src/services/records.js:445`, `push()` at `records.js:595`, `pull()` at `records.js:634`
- `runWriteGuards()` at `server/src/services/write-guards.js:48` : posting date, period and payroll locks, signatures, ticket numbers, move cost, change orders, uniqueness, van counts
- `setLock()` at `server/src/services/period-lock.js:74`, `loadLocks()` at `period-lock.js:29`

## Data
- Collections: 68 names (67 tables plus `auditLog`) in `COLLECTIONS` (`server/src/collections.js:6-26`), matching `electrical-app/js/store.js:29`. `auditLog` is a view over `audit_events`, not a table (`collections.js:28`). Record JSON schemas: `electrical-app/js/schema/`.
- One tenant table per collection, generated into `server/migrations/0003_collections.sql` by `scripts/gen-collections-sql.js`; later collections in their own migrations (for example `0161_r1_collections.sql`, `0182_service_memberships.sql`). Each row has `data` jsonb, `version` (+1 per write), `change_seq` (global sequence that drives pull), soft delete via `deleted_at`, and forced RLS on `tenant_id`.
- Sync bookkeeping: `sync_mutations` (applied mids), `record_history` (losing copies on conflict), `sync_rejections` (`0160_r1_platform.sql:48`), `period_locks` (`0160_r1_platform.sql:26`).
- Conflicts: last writer wins per record by `updatedAt`; the loser is kept in history and the device shows "Updated from another device" (`sync.js` header). Drawings merge item by item when the client sends `itemMerge`; time entries can apply only the listed `fields` (sync.js:18-19).
- Default max record size 512 KB (`collections.js:34`).

## Permissions
- Core platform layer; no module switch or plan tier of its own.
- Every mutation and REST call goes through `canRead`/`canWrite`/`rowFilter` in `server/src/auth/access.js` and the plan check `assertPlanAllows()` in `records.js`. A refused mutation returns `rejected` for that item only and is stored in `sync_rejections` with the device id.
- Only the closing route's own writes (`system:closing`) skip the period lock (`write-guards.js` header).

## Tests
- Unit: `electrical-app/tests/sync.test.mjs`.
- E2E: `electrical-app/tests/e2e/period-lock.e2e.mjs`.
- Server: `records.test.js`, `isolation.test.js`, `period-lock.test.js`, `r1-collections.test.js`, `payroll-runs.test.js`, `drawings.test.js`, `qbo-sync.test.js`, and other feature tests that call `/api/v1/sync/push`.

## Related docs
- [ADR-002: sync protocol](../architecture/adr-002-sync-protocol.md), [data model](../architecture/data-model.md), [ADR-001: own API and Postgres RLS](../architecture/adr-001-own-api-postgres-rls.md), [period lock](../office/period-lock.md)
- Sibling areas: [auth](auth.md), [deploy](deploy.md)

## Known gaps / next upgrades
- Photos and drawing underlays are data URLs synced as whole records; a 20-sheet plan set is about 140 MB. Move to object storage (docs/BACKLOG.md:125, gap-analysis-2026-10.md:128).
- A full resync after a database restore (docs/BACKLOG.md:127).
- A stale device write stores the fields it changed without comparing per-field edit times, so an older offline edit can overwrite a newer office edit (docs/BACKLOG.md:182).
- Imports undo only on the device that ran them (batches in local meta) (docs/BACKLOG.md:135).
- No TODO/FIXME/VERIFY comments found in the sync code.
