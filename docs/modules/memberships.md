# Service plans (`memberships`)

Recurring service plans the shop sells to homeowners, tracked by hand or billed through the company's own Stripe.

## Purpose
The office sells plans such as an annual electrical safety plan, priority service or a member discount. Each plan has a customer, a cadence (monthly or yearly), a price, a status and a renewal date. Without Stripe the plan is a manual record: the office marks it renewed. When the company has connected its own Stripe in Integrations, a plan can be put on a Stripe subscription; the server creates or cancels it, and the company's Stripe webhook keeps the plan's status in step. It is the recurring-billing cousin of [service agreements](service.md).

## Screens
- `#/memberships?tab=plans` : plans grouped by status (active, pending, paused, cancelled), sorted by renewal date, with search; New plan in the action bar
- `#/memberships?tab=renewals` : plans coming up for renewal, with a renewal sheet (Mark renewed for manual plans)
- Stripe Checkout returns to `#/memberships?billing=done` or `?billing=cancelled` (`server/src/routes/v1/integrations.js:346`); the screen does not read the `billing` parameter.
(Routes from the header of `electrical-app/js/modules/memberships.js:1-4`.)

## Server routes/API
Records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic `/api/v1/serviceMemberships` record routes. Stripe billing has its own routes in `server/src/routes/v1/integrations.js` (signed-in sessions only, plan feature `memberships`, needs write on `clients`):
- `POST /api/v1/integrations/stripe/membership-subscription` : creates a Stripe Checkout page in subscription mode for the plan and returns `checkoutUrl`; refuses a plan with no customer, a price under $0.50, or one already billing (integrations.js:315)
- `POST /api/v1/integrations/stripe/membership-cancel` : cancels the subscription; the plan stays, marked cancelled (integrations.js:358)
- `POST /api/v1/webhooks/stripe/:tenantId` : the company's existing Stripe webhook, signature checked with `verifyStripeEvent()` and de-duplicated, then `applyMembershipEvent()` (`server/src/routes/v1/webhooks.js:43-66`)
- Events mirrored onto the plan: subscription-mode `checkout.session.completed` and `async_payment_succeeded`, `customer.subscription.updated|deleted|paused|resumed`, `invoice.paid|payment_succeeded|payment_failed` (`server/src/integrations/memberships.js:54-117`).

## Code
- `electrical-app/js/modules/memberships.js` : the screen
- `electrical-app/js/lib/memberships.js` : cadences, statuses, renewal dates, proration and perk maths (pure)
- `server/src/integrations/memberships.js` : Stripe event to plan status
- Key functions:
  - `plansTab()` at `electrical-app/js/modules/memberships.js:76` and `renewalsTab()` at `:227` : the two tabs
  - `editMembership()` at `electrical-app/js/modules/memberships.js:103` : new and edit plan sheet
  - `startBilling()` at `electrical-app/js/modules/memberships.js:177` and `cancelBilling()` at `:190` : call the Stripe routes
  - `markRenewed()` at `electrical-app/js/modules/memberships.js:202` : manual renewal
  - `renewPatch()` at `electrical-app/js/lib/memberships.js:60` and `isDueForRenewal()` at `:69`
  - `membershipStatusFor()` at `server/src/integrations/memberships.js:18` : Stripe status to plan status (past_due and unpaid stay active)
  - `applyMembershipEvent()` at `server/src/integrations/memberships.js:54`

## Data
- Writes `serviceMemberships` (clientId, planName, cadence, priceCents, discountPct, perks, status pending, active, paused or cancelled, startDate, renewalDate, pausedAt, cancelledAt, stripeSubscriptionId, stripeCustomerId, billingStatus, lastPaymentAt, notes). Table `service_memberships` (`server/migrations/0182_service_memberships.sql`), with a generated `stripe_subscription_id` column so the webhook can find the plan.
- The webhook and the cancel route write raw UPDATEs; the record trigger bumps version and change sequence, so the change syncs to devices.
- Reads `clients`. Stripe availability comes from `GET /api/v1/integrations/available` (`available()` in `electrical-app/js/modules/integrations.js:53`).

## Permissions
- Module `perm: 'clients'` (owner, admin, office).
- Switch `memberships` (not core) in `electrical-app/js/lib/modules.js`; it owns the `serviceMemberships` collection.
- Plan tier `memberships: 'pro'` (`electrical-app/js/plans.js:57`).
- Server: collection read and write need `clients` (`server/src/collections.js:267-269`); the Stripe routes refuse API keys (`apiKey: false`) and check `canWrite(p, 'clients')`.

## Tests
- Unit: `memberships.test.mjs`
- E2E: None found
- Server: None found for the membership routes or `applyMembershipEvent()`

## Related docs
- Sibling modules: [service](service.md), [integrations](integrations.md), [clients](clients.md), [servicerequests](servicerequests.md)
- [BACKLOG](../BACKLOG.md) (v0.17.0 notes on memberships)

## Known gaps / next upgrades
- Pending Kelvin: Stripe per shop and the webhook events to add; GST/HST on memberships is not decided, so plans are priced all-in with no tax (docs/BACKLOG.md:44-46).
- The member discount (`discountPct`) is stored but no other screen reads it, so estimates and invoices do not apply member pricing (grep of `electrical-app/js`; member pricing is in docs/releases/gap-analysis-2026-10.md:175).
- No server tests cover the Stripe membership routes or the webhook mapping.
- The `?billing=done|cancelled` return from Stripe Checkout shows no message (memberships.js reads only `tab`, line 49).
