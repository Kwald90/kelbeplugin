# Connected apps (`mcp`)

Claude, ChatGPT and other MCP apps, connected by address with a person's own Fishtape login.

## Purpose
A person adds Fishtape's address in Claude or ChatGPT, signs in, and picks read only or read and write.
The app then works as that person, never with more than their role. This screen shows what is connected,
when it was last used, and ends it. How it works, limits, and what each directory needs to list Fishtape:
[ai/connectors.md](../ai/connectors.md).

The module id is `mcp`, the same key the server checks in `plans.js`.

## Screens
- `#/mcp` : your apps, for owners and admins everyone's by person, the address with Copy, and the steps for
  Claude, ChatGPT and another app. `hidden: true`; reached from Account, Settings, Integrations and Developer
- Connection sheet : access, where it signs in, connected, last used, when it ends, Disconnect
- The consent page `GET /api/oauth/authorize` : its own page, not a hash route (`electrical-app/js/connect.js`)

## Server routes/API
- `GET /api/v1/connectors`, `DELETE /api/v1/connectors/:id` : list and disconnect
- `POST /api/v1/connectors/request`, `POST /api/v1/connectors/allow` : what the consent page shows, and the yes
- `/api/oauth/authorize`, `/resume`, `/token`, `/revoke`, `/register` and `/.well-known/oauth-*` : public, each rate limited
- `POST /api/mcp` : the MCP server itself ([developer](developer.md) covers API keys on it)

## Code
- `electrical-app/js/modules/connectors.js` (screen), `js/connect.js` (consent page), `js/lib/connectors.js` (wording, areas, guides), `css/connect.css`
- `server/src/connectors/{oauth,clients,service,pages}.js`, `server/src/routes/oauth.js`, `server/src/routes/v1/connectors.js`
- `server/src/ai/mcp.js` : tools, and what a connection may never write (`PERSON_ONLY`, `CONNECTOR_STATUS`)
- `endMemberConnections()` in `service.js` : called when a member is disabled or removed (`routes/v1/admin.js`)
- `afterWrite()` in `services/records.js` : customer emails do not fire on what a connection wrote

## Data
- Not synced. Migration `0194_connectors.sql`: `connector_clients`, `connector_grants`, `connector_codes`, `connector_tokens`. Only hashes of codes and tokens.
- Audit: `connector.connected`, `connector.disconnected`, and `mcp.tool_call` with actor `agent` and id `connector:<id>`.
- Daily clean-up in the `purge_expired` job.

## Permissions
- No `perm`: everyone manages their own. Owners and admins see and end everyone's. In `ALWAYS_ON`.
- Plan: `mcp: 'starter'`, so every plan. Kelvin will set a price later (2026-12-25).
- Connecting needs a full session with two-step sign-in done where it is required; not a crew PIN, not an API key.

## Tests
- Unit: `electrical-app/tests/connectors.test.mjs`.
- E2E: `electrical-app/tests/e2e/connectors.e2e.mjs` (needs Chrome; writes screenshots).
- Server: `server/test/connectors.test.js`, `connector-clients.test.js`, `mcp.test.js`.

## Related docs
- [Connecting Claude, ChatGPT and other apps](../ai/connectors.md), [API keys on MCP](../ai/mcp.md)
- Sibling modules: [developer](developer.md), [integrations](integrations.md), [account](account.md), [auth](auth.md)

## Known gaps / next upgrades
- Not yet tried from the real Claude and ChatGPT (needs a deploy).
- Listing in the two directories: the checklist is in [ai/connectors.md](../ai/connectors.md#publishing-checklist-kelvin).
- The public privacy page and a public help page do not cover it yet.
- Access can't be changed in place: disconnect and add again.
- The price.
