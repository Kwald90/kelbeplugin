# Connecting Claude, ChatGPT and other apps

Anyone with a Fishtape login can add Fishtape to Claude, ChatGPT or another MCP app: paste one address,
sign in with the normal Fishtape login, pick what the app may do. No API key is involved.

- **Address:** `https://app.fishtapehq.com/api/mcp` (staging: `https://tgelectrical.truecollarbuilt.com/api/mcp`).
  The app shows it with a copy button and steps under Account, then Connected apps (`#/mcp`).
- **Plans:** every plan, for now. Kelvin decided on 2026-12-25 to set the price later. `mcp` is `starter` in
  `electrical-app/js/plans.js`; changing that one word puts it back behind a plan (server and app both read it).
  Company API keys (`api`, `developer`) stay on Business.
- **API keys still work** on the same address for scripts: [mcp.md](mcp.md).

Contents: [what a person sees](#what-a-person-sees) · [what an app may do](#what-an-app-may-do) ·
[how it works](#how-it-works) · [limits](#limits) · [running it](#running-it) ·
[what the docs require](#what-the-docs-require) · [publishing checklist](#publishing-checklist-kelvin)

## What a person sees

1. They add the address in Claude or ChatGPT. The app opens a Fishtape page.
2. They sign in as usual (password, Google or Microsoft, two-step sign-in, the same lockout). The demo and the
   crew PIN are not offered: a shared iPad can't connect an app.
3. The page names the app, the site they will be sent back to, themselves, the company (a list if they have
   several) and the choice: **Read only** (preset) or **Read and write**. "What it can reach" lists the areas
   their role opens.
4. Connect sends them back. Cancel tells the app no.

An app Fishtape does not know is titled by its web address, never by the name it claims, with a warning. Known:
`claude.ai`, `claude.com` and `chatgpt.com`, plus Claude Code on the person's own computer.

**Connected apps** (`#/mcp`) lists each connection with its access and last use, and a Disconnect button that
works at once. People see their own; owners and admins see and can end everyone's.

## What an app may do

Access is the smaller of two things, worked out again on every call: the person's current role, and the access
they picked. A worker's connection sees no prices or wages, like the worker.

On top of that a connection can **never**:

- delete anything, record payments, change settings or company rules, or make payroll runs;
- move an estimate, invoice, message or field ticket out of draft, or change one that already left it;
- write what a person does by hand: signatures, FLHAs, toolbox talks, location consents;
- **cause a message to a customer.** It can't write follow-up sequences or enrolments, and the automatic
  emails for "on the way" (time entries), "how did we do?" (jobs) and refused tickets do not fire on what it writes.
  A person making the same change still triggers them.

Everything it does is in the company audit log as actor `agent`, "Claude for <person>", with the connection id.
QuickBooks sync treats it like the assistant: money it wrote waits for an office user.

A connection ends when someone disconnects it, the app revokes it, the person is removed or turned off, their
password changes, the company closes, a used refresh token or code turns up again, it is not used for 60 days,
or after a year. An owner or admin who has not set up two-step sign-in can't use one.

## How it works

OAuth 2.1 with Fishtape as both authorization server and resource server, on the app's own address.

| route | what |
| --- | --- |
| `GET /.well-known/oauth-protected-resource` and `.../api/mcp` | resource metadata (RFC 9728) |
| `GET /.well-known/oauth-authorization-server` | server metadata (RFC 8414) |
| `GET /api/oauth/authorize` | checks the request, serves the sign-in and consent page |
| `GET /api/oauth/resume` | the way back from Google or Microsoft sign-in |
| `POST /api/oauth/token` | code and refresh token exchange |
| `POST /api/oauth/revoke` | an app ends its own connection (RFC 7009) |
| `POST /api/oauth/register` | dynamic client registration (RFC 7591), for apps that have no metadata document |
| `POST /api/v1/connectors/request`, `/allow` | what the consent page shows, and the yes. Session and CSRF header required |
| `GET /api/v1/connectors`, `DELETE /api/v1/connectors/:id` | the Connected apps screen |
| `POST /api/mcp` | the MCP server ([mcp.md](mcp.md)) |

| rule | how |
| --- | --- |
| PKCE | S256 only, always |
| Redirect address | exact match with what the app registered; on `localhost` only the port may differ (RFC 8252) |
| Audience | `resource` is required and must be `<origin>/api/mcp`; tokens work nowhere else |
| Who is asking | a metadata document at the app's https address (fetched with checks against private addresses, redirects, size and time), or a registration |
| Codes | 60 seconds, one use; using one twice ends the connection it made |
| Access tokens | `fto_at_…`, 1 hour |
| Refresh tokens | `fto_rt_…`, new one on every use. An old one that comes back ends the connection, except within 30 seconds when the answer was lost and the new one is unused |
| Storage | SHA-256 only, for codes and tokens |
| Page | own CSP, never framed, no inline script, no form posts; the request is sealed on the server for 30 minutes, so nothing in the browser can change the app or the redirect |
| 401 | `WWW-Authenticate: Bearer resource_metadata="…"`, which is what makes Claude and ChatGPT start the sign-in |
| Too little access | 403 with `error="insufficient_scope"`, so the app can ask again |

Scopes: `fishtape.read`, and `fishtape.write`, which includes reading.

**Code.** `server/src/connectors/` (`oauth.js` rules and metadata, `clients.js` who is asking, `service.js`
grants and tokens, `pages.js` the page shells), `server/src/routes/oauth.js`, `server/src/routes/v1/connectors.js`,
`server/src/ai/mcp.js` and `server/src/routes/mcp.js`. App: `electrical-app/js/connect.js` (consent page),
`js/modules/connectors.js` (Connected apps), `js/lib/connectors.js` (wording and decisions), `css/connect.css`.

**Data.** Migration `0194_connectors.sql`: `connector_clients` (apps, no company data), `connector_grants` (a
person's connection in one company), `connector_codes`, `connector_tokens`. The last three have row-level security.
A token's company is found by the `SECURITY DEFINER` function `connector_tenant(hash)`, which returns a company id
and nothing else; everything after that runs inside the company. `connector_cleanup()` runs daily.

**Adding a tool.** Push it in `mcpTools()` in `server/src/ai/mcp.js` with a `title`, one of the `HINTS` and a
scope, and handle its name in `callTool()`. The directories reject tools without the hints; a test checks them.

## Limits

| what | limit |
| --- | --- |
| `/api/mcp` | 120 a minute per connection or key (`AI_MCP_PER_MINUTE`); refused calls 600 a minute per address |
| metadata · authorize · token · revoke | 600 · 60 · 600 · 120 a minute per address |
| registration | 30 an hour per address; 1,000 unused registrations on the whole server |
| metadata document fetches | 60 a minute on the whole server |
| connections | 25 per person |

Claude and ChatGPT call for all their users from a few shared addresses, so nginx gives `/api/mcp`,
`/api/oauth/token` and the metadata their own zone (50 a second, burst 200) instead of the general one.
Unused registrations go after a day, idle ones after 120 days.

## Running it

- **nginx must pass `/.well-known/oauth-*` to the API.** Both configs do: `deploy/production/nginx/fishtape.conf`
  and `deploy/staging/nginx-api.conf.snippet` (plus the zone in `nginx-http.conf`). Without it Claude and ChatGPT
  can't find the sign-in. Install the nginx files with the release.
- `deploy/check-exposure.sh` fails the deploy when `/api/mcp` without a token is not a 401 that points at the
  sign-in, or when the documents don't name the address being checked.
- `PUBLIC_ORIGIN` is the issuer and part of every token's audience. Changing it disconnects everyone.
- The API container needs outbound https, to read an app's metadata document.
- `OPENAI_APPS_CHALLENGE` is only for the ChatGPT directory's domain check.
- An HQ-only server (`FISHTAPE_API_MODE=hq`) has none of these routes.

**Tests:** `server/test/connectors.test.js` (the flow, the attacks, limits, the official MCP SDK client over HTTP),
`server/test/connector-clients.test.js` (who is asking, private addresses), `server/test/mcp.test.js`,
`electrical-app/tests/connectors.test.mjs`, and `electrical-app/tests/e2e/connectors.e2e.mjs` (real browser, phone
and desktop, light and dark; writes screenshots).

**Not checked yet:** a connection from the real Claude and ChatGPT. That needs a public address, so it is the
first thing to do after a deploy.

## What the docs require

Read on 2026-12-25. These pages change often; read them again before submitting.

### MCP specification, version 2026-07-28

<https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization> with its pages
`/client-registration`, `/security-considerations` and `/authorization-server-discovery`, plus
`/changelog`, `/basic/transports/streamable-http`, `/server/discover`, `/server/tools`, `/basic/versioning`.

| requirement | here |
| --- | --- |
| Protected resource metadata, and its address in the 401 | yes |
| Authorization server metadata with a matching `issuer` and S256 | yes |
| `iss` in every authorization answer, errors included (RFC 9207) | yes |
| Client ID metadata documents (should); dynamic registration is deprecated but allowed | both |
| `resource` in both requests, tokens bound to it | yes, required |
| Refresh tokens rotate for public clients | yes |
| The consent page shows the redirect host | yes |
| 403 `insufficient_scope` when access is too small | yes |
| The transport without a handshake (`server/discover`, version in every request) | yes, next to the older `initialize` versions |

### Claude

<https://claude.com/docs/connectors/building/authentication> · [review criteria](https://claude.com/docs/connectors/building/review-criteria) ·
[submission](https://claude.com/docs/connectors/building/submission) · [testing](https://claude.com/docs/connectors/building/testing) ·
[troubleshooting](https://claude.com/docs/connectors/building/troubleshooting) ·
[adding a custom connector](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) ·
[directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) ·
[directory terms](https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms)

- Sign-in starts from a 401; `resource` must equal the address the person typed, path included. Met.
- It uses a metadata document only when ours says `client_id_metadata_document_supported: true` and allows `none` as
  the token endpoint method. Met. Claude's own document is `https://claude.ai/oauth/mcp-oauth-client-metadata`.
- Answers within 10 seconds, 30 for a refresh, and reachable from Anthropic's addresses.
- Every tool has a `title` and `readOnlyHint` or `destructiveHint`; names up to 64 characters; reading and writing
  are separate tools; descriptions say exactly what the tool does. Met, tested.
- The server is on the company's own domain, and does not move money. Met.
- The listing needs: name (100 characters), one line (200), description (2,000), 1 to 5 categories, documentation
  address, privacy policy address, support contact, icon, a permanent short name, use cases, company details, how
  sign-in and data are handled, and seven compliance statements to accept.

### ChatGPT

<https://developers.openai.com/apps-sdk/build/auth> · [adding it by address](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt.md) ·
[reference](https://developers.openai.com/apps-sdk/reference.md) · [guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines.md) ·
[submission](https://developers.openai.com/apps-sdk/deploy/submission.md) · [submission errors](https://developers.openai.com/plugins/deploy/submission-errors)

- Metadata documents preferred, registration also works, `iss` in every answer. Met. ChatGPT's document is
  `https://chatgpt.com/oauth/client.json`.
- Each tool lists its `securitySchemes`, and states every hint. Met, tested.
- Optional: a profile tool that tells several connections apart. Built as `get_profile`; its id is opaque.
- The listing needs: a verified developer identity; a ZIP with `plugin.json` and `mcp.json` (the server address, the
  sign-in addresses, client mode `cimd`); a token served at `/.well-known/openai-apps-challenge`; name and short
  description of at most 30 characters each, long description up to 4,000; website, support, privacy and terms
  addresses; a square icon of 48 pixels or more; 5 test prompts that should use it and 3 that should not; a demo
  video; release notes; and a reviewer login **without two-step sign-in or emailed codes**.

## Publishing checklist (Kelvin)

People can add Fishtape by address as soon as this is deployed. Listing it is separate, and needs a person with the
accounts to accept terms.

### First, for both

- [ ] Deploy the release with its nginx files, and see the exposure check pass.
- [ ] Add it in your own Claude and ChatGPT by address. Ask "Which jobs are on this week?", then disconnect it.
- [ ] **Privacy page** (<https://fishtapehq.com/privacy>): it says nothing about this yet. Suggested text: "You can
      connect Claude, ChatGPT or another app to your Fishtape account. When you ask that app something, Fishtape sends it
      the records it needs to answer, limited to your role and the access you picked. That company then handles them under
      its own terms. You can disconnect it at any time." Both directories read this page.
- [ ] **A public help page** with the address, the steps and what an app can and can't do. "What a person sees" and
      "What an app may do" above are written so they can be reused. Nothing public covers it today.
- [ ] **A support address** that someone reads. `setup@fishtapehq.com` in the app is still a placeholder.
- [ ] **A demo company** with made-up data and a reviewer login with the **office** role. Owners and admins must use
      two-step sign-in, and reviewers can't. Give it a long password, use it for nothing else, and remove it after review.
- [ ] A square icon: `electrical-app/icons/`.

### Claude directory

- [ ] A paid Claude plan. Go to <https://claude.ai/directory/manage>, Submit new, MCP connector.
- [ ] Address `https://app.fishtapehq.com/api/mcp`, sign-in OAuth, and the fields listed above. The short name can't
      be changed later.
- [ ] Read and accept the directory terms and the seven compliance statements yourself.
- [ ] After approval, press Publish. It starts as "Community"; a "Verified" review may ask for the reviewer login by email.
      Questions: `mcp-review@anthropic.com`.

### ChatGPT directory

- [ ] An OpenAI Platform organization you own, or the Apps Management write permission, with a **verified identity**.
- [ ] Go to <https://platform.openai.com/plugins>. When it shows the domain token, put it in `OPENAI_APPS_CHALLENGE` in the
      server's `.env` (`deploy/set-env.sh`), restart the API, then press verify.
- [ ] Upload the ZIP, the texts, the test prompts, the demo video and the reviewer login. Submit.
- [ ] After approval, publish it.

### Draft texts

| field | text |
| --- | --- |
| name | Fishtape |
| 30 characters (ChatGPT) | Jobs and quotes for electrical |
| one line (Claude) | Look up jobs, clients, prices and schedules in Fishtape, draft estimates, and run Canadian Electrical Code calculators. |

Test prompts that should use it: "Which jobs are scheduled this week in Fishtape?", "Find the client Birch Street Bakery",
"What do we charge for a GFCI receptacle?", "Draft an estimate for a 200 A panel change", "What size copper conductor for
a 40 A load over 60 m at 240 V?". That should not: "What's the weather tomorrow?", "Write a poem about wire", "Email my
client their invoice" (it can't send).
