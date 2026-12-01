# Help (`help`)

Fishtape's in-app help center: search, categories, articles written by Fishtape HQ, and a "Contact support" form.

## Purpose
Anyone signed in to a company can read how-to articles that HQ writes and publishes, search
them, and send a message to Fishtape support with an optional screenshot. The support request
records which screen the person came from. Help needs a connection; in demo mode it shows how to
reach support by email instead.

## Screens
- `#/help` : categories and articles, with search (a local filter plus server search)
- `#/help/<slug>` : one article, rendered with the app's safe Markdown renderer
- `#/help/contact` : the support form (subject, category, message, screenshot up to 5 MB)

## Server routes/API
- `GET /api/v1/help/articles` : published articles (no bodies), categories and the support address (`server/src/routes/hq-help.js:150`)
- `GET /api/v1/help/articles/:slug` : one published article (`hq-help.js:160`)
- `POST /api/v1/help/search` : search published articles (`hq-help.js:169`)
- `POST /api/v1/support/requests` : file a support request in HQ's Support mailbox and email the person a confirmation (`server/src/routes/mail-webhooks.js:166`). Rate limited: 10 a minute per route, plus per-hour and per-day caps per person (`createSupportLimiter()`, `mail-webhooks.js:34`).
- HQ writes the articles through `/api/hq/help*` (`server/src/routes/hq-help.js:38` to `:136`); see [hq](hq.md).

## Code
- `electrical-app/js/modules/help.js` : the screens
- `electrical-app/js/lib/markdown.js` : safe Markdown renderer
- `server/src/services/hq-help.js` : article and category queries
- `server/src/email/support.js` : support payload, screenshot decoding, confirmation email
- Key functions:
  - `loadIndex()` at `electrical-app/js/modules/help.js:23` fetches the index, cached for 5 minutes
  - the `hashchange` listener at `electrical-app/js/modules/help.js:13` remembers the last non-help page for the support request
  - `index()` at `electrical-app/js/modules/help.js:62`, `article()` at `:111`, `contact()` at `:143`
  - `searchArticles()` at `server/src/services/hq-help.js:55` server-side search
  - `supportPayload()` at `server/src/email/support.js:36` checks and shapes a request

## Data
- No synced collection. Server tables `help_categories` and `help_articles`
  (`server/migrations/0081_help_center.sql`), with starter articles in `0082_help_seed.sql`.
  Support requests are stored as HQ inbound mail (see [email](../email/README.md)).

## Permissions
- Module `perm`: `dashboard` (every role). Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`).
- Plan: `help: 'starter'` (every plan).
- Server: the help and support routes need a company session (`auth: 'tenant'`, no API keys). Only published articles are returned.

## Tests
- Unit: `electrical-app/tests/announcements.test.mjs` (help in every plan, seeded articles render safely).
- E2E: None found.
- Server: `server/test/hq-console.test.js` (articles), `server/test/mail.test.js` and `server/test/mail-unit.test.js` (support requests and the limiter).

## Related docs
- [Email and HQ Mail](../email/README.md)
- Sibling modules: [hq](hq.md), [onboarding](onboarding.md), [settings](settings.md)

## Known gaps / next upgrades
- Help search results do not yet say when a feature is turned off for the company (docs/BACKLOG.md:150).
