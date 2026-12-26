# Developer and API keys (`developer`)

Company API keys for scripts, integrations and AI agents, with scopes, optional expiry, last use and one-tap revoke.

## Purpose
Owners and admins create API keys so outside code can read or write the company's records
through the REST API, or connect an AI agent through the MCP server. A key is created with a
name, scopes and an optional expiry, shown once with a copy button, then listed with its prefix
and last use. Revoking takes one tap. The screen also links the OpenAPI reference and shows a
short MCP connection guide.

## Screens
- `#/developer` : the key list, "Create key", a row to [Connected apps](connectors.md), the MCP guide for keys and a link to `/api/v1/openapi.json`
- Create sheet : name, a scope preset (AI agent that drafts estimates, Read everything, Lead capture, Custom per-collection grid) and expiry
- Show-once sheet : the new key with a copy button and the MCP set-up lines
- Key sheet : details and Revoke
- The module is `hidden: true`; it is reached from Settings, Connections, Developer and API keys, and from the Assistant's agents tab.

## Server routes/API
- `GET /api/v1/api-keys` : list keys, never the secret (`server/src/routes/v1/admin.js:263`)
- `POST /api/v1/api-keys` : create a key; returned once; unknown scopes refused (`admin.js:268`)
- `DELETE /api/v1/api-keys/:id` : revoke (`admin.js:289`)
- Keys are then used as `Authorization: Bearer ft_live_…` (`ft_test_…` outside production) on
  `/api/v1/*` routes that allow API keys, and on `POST /api/mcp` (`server/src/routes/mcp.js:35`;
  GET and DELETE answer 405). Bearer lookup is in `server/src/auth/guard.js:57`.

## Code
- `electrical-app/js/modules/developer.js` : the screen, `SCOPE_PRESETS`, `keyStatus()`
- `server/src/auth/apikeys.js` : create, look up and shape keys
- `server/src/routes/mcp.js` and `server/src/ai/mcp.js` : the MCP endpoint and its tools
- Key functions:
  - `keyStatus()` at `electrical-app/js/modules/developer.js:45` active, expired or revoked
  - `createSheet()` at `electrical-app/js/modules/developer.js:73` builds the scope list and posts it
  - `showKeyOnce()` at `electrical-app/js/modules/developer.js:127` the only time the full key is shown
  - `createApiKey()` at `server/src/auth/apikeys.js:10` stores only the SHA-256 of the key and a 16-character prefix
  - `lookupApiKey()` at `server/src/auth/apikeys.js:31` refuses revoked, expired, wrong-environment keys and inactive companies; updates last use at most once a minute
  - `server/src/routes/mcp.js` origin check (DNS rebinding), then an API key or a connected app's token ([connectors](connectors.md))

## Data
- No synced collection. Server table `api_keys` (`server/migrations/0001_platform.sql:156`):
  name, prefix, `key_hash`, scopes, `created_by`, `expires_at`, `last_used_at`, `revoked_at`.
- Scopes are `<collection>:read`, `<collection>:write` (implies read), `*:read`, `*:write` over the synced collections.
- Create and revoke are written to the company audit log (`api_key.create`, `api_key.revoke`).

## Permissions
- Module `perm`: `settings`; the screen itself also checks `auth.isAdmin()` and a signed-in company.
- Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`); no switch.
- Plan: `developer: 'business'`, `api: 'business'`, `mcp: 'starter'` since 2026-12-25 (`electrical-app/js/plans.js`). The PWA locks the screen below Business (`moduleUnlocked()`, `electrical-app/js/app.js:127`).
- Server: key routes use `auth: 'admin'` (owner or admin, not crew PIN sessions). The key routes do not check the plan. Writes made with a key need the `api` feature (`assertCollectionWritable()`, `server/src/services/entitlements.js:172`); reads with a key are not plan-gated. MCP calls need `mcp` (every plan) and are rate limited per key; writing through MCP with a key needs `api`.

## Tests
- Unit: `electrical-app/tests/imports.test.mjs` (imports `modules/developer.js`).
- E2E: `electrical-app/tests/e2e/onboarding.e2e.mjs` (visits `#/developer`).
- Server: `server/test/auth.test.js` (key routes, roles, bad scopes), `server/test/mcp.test.js`, `server/test/isolation.test.js`, `server/test/ai.test.js`.

## Related docs
- [MCP guide](../ai/mcp.md), [Fishtape AI](../ai/README.md), [API](../architecture/api.md), [secrets management](../security/secrets-management.md)
- Sibling modules: [assistant](assistant.md), [settings](settings.md), [integrations](integrations.md)

## Known gaps / next upgrades
- Whether MCP agents may create and update records or only read and draft is still a decision for Kelvin (docs/BACKLOG.md:93).
- Platform webhooks and a wider API are listed as a platform gap (docs/BACKLOG.md:70).
- API key reads are open on every plan while the screen is sold as Business; confirm that is intended (from the code: `server/src/services/entitlements.js:172` gates writes only; no TODO or backlog entry).
