# Set-up checklist (`onboarding`)

The first-week checklist for owners and admins, plus the progress card on the dashboard and the logo picker Settings uses.

## Purpose
A new company's owner or admin works through a list of set-up steps: company details and GST/HST
number, province and code book, logo, rates, price book, inviting the crew, connecting payments
and email, the first job, a plan set, and an optional residential service set-up. Each step ticks
itself off from real data. A step can be skipped and the whole list dismissed for the company.
The dashboard shows a progress card until the list is complete or dismissed.

## Screens
- `#/onboarding` : the checklist, grouped into a journey, with the next step and a "first quote" action
- `#/onboarding?step=<id>` : one step opened in place (ids: `company`, `province`, `logo`, `rates`, `pricebook`, `crew`, `connect`, `job`, `plans`, `resisetup`)
- Dashboard card : `onboardingCard()`, shown by `showFor()` to admins until done or dismissed
- The module is `hidden: true`; it is reached from the dashboard card and Settings, Data, Set-up checklist.

## Server routes/API
None of its own. Progress is stored in `settings.onboarding`, which syncs through /v1/sync (see
[sync](sync.md)). It reads facts only the server knows and caches them in store meta
(`onboarding.server`):
- `GET /api/v1/members` and `GET /api/v1/devices` : member, PIN and shared iPad counts (`server/src/routes/v1/admin.js:57`, `:188`)
- `GET /api/v1/booking` : booking page slug and whether it is live
- `GET /api/v1/integrations/available` : whether payments, email or texts are connected
- `POST /api/v1/members` : the "Invite someone" sheet (`admin.js:63`)

## Code
- `electrical-app/js/modules/onboarding.js` : steps, the screen, the dashboard card and `logoField()`
- Key functions:
  - `collectFacts()` at `electrical-app/js/modules/onboarding.js:23` counts records and reads settings
  - `detectSteps()` at `electrical-app/js/modules/onboarding.js:42` pure; decides done and skipped per step and drops steps for turned-off modules (`STEP_MODULE`, :13)
  - `onboardingJourney()` at `electrical-app/js/modules/onboarding.js:90` orders steps and picks the next one
  - `showFor()` at `electrical-app/js/modules/onboarding.js:126` admins only, not dismissed, not complete
  - `loadServerFacts()` at `electrical-app/js/modules/onboarding.js:132` server-only facts, cached for offline starts
  - `logoField()` at `electrical-app/js/modules/onboarding.js:173` logo picker, downscaled by `downscaleImage()` (:156)
  - `stepContent()` at `electrical-app/js/modules/onboarding.js:262` the inline form or links for each step
  - `inviteSheet()` at `electrical-app/js/modules/onboarding.js:369` invites a member by role

## Data
- Writes `settings.company` (details, province, logo), `settings.codeBook`, `settings.labourRateCents`,
  `settings.markupPct`, `settings.modules` (the residential step turns on `booking`, `getpaid`,
  `memberships`) and `settings.onboarding` (`skipped`, `dismissedAt`).
- Counts `items`, `jobs`, `estimates`, `drawings` (plan sets), `employees`, `serviceMemberships`.
- No server tables of its own.

## Permissions
- Module `perm`: `settings`. Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`); no switch.
- Plan: `onboarding: 'starter'` (every plan).
- Server: writes go through the `settings` rule in `server/src/auth/access.js:405`. Member and device reads need a manager; inviting a member needs owner or admin (`auth: 'admin'`, `admin.js:63`).

## Tests
- Unit: `electrical-app/tests/onboarding-flow.test.mjs`, `electrical-app/tests/modules.test.mjs`, `electrical-app/tests/imports.test.mjs` (onboarding steps).
- E2E: `electrical-app/tests/e2e/onboarding.e2e.mjs`, `electrical-app/tests/e2e/onboarding-flow.e2e.mjs`, `electrical-app/tests/e2e/ux-navigation.e2e.mjs`.
- Server: None found for the checklist itself.

## Related docs
- [Onboard a tenant](../runbooks/onboard-tenant.md), [moving from QuickBooks](../office/quickbooks-import.md), [flow guide](../ux/flow-guide.md)
- Sibling modules: [settings](settings.md), [import](import.md), [integrations](integrations.md), [account](account.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- `onboarding.e2e.mjs` has never run in CI and fails from the security audit-log step onward; get it green and add a headless-Chrome runner (docs/BACKLOG.md:116).
- New quotes start with zero material markup although the rates step stores a company markup (docs/BACKLOG.md:119).
- Sign-up does not seed the company's province and name into settings, so the first steps start from app defaults (docs/BACKLOG.md:139).
- The logo set here is not yet printed on estimates and invoices (docs/BACKLOG.md:134).
