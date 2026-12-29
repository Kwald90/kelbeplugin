# Dashboard (`dashboard`)

The office home: today at a glance, what needs attention across every module, quick actions and the business in numbers.

## Purpose
Owners, admins, office staff and foremen open the app here. "Needs you" is first (blocked tasks, overdue invoices, due follow-ups and other ranked actions, plus unread notifications), marked and counted in red. Below: one status card with your clock and a one-line read on the day, Working on (the focused job), quick actions, the business in rows (pipeline, jobs in progress, money owed, unbilled T&M, ready to bill, price variances, who is on the clock), today's crew board, work-plan tiles, recent drawings and recent activity. New quote (or New lead) is the one big action in the action bar. Electricians and apprentices, and compact screens, are sent to [Today](today.md) instead when it is available (`electrical-app/js/app.js:164-175`).

## Screens
- `#/dashboard` : the only route; sections for switched-off modules or missing permissions are left out (`dashboardRouteAllowed()`, `electrical-app/js/lib/dashboard-actions.js:6`)

## Server routes/API
None of its own: everything it shows comes from records synced through `/api/v1/sync` (see [sync](sync.md)). On open it may run the follow-up sequence queue on the device (`processSequences()`, dashboard.js:59) and lazy-load `lib/costing.js` for price variances (dashboard.js:55-56).

## Code
- `electrical-app/js/modules/dashboard.js` : the screen
- `electrical-app/js/lib/dashboard-actions.js` : ranked "next actions" from existing records, read-only
- `electrical-app/js/lib/wheel.js`, `lib/wheel-editor.js` : quick actions and their editor (scope `home`)
- Key functions:
  - `render()` at `electrical-app/js/modules/dashboard.js:48` with `draw()` at `:65` : builds the page
  - `varianceCount()` at `electrical-app/js/modules/dashboard.js:26` : bills priced above the PO or price book and not acknowledged (uses `priceVariances()` at `electrical-app/js/lib/costing.js:470`)
  - `attentionItems()` in `electrical-app/js/lib/attention.js` : licence, permit and certification expiry, time to approve, inspections in the next 7 days, lead follow-ups, low stock, late tools, missing province or GST/HST number, queued outbox messages, material requests to order; `needsYou()` merges in unread notifications without listing anything twice
  - `needsYouSection()` in `electrical-app/js/lib/needs-you-ui.js` : draws them, here and on [Today](today.md)
  - `dashboardActions()` at `electrical-app/js/lib/dashboard-actions.js:13` : blocked tasks, overdue invoices, accepted quotes with no job or not yet scheduled, and unbilled T&M as ranked rows
  - `workplanTiles()` at `electrical-app/js/modules/workplan.js:1220` and `weekHoursTile()` from `electrical-app/js/modules/time.js` : crew progress and hours tiles
  - `onboardingCard()` from `electrical-app/js/modules/onboarding.js` : setup steps for new companies (dashboard.js:267)

## Data
Read-only. Reads `jobs`, `employees`, `leads`, `invoices`, `payments`, `timeEntries`, `schedule`, `certifications`, `inspections`, `items`, `estimates`, `workTasks` (without photos), `drawings` (without heavy fields), `auditLog`, `purchaseOrders`, `bills`, `materialRequests`, `outbox` and settings. Quick-action order and usage are kept per user (`lib/wheel.js`, `lib/usage-rank.js`).

## Permissions
- Module `perm: 'dashboard'` (every role). Group `home`.
- In `ALWAYS_ON` in `electrical-app/js/lib/modules.js`: no switch turns it off.
- Plan tier `dashboard: 'starter'` (`electrical-app/js/plans.js:46`).
- Money rows need `invoices` and money visibility (dashboard.js:55); material-request alerts need a manager (dashboard.js:185); the activity list needs access to `#/security`; work-plan tiles need `kpis` (dashboard.js:233).
- Server: no own checks; each collection's read rules in `server/src/collections.js` decide what reaches the device.

## Tests
- Unit: `dashboard-actions.test.mjs`, `attention.test.mjs`
- E2E: `ux-navigation.e2e.mjs`, `modules.e2e.mjs`, `onboarding.e2e.mjs`, `location.e2e.mjs`, `workplan.e2e.mjs`
- Server: None found

## Related docs
- [Getting paid](../office/getting-paid.md) (ready to bill), [job costing](../office/job-costing.md) (price variances), [the flow guide](../ux/flow-guide.md)
- Sibling modules: [today](today.md), [jobs](jobs.md), [schedule](schedule.md), [workplan](workplan.md), [materials](materials.md)

## Known gaps / next upgrades
- Alerts (licence and certification expiry, jobs assigned, time to approve) are worked out on each device, so the daily email does not include them; move them server-side with `notify()` (docs/BACKLOG.md:136).
- Due follow-up sequence steps are only queued when someone opens the dashboard or Sequences (dashboard.js:59; docs/BACKLOG.md:120).
- `onboarding.e2e.mjs` has known failures from the security-log step onward and is not run in CI (docs/BACKLOG.md:116).
