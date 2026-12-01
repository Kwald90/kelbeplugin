# Service requests (`servicerequests`)

The office side of online booking: an inbox of service requests from the public booking page, and the page's setup.

## Purpose
A homeowner fills in the shop's public booking form (hosted link or an iframe on the shop's own site). The server turns each submission into one `leads` record tagged `kind: 'service'` in that shop's company. In this screen the office reads the requests, most urgent first, and either schedules one (the lead goes to Won and the Leads create-job path runs) or declines it (the lead goes to Lost). Booking setup claims the public address, picks which service types and intake fields the form offers, and copies the link and embed snippet. A service request is not a new collection (`electrical-app/js/lib/service-requests.js:1-5`).

## Screens
- `#/servicerequests` : Inbox, grouped by urgency; tap a request for a sheet with call, email, directions, details, Schedule, Edit as a lead and Decline; swipe to schedule, call or decline (servicerequests.js:41-102)
- `#/servicerequests?view=setup` : Booking setup: claim the address, Accept requests on or off, form content, hosted link and iframe snippet (servicerequests.js:103)
- Public page (not in the app): `/api/v1/public/book/<slug>/embed`

## Server routes/API
Office side (`server/src/routes/v1/booking.js`, owner and admin only, plan feature `booking`):
- `GET /api/v1/booking` : this company's slug and whether the page is live (booking.js:16)
- `PUT /api/v1/booking` : claim or change the slug and on/off flag; 409 `slug_taken` if another company has it; audited (booking.js:25)

Public side (`server/src/routes/public-booking.js`, no sign-in):
- `GET /api/v1/public/book/:slug/embed` : the frameable booking page with its own nonce CSP (public-booking.js:44)
- `GET /api/v1/public/book/:slug/config` : service types, fields and confirmation message (public-booking.js:57)
- `POST /api/v1/public/book/:slug` : creates one service lead; rate-limited per IP (20 an hour) and overall (400 an hour), strict body schema, honeypot field `website`; unknown or disabled slugs get a generic 404 (public-booking.js:71)

The inbox itself reads leads through `/api/v1/sync` (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/servicerequests.js` : the screen
- `electrical-app/js/lib/service-requests.js` : service types, urgency, inbox filter and sort (pure)
- `electrical-app/js/lib/booking.js` : booking settings, slug rules, hosted link and embed snippet (pure)
- `server/src/services/booking.js` : slug resolver, lead creation, booking page HTML
- Key functions:
  - `inboxView()` at `electrical-app/js/modules/servicerequests.js:66` : the inbox
  - `requestSheet()` at `electrical-app/js/modules/servicerequests.js:41` : one request
  - `setupView()` at `electrical-app/js/modules/servicerequests.js:103` : booking setup
  - `serviceInbox()` at `electrical-app/js/lib/service-requests.js:67` : open service leads, most urgent first
  - `normalizeBooking()` at `electrical-app/js/lib/booking.js:32` and `embedSnippet()` at `:82`
  - `resolveBookingTenant()` at `server/src/services/booking.js:112` : slug to company, only when enabled
  - `createServiceLead()` at `server/src/services/booking.js:125` : the only write the public POST makes (lead plus audit event)

## Data
- Reads and writes `leads` (kind `service`, serviceType, urgency, contactName, phone, email, serviceAddress, preferredTimes, stage). Schedule and Decline call `setStage()` in `electrical-app/js/modules/leads.js:60`.
- Form content lives in `settings.booking`, saved with `store.saveSettings()` and synced like other settings (servicerequests.js:108-116).
- The slug lives server-side in platform table `booking_pages` (tenant_id, slug, enabled), migration `server/migrations/0181_booking_pages.sql`. It has no RLS by design: it holds only the slug-to-company mapping.

## Permissions
- Module `perm: 'leads'` (owner, admin, office). Group `sales`.
- Switch `booking` (not core, off for new companies) in `electrical-app/js/lib/modules.js`.
- Plan tier `servicerequests: 'pro'` and `booking: 'pro'` (`electrical-app/js/plans.js:52`).
- Server: `/api/v1/booking` uses `auth: 'admin'` (owner and admin only, `server/src/auth/guard.js:169-173`), so an office user can see the inbox but cannot claim the address.

## Tests
- Unit: `service-requests.test.mjs`, `booking.test.mjs`
- E2E: None found
- Server: `booking.test.js`

## Related docs
- [The flow guide](../ux/flow-guide.md), [BACKLOG resi roadmap](../BACKLOG.md) (v0.17.0 booking notes)
- Sibling modules: [leads](leads.md), [jobs](jobs.md), [schedule](schedule.md), [memberships](memberships.md)

## Known gaps / next upgrades
- No bell or email tells the office a request arrived; the public POST writes only the lead and an audit event, so it shows after the next sync (`server/src/services/booking.js:119-121`).
- The public routes check only `booking_pages.enabled`, not the plan feature or the `booking` switch, so a page left enabled keeps taking requests after a downgrade or with the switch off (`server/src/routes/public-booking.js:57-110`, `server/src/services/booking.js:112-117`).
- Deeper dispatch and booking polish remains (docs/BACKLOG.md:53); appointment windows and "on my way" texts are part of service dispatch (docs/releases/gap-analysis-2026-10.md:178-180).
- AI receptionist and after-hours booking are not built (docs/releases/gap-analysis-2026-10.md:239).
