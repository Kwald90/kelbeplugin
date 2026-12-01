# QuickBooks (`quickbooks`)

The office's screens for the two-way QuickBooks Online sync: connect, set up, map, resolve, watch.

## Purpose
This module is the office view of the QuickBooks Online sync described in the
[QuickBooks contract](../integrations/quickbooks.md) (section 8). It shows every connection state,
runs the first-connect wizard, edits mappings (accounts, tax codes, items, payment methods),
resolves conflicts, shows the sync log and searches QuickBooks live. Owners, admins and office
users use it. The sync itself runs on the server (`server/src/qbo/*`); the screen only calls the
API and keeps what it shows in memory. Offline it shows the last status greyed, with no actions.

## Screens
- `#/quickbooks` : overview: connection state card, what syncs, waiting and error counts,
  pause and resume, reconnect, disconnect and purge, the "Doesn't match" card
- `#/quickbooks/setup` : first-connect wizard: scan, match candidates, plan, apply
- `#/quickbooks/mappings` : mappings and options (write mode, sync-from date)
- `#/quickbooks/conflicts` and `#/quickbooks/conflicts/:id` : open conflicts and reviews, and one
  conflict field by field
- `#/quickbooks/activity` : the sync log and records waiting to be sent
- `#/quickbooks/lookup` : live search of QuickBooks customers, invoices and estimates, with import
- Demo (not signed in) shows a note; field roles and crew sessions see "no access".
- Other modules show per-record badges through `electrical-app/js/lib/qbo-ui.js` (clients,
  estimates, invoices, purchasing, time).

## Server routes/API
All calls go through `electrical-app/js/lib/qbo-api.js` (base `/api/v1/qbo`).
- Connection (server/src/routes/v1/qbo-connect.js): `GET /api/v1/qbo/status` (:92),
  `POST /api/v1/qbo/connect` (:97), `GET|POST /api/v1/qbo/oauth/start` (:113, :122),
  `GET /api/v1/qbo/oauth/callback` (:133), `GET /api/v1/qbo/oauth/done` (:144),
  `GET /api/v1/qbo/launch` (:152), `GET /api/v1/qbo/disconnected` (:157),
  `POST /api/v1/qbo/connect/takeover` (:164), `POST /api/v1/qbo/disconnect` (:173, `purge`),
  `POST /api/v1/qbo/pause` (:183)
- Setup wizard (server/src/routes/v1/qbo.js): `POST /setup/scan` (:124), `GET|PUT /setup/matches`
  (:138, :147), `GET /setup/plan` (:159), `POST /setup/apply` (:164), `POST /setup/cancel` (:182)
- Sync and records (qbo.js): `POST /sync` (:204), `GET /records/status` (:243),
  `GET /records/:collection/:id` (:258), `GET /waiting` (:290), `POST /records/:collection/:id/sync`
  (:304), `POST .../renumber` (:323), `PUT|DELETE .../link` (:335, :350)
- Checks and log (qbo.js): `GET /checks` (:362), `GET /log` (:366)
- Mappings (qbo.js): `GET|PUT /mappings` (:418, :463), `POST /reference/refresh` (:542)
- Conflicts (qbo.js): `GET /conflicts` (:554), `GET /conflicts/:id` (:577), `POST /conflicts/:id/resolve` (:583)
- Look-up (qbo.js): `POST /lookup/customers|invoices|estimates` (:611), `GET /lookup/:entity/:qboId`
  (:622), `POST /lookup/:entity/:qboId/import` (:627)
- Webhook: `POST /api/v1/webhooks/qbo` (server/src/routes/v1/qbo-webhook.js:17): public, checks the
  `intuit-signature` HMAC on the raw body before parsing (`receiveWebhook()` at
  server/src/qbo/webhook.js:163, 401 on a bad or missing signature, 503 when QuickBooks is off).

## Code
- `electrical-app/js/modules/quickbooks.js` : the screens
- `electrical-app/js/lib/qbo-api.js` : one function per route; `electrical-app/js/lib/qbo-ui.js` :
  labels, states, role and plan checks, badges
- `server/src/qbo/` : connection (OAuth, tokens), engine (push), pull, webhook, wizard, conflicts,
  lookup, check, map/* (entity and tax mapping)
- `renderOverview()` at `electrical-app/js/modules/quickbooks.js:112` : state cards and actions
- `startConnect()` at `electrical-app/js/modules/quickbooks.js:296` : asks for the connect URL and opens it
- `mappingsView()` at `electrical-app/js/modules/quickbooks.js:487` : mapping editor (also in the wizard)
- `renderWizard()` at `electrical-app/js/modules/quickbooks.js:637` : the setup wizard
- `renderConflict()` at `electrical-app/js/modules/quickbooks.js:991` : resolve one conflict
- `qboAllowed()` at `electrical-app/js/lib/qbo-ui.js:256` : role, crew and plan gate
- `pushRecord()` at `server/src/qbo/engine.js:1394`, `completeCallback()` at `server/src/qbo/connection.js:263`

## Data
- No PWA collection of its own. Synced collections: `clients`, `jobs`, `items`, `vendors`,
  `estimates`, `invoices`, `payments`, `bills`, `purchaseOrders`, `timeEntries`
  (server/src/qbo/hooks.js:10); employees are link-only.
- Server tables from `server/migrations/0150_qbo.sql`: `qbo_connections`, `qbo_links`,
  `qbo_mappings`, `qbo_outbox`, `qbo_inbox`, `qbo_conflicts`, `qbo_sync_log`, `qbo_reference`,
  `qbo_candidates`, `qbo_api_usage`, `qbo_oauth_states`, `qbo_realms`, `qbo_revoke_pending`,
  `qbo_platform_events`.

## Permissions
- `perm: 'invoices'`; the screen also requires role owner, admin or office and not a crew session.
- No switch in `electrical-app/js/lib/modules.js`, so no module switch hides it.
- Plan: `quickbooks: 'pro'` in `electrical-app/js/plans.js`.
- Server: `requireQboRole()` (server/src/qbo/roles.js) allows owner, admin, office sessions only;
  API keys and crew get 403. Writes need two-step sign-in (403 `mfa_required`). Connect, takeover
  and disconnect are owner or admin. Every route needs the `quickbooks` plan feature and a server
  with QuickBooks configured (503 `qbo_unavailable`).

## Tests
- Unit: `electrical-app/tests/qbo-ui.test.mjs`
- E2E: `electrical-app/tests/e2e/quickbooks.e2e.mjs`
- Server: `server/test/qbo-*.test.js` (api, client, connect, integrity, map-unit, match-unit,
  merge-unit, migrations, r1, review, secrets, sync, unit, webhook, wizard, alerts), `hq-qbo.test.js`

## Related docs
- [QuickBooks contract](../integrations/quickbooks.md), [support runbook](../runbooks/quickbooks-support.md),
  [Moving from QuickBooks](../office/quickbooks-import.md) (one-time import of QuickBooks export files)
- Modules: [purchasing](purchasing.md), [invoices](invoices.md), [books](books.md),
  [integrations](integrations.md), [import](import.md)

## Known gaps / next upgrades
- Built against the fake QuickBooks server until Intuit keys exist (docs/BACKLOG.md:133); Kelvin's
  setup checklist is open (docs/BACKLOG.md:169); the sandbox VERIFY list is not run (docs/BACKLOG.md:176).
- Full reconcile stops at the 50,000 cap and pages without ORDERBY (docs/BACKLOG.md:181).
- Renumber reads every `INV-%` number with a string sort (docs/BACKLOG.md:184).
- `?live=1` record reads skip the 60-second look-up cache (docs/BACKLOG.md:185).
- Line pairing is by position (docs/BACKLOG.md:187); listed tests still missing (docs/BACKLOG.md:188).
- Shadow mode re-queues unprocessed inbox rows every minute (docs/BACKLOG.md:189).
- Intuit's official connect button is not bundled yet (docs/BACKLOG.md:192); trademark wording
  needs a check (electrical-app/js/lib/qbo-ui.js:24 VERIFY).
