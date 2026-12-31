# HQ console (`hq`)

Fishtape's own staff console: companies, users, billing, mail, compliance, health and platform keys.

## Purpose
HQ is the admin site Fishtape staff use to run the platform. It is a separate single-page app in `hq/`, served on its own host in production (`hq.fishtapehq.com`, `deploy/production/nginx/fishtape.conf:5`) and under `/hq/` on staging and local. Its API lives under `/api/hq/*` and uses the `fishtape_hq` database role, which bypasses row-level security. Every read of a company's own data is audited into that company's chain, and every HQ change is audited (`server/src/routes/hq.js:1-3`). It is not a PWA module and has no plan tier.

## Screens
Hash router in `hq/js/app.js:50`; pages are listed in `PAGES` at `hq/js/app.js:10` and each is `hq/js/pages/<id>.js`.
- `#/overview` : companies, users, MRR, trials, incidents and health at a glance
- `#/tenants`, `#/tenants/<id>` : company list and detail (members, plan, status, export, delete, support access, QuickBooks pause/release)
- `#/health` : developer health (this API process, other environments)
- `#/compliance` : controls, access review, incidents, vendors, policies
- `#/billing` : Fishtape subscriptions, plan mix, failed payments
- `#/leads` : Enterprise sales pipeline
- `#/mail` : HQ Mail inbox (helpers in `hq/js/mail/`)
- `#/promotions` : promotions and HQ media
- `#/flags` : feature flags
- `#/rules` : platform rows of the rules table
- `#/finance`, `#/invoices` : Stripe revenue summary and invoice actions
- `#/activity`, `#/activity/<company>/<person>` : who uses the app and where they get stuck; see [activity](activity.md)
- `#/users` : every account across companies; `#/audit` : audit log search and chain checks
- `#/announcements`, `#/status-notices`, `#/help` : What's new banners, status page notices, help center
- `#/developer`, `#/ai` : API usage, webhooks, QuickBooks budget, migrations; AI spend and caps
- `#/platform-keys` : Fishtape's own provider keys; `#/marketing` : pieces and trial campaigns; `#/settings` : platform settings
Unknown ids fall back to Overview (`hq/js/app.js:54`).

## Server routes/API
All route files are registered in `server/src/app.js:235-292` with no prefix; paths are absolute. In `FISHTAPE_API_MODE=hq` the tenant data routes are not registered at all (`server/src/app.js:231-246`, `server/src/config.js:47`).
- `routes/hq.js` (`/api/hq/me`, `/overview`, `/flags`, `/restore-tests`, `/activity`, audit verify) : who am I, overview, feature flags, restore-test results, HQ activity, audit chain checks (hq.js:25-201)
- `routes/hq-tenants.js` (`/api/hq/tenants*`, `/api/hq/support-access/:grantId`) : list, search, create, members, status, plan, seat sync, export, two-step delete and restore, QuickBooks pause/release, time-boxed read-only support access (hq-tenants.js:45-368)
- `routes/hq-users.js` (`/api/hq/users*`, `/api/hq/audit/*`) : users, unlock, revoke sessions, force reset, audit search, verify all chains (hq-users.js:58-189)
- `routes/hq-billing.js` (`/api/v1/billing*`, `/api/hq/billing`) : a company owner's plan, Checkout, portal, seat sync; HQ subscription view (hq-billing.js:25-75)
- `routes/hq-finance.js` (`/api/hq/finance*`, `/api/hq/invoices*`) : cached Stripe summary, refresh, CSV export, invoice resend, uncollectible, credit note, refund (hq-finance.js:35-103)
- `routes/hq-compliance.js` (`/api/hq/compliance/*`) : controls, access review, incidents, vendors, policy acknowledgements (hq-compliance.js:44-253)
- `routes/hq-leads.js` (`/api/v1/public/enterprise-leads`, `/api/hq/leads*`) : public rate-limited lead form and the HQ pipeline (hq-leads.js:52-130)
- `routes/hq-mail.js` (`/api/hq/mail/*`) : HQ Mail inbox, drafts, send, mailboxes, settings (hq-mail.js:90-590); see [email](email.md)
- `routes/hq-platform-keys.js` (`/api/hq/platform-keys*`) : list, set, remove platform keys (hq-platform-keys.js:17-37)
- `routes/hq-settings.js` (`/api/hq/settings*`, `/api/v1/legal*`) : platform settings, Stripe and email checks, legal versions and acceptance (hq-settings.js:29-107)
- `routes/hq-health.js` (`GET /api/hq/dev-health`) : process health and in-process metrics (hq-health.js:18)
- `routes/hq-developer.js` (`/api/hq/developer*`, `/api/hq/openapi.json`) : environment, migrations, errors, API usage, webhook deliveries, QuickBooks budget (hq-developer.js:75-164)
- `routes/hq-ai.js` (`/api/hq/ai*`) : AI spend per company and per-company cap edits (hq-ai.js:105-164)
- `routes/hq-rules.js` (`/api/hq/rules`) : platform rules table values (hq-rules.js:126-181)
- `routes/hq-marketing.js` (`/api/hq/marketing*`) : marketing pieces and trial campaigns (hq-marketing.js:26-144)
- `routes/hq-announcements.js` (`/api/hq/announcements*`, `/api/v1/announcements*`) : banners, plus the app-side read and dismiss (hq-announcements.js:70-166)
- `routes/hq-help.js` (`/api/hq/help*`, `/api/v1/help/*`) : help articles and categories, plus published reads for the app (hq-help.js:38-169)
- `routes/hq-status.js` (`/api/hq/status-*`, `/api/v1/public/status*`) : status notices and settings, public status page and subscriptions (hq-status.js:63-331)
- `routes/promotions.js` (`/api/hq/promotions*`, `/api/hq/media*`, `/api/v1/public/promotions/active`) : promotions and media (promotions.js:42-220)

## Code
- `hq/index.html`, `hq/js/app.js` : boot, sign-in gate, rail, router; `hq/js/api.js` : fetch client (sends `X-Fishtape: 1` on writes)
- `hq/js/signin.js` : password then TOTP sign-in; `hq/sw.js` : keeps the app's offline worker away from `/hq/`
- `server/src/services/hq-common.js` : settings, `requireHqAdmin`, `hqAudit`; `hq-tenants.js`, `hq-finance.js`, `hq-health.js`, `hq-metrics.js`, `hq-settings.js`, `hq-compliance.js`, `hq-help.js`, `hq-jobs.js` (worker jobs), `hq-yaml.js` (reads `compliance/controls.yaml`)
- `gate()` at `hq/js/app.js:112` : calls `/api/hq/me`; maps `mfa_required`, `mfa_enrolment_required`, `forbidden` to sign-in steps
- `showSignIn()` at `hq/js/signin.js:9` : sign-in card, same auth endpoints as the app
- `requireHqAdmin()` at `server/src/services/hq-common.js:75` : only `hq_admin` may change things
- `services/members.js` : add, change and remove a company's people. Shared by the app's Team screen (`routes/v1/admin.js`) and HQ, so both keep an active owner and sign out whoever leaves
- `hqAudit()` at `server/src/services/hq-common.js:86` : platform chain, or the company's chain when about one
- `setPlatformSecret()` at `server/src/services/platform-secrets.js:59` : envelope-seals a key with its name as associated data
- `listPlatformSecrets()` at `server/src/services/platform-secrets.js:83` : set or not, hint, env fallback; never the value
- `overlayPlatformSecrets()` at `server/src/services/platform-secrets.js:122` : DB values override env; called at boot in `server/src/index.js:29` and `server/src/worker.js:51`, and per email batch in `server/src/services/platform-email.js:126`

## Data
- Platform tables, not synced collections. Migrations: `0020_hq_tenants_billing.sql`, `0021_hq_compliance.sql`, `0022_hq_leads.sql`, `0026_hq_media.sql`, `0070_mail.sql`, `0080_hq_console.sql`, `0160_r1_platform.sql`, `0163_platform_secrets.sql`.
- Platform keys live in `platform_secrets` (name, `value_enc`, hint, updated_by). Known keys and the env var each overrides are in `PLATFORM_SECRETS` (`platform-secrets.js:21`): email provider and From, SendGrid API key, event and inbound keys, Resend API key, Stripe secret and webhook secret, Gemini API key. Company keys are separate (`tenant_secrets`).

## Permissions
- Every HQ route uses `config.auth: 'hq'`. The guard requires a live session that passed MFA, a `platform_role`, MFA enrolled, and not a crew session (`server/src/auth/guard.js:179-183`).
- Two platform roles: `hq_staff` looks and supports; `hq_admin` changes things (`requireHqAdmin`, `hq-common.js:75`). The page gets `isAdmin` from `me.role === 'hq_admin'` (`hq/js/app.js:68`); the server check is the one that counts.
- Members (`POST|PATCH|DELETE /api/hq/tenants/:id/members[/:memberId]`) : HQ admin only, written to the company's own log as `hq.member_add`, `hq.member_change`, `hq.member_remove`. The last active owner can't be lowered, turned off or removed: make the new owner first. HQ staff accounts can be lowered or removed here, never added or raised; staff look inside a company through support access.
- Platform key writes are HQ admin only and audited; the value is never logged or returned (`hq-platform-keys.js:21-49`).

## Tests
- Unit: None found in `electrical-app/tests/`. E2E: None found.
- Server: `hq.test.js`, `hq-unit.test.js`, `hq-console.test.js`, `hq-console-unit.test.js`, `hq-qbo.test.js`, `hq-rules.test.js`, `cli-hq-admin.test.js`, `platform-keys.test.js`, `platform-email.test.js`.

## Related docs
- [Email](../email/README.md) (HQ Mail), [status page runbook](../runbooks/status-page.md), [onboard tenant](../runbooks/onboard-tenant.md), [offboard tenant](../runbooks/offboard-tenant.md), [rotate secrets](../runbooks/rotate-secrets.md), [secrets management](../security/secrets-management.md), [environments](../architecture/environments.md)
- Sibling areas: [auth](auth.md), [email](email.md), [deploy](deploy.md)

## Known gaps / next upgrades
- Server hardening list still names "HQ-only mode for `hq-api`" (docs/BACKLOG.md:127). The code now has `FISHTAPE_API_MODE=hq` (`server/src/app.js:231`); the backlog line looks partly out of date.
- Production nginx should serve the status page on `status.`; today it returns the status JSON (docs/BACKLOG.md:137).
- An external uptime monitor; the status page on the same box goes down with it (docs/BACKLOG.md:105).
- No TODO/FIXME/VERIFY comments found in the HQ code.
