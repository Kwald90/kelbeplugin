# Integrations (`integrations`)

Each company connects its own Stripe, Resend or SendGrid, Twilio, Facebook Lead Ads, Anthropic, OpenAI and Google Gemini accounts.

## Purpose
Owners and admins type each provider's keys once; the server stores them encrypted and only ever
returns hints such as `…abcd`. Every card has a connection test, a setup guide and a "set it up
for us" email link, and locked cards name the plan that includes them. The module also exports the
"Pay online" and "Email" actions that invoices and estimates use, so payments go to the company's
own Stripe and email comes from its own address.

## Screens
- `#/integrations` : the QuickBooks row (links to `#/quickbooks`), one card per provider with its status, and the "Ask us to set it up" row. The "Assistants" group links to [Connected apps](connectors.md) (`#/mcp`)
- Provider sheet (opened from a card) : key fields, settings, webhook URL to paste into the provider, Test, Disconnect and the setup guide (`guides/<provider>.md`)
- Exported to other screens: `invoiceOnlineTools()` (Pay online and Email on an invoice), `payLinkBlock()` (pay link on the printed invoice), `emailDocAction()` (Email in the invoice or estimate preview)

## Server routes/API
- `GET /api/v1/integrations` : every card with status and key hints, plus the plan in force (`server/src/routes/v1/integrations.js:114`)
- `PUT /api/v1/integrations/:provider` : save keys (write-only) and settings (`integrations.js:123`)
- `POST /api/v1/integrations/:provider/test` : cheap read-only call to the provider (`integrations.js:174`)
- `DELETE /api/v1/integrations/:provider` : disconnect and delete its keys (`integrations.js:199`)
- `POST /api/v1/integrations/facebook/subscribe` : subscribe the Facebook page to lead events (`integrations.js:213`)
- `GET /api/v1/integrations/available` : which actions (payments, email, sms) work right now (`integrations.js:240`)
- `POST /api/v1/integrations/stripe/pay-link` : lasting pay link and a Checkout page for an invoice (`integrations.js:257`)
- `POST /api/v1/integrations/stripe/membership-subscription` and `/membership-cancel` : service plan billing (`integrations.js:315`, `:358`)
- `POST /api/v1/integrations/email/document` : email an invoice or estimate through the outbox (`integrations.js:394`)
- `GET /api/v1/pay/:tenantId/:token` (and `/done`, `/cancelled`) : the public pay page (`integrations.js:466`, `:492`, `:498`)
- Provider webhooks, each verified with that company's own secret before anything is read
  (`server/src/routes/v1/webhooks.js`): `POST /api/v1/webhooks/stripe/:tenantId` (:43),
  `GET` and `POST /api/v1/webhooks/facebook/:tenantId` (:77, :91), `POST /api/v1/webhooks/twilio/:tenantId` (:144, STOP and START replies).

## Code
- `electrical-app/js/modules/integrations.js` : the screen and the exported invoice actions
- `electrical-app/guides/*.md` : setup guides (stripe, resend, sendgrid, twilio, facebook, anthropic, openai, gemini, quickbooks)
- `server/src/integrations/providers.js` : each provider's keys, settings and plan feature
- `server/src/integrations/{stripe,resend,sendgrid,twilio,facebook,anthropic}.js` : provider calls, tests and signature checks
- `server/src/integrations/jobs.js` : worker handlers `integrations_dispatch`, `integrations_send`, `integrations_housekeeping`, `stripe_fee_fetch`, `stripe_payout_fetch`
- Key functions:
  - `api()` at `electrical-app/js/modules/integrations.js:34` wraps `/api/v1` calls with the CSRF header
  - `available()` at `electrical-app/js/modules/integrations.js:53` cached check of what can be sent
  - `providerSheet()` at `electrical-app/js/modules/integrations.js:152` the connect, test and disconnect sheet
  - `invoiceOnlineTools()` at `electrical-app/js/modules/integrations.js:379` Pay online and Email on an invoice
  - `emailDocument()` at `electrical-app/js/modules/integrations.js:421` runs the send check, then posts
  - `card()` at `server/src/routes/v1/integrations.js:51` builds a card; never includes a secret value
  - `verifyTwilio()` at `server/src/integrations/twilio.js:90`, `verifyStripeEvent()` at `server/src/integrations/stripe.js:119`, `verifyFacebook()` at `server/src/integrations/facebook.js:12` all return false or null when the secret or header is missing

## Data
- No synced collection of its own. Reads `settings.company` and invoices and estimates for the send actions.
- Server tables (migration `server/migrations/0040_integrations.sql`): `integration_settings` (OpenAI and Gemini added in `0192`),
  `integration_events` (webhook ids seen once), `sms_opt_outs`, `pay_links`. Keys live in
  `tenant_secrets` (`0001_platform.sql`), envelope-encrypted (`server/src/services/secrets.js`).

## Permissions
- Module `perm`: `settings`. Switch `integrations` in `electrical-app/js/lib/modules.js` (`core: true`).
- Plan: `integrations: 'pro'`; per provider `payments.online` and `integrations.email` (pro), `integrations.sms` and `integrations.facebook` (business), Anthropic, OpenAI and Gemini use `integrations.ai` (every plan, because they read scanned [supplier invoices](parts.md)); the assistant itself stays on `ai.assistant` (business) (`electrical-app/js/plans.js`).
- Server: the screen routes use `auth: 'admin'` (owner or admin); test calls `assertFeature`. Pay-link and email routes take a session (no API keys) plus `requireFeature`. Webhooks are public but signature-checked.
- Sending runs the exemption check: a Manitoba invoice without RST and without the customer's exemption is refused with 422 `exemption_required` (`integrations.js:83`).

## Tests
- Unit: `electrical-app/tests/markdown.test.mjs` (guide rendering).
- E2E: `electrical-app/tests/e2e/quickbooks.e2e.mjs`, `electrical-app/tests/e2e/get-paid.e2e.mjs`.
- Server: `server/test/integrations.test.js`, `server/test/integrations-unit.test.js`, `server/test/stripe-fees.test.js`, `server/test/exemption-send.test.js`.

## Related docs
- [Getting paid](../office/getting-paid.md), [QuickBooks contract](../integrations/quickbooks.md), [email](../email/README.md), [AI](../ai/README.md), [secrets management](../security/secrets-management.md)
- Sibling modules: [settings](settings.md), [invoices](invoices.md), [memberships](memberships.md), [quickbooks](quickbooks.md), [assistant](assistant.md)

## Known gaps / next upgrades
- Where "Ask us to set this up" requests go (`setup@fishtapehq.com`) is not confirmed (`electrical-app/js/modules/integrations.js:22`, VERIFY).
- Stripe per shop and its webhook events still pending Kelvin; SMS through Twilio later (docs/BACKLOG.md:44).
- Stripe refunds do not sync back; emailed invoices carry a pay link but no PDF (docs/BACKLOG.md:123).
- `docs/architecture/api.md` lacks the integrations, webhooks and pay-link endpoints (docs/BACKLOG.md:128).
- Companies on Stripe that connect QuickBooks must add read permissions and `payout.*` events; a refused read marks the card "error" (docs/BACKLOG.md:178).
