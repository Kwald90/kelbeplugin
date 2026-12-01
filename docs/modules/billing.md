# Billing (`billing`)

The company's own Fishtape subscription: plan, trial, seats, price, Stripe Checkout and the Stripe customer portal.

## Purpose
Owners and admins see which plan the company is on, how many trial days are left, how many users
it has and what it costs. They subscribe or change plan through Stripe Checkout, manage cards and
invoices in the Stripe customer portal, and bill extra seats. This is Fishtape's own Stripe
account, separate from the company's Stripe in [integrations](integrations.md). The module also
exports `FEATURE_LABELS`, which the public pricing page uses.

## Screens
- `#/billing` : status card (plan, trial, grace), plan rows, seats and the portal button
- `#/billing?plan=<id>` : opens that plan's sheet (the upgrade card links here)
- `#/billing?checkout=done` and `?checkout=cancelled` : return pages from Stripe Checkout
- "Let's talk" sheet : the Enterprise contact form
- Signed out or in demo: a "Sign in to manage billing" prompt

## Server routes/API
In `server/src/routes/hq-billing.js`:
- `GET /api/v1/billing` : plan, trial, seats and price, owner or admin (:25)
- `POST /api/v1/billing/checkout` : start Checkout, or change the plan of a live subscription (:27)
- `POST /api/v1/billing/portal` : open the Stripe customer portal (:43)
- `POST /api/v1/billing/seats/sync` : bill the extra users the company has now (:49)
- `POST /api/v1/webhooks/platform-stripe` : Stripe events for Fishtape subscriptions, `Stripe-Signature` verified; sets plan and status (:62). Sign-up events go to `server/src/services/signup.js`.
- `POST /api/v1/public/enterprise-leads` : the "Let's talk" form (`server/src/routes/hq-leads.js:52`)

## Code
- `electrical-app/js/modules/billing.js` : the screen, `FEATURE_LABELS`, `featuresAddedBy()`
- `electrical-app/js/plans.js` : tiers, prices, seats, `FEATURE_PLAN`, `hasFeature()`
- `electrical-app/js/lib/trial.js` : trial days left
- `server/src/services/billing.js` : Stripe catalog, Checkout, portal, seats, webhook handling
- `server/src/services/entitlements.js` : plan in force (trial, grace), feature checks
- `server/src/services/signup.js` : self-serve sign-up with a deposit, shares the platform webhook
- Key functions:
  - `choose()` at `electrical-app/js/modules/billing.js:165` posts to checkout and opens the Stripe page
  - `summary()` at `server/src/services/billing.js:147` what `GET /api/v1/billing` returns
  - `checkout()` at `server/src/services/billing.js:199` Checkout session or plan change
  - `verifyEvent()` at `server/src/services/billing.js:274` Stripe signature check
  - `handleEvent()` at `server/src/services/billing.js:364` applies subscription events to the company
  - `effectivePlan()` at `server/src/services/entitlements.js:16` trial and grace rules

## Data
- No synced collection. Plan and Stripe ids live on the `tenants` row (`plan`, `plan_overrides`,
  `trial_ends_at`, `grace_ends_at`, `billing_status`, `stripe_customer_id`,
  `stripe_subscription_id`; `server/migrations/0020_hq_tenants_billing.sql`), with
  `billing_events`. Sign-ups: `signups` (`0023_signups.sql`).
- Billing actions are written to the company's audit log (`billing.checkout_started`, `billing.plan_change`, `billing.portal_opened`, `billing.seats_synced`).

## Permissions
- Module `perm`: `settings`. Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`); no switch.
- Plan: `billing: 'starter'` (every plan).
- Server: `/api/v1/billing*` use `auth: 'admin'` (owner or admin). The webhook is public and signature-checked.

## Tests
- Unit: `electrical-app/tests/plans.test.mjs`, `electrical-app/tests/site-pages.test.mjs`, `electrical-app/tests/trial.test.mjs`.
- E2E: None found.
- Server: `server/test/billing.test.js`, `server/test/entitlements.test.js`, `server/test/signup.test.js`.

## Related docs
- [Mobile app](../mobile/README.md) (App Store and in-app purchase options)
- [Onboard a tenant](../runbooks/onboard-tenant.md), [rotate secrets](../runbooks/rotate-secrets.md)
- Sibling modules: [account](account.md), [integrations](integrations.md), [settings](settings.md), [hq](hq.md)

## Known gaps / next upgrades
- Selling plans through Stripe inside the iOS app risks App Store rejection (guideline 3.1); a decision is pending (docs/BACKLOG.md:85).
- GST/HST on Fishtape subscriptions (Stripe Tax or another way) is undecided (docs/BACKLOG.md:87).
- Which company sells Fishtape, its GST/HST registration and bookkeeping (docs/BACKLOG.md:101).
- Self-serve sign-up: deposit refund on cancel, abandoned sign-up emails, creating the deposit price and adding webhook events (docs/BACKLOG.md:84).
