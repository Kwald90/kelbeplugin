# Notifications (`notifications`)

The bell in the rail, the `#/notifications` page, the server's per-person notification store, and the optional daily email digest.

## Purpose
Each person gets one list of what needs them: card payments, Facebook leads, AI suggestions,
QuickBooks problems, work plans, material requests, billing and holdback reminders, and more.
Two sources are merged: rows the server writes with `notify()`, and items the device works out
from synced records (jobs I'm on, time to approve, expiring permits, licences and certifications).
A person can turn on a morning email of what they have not read. There is no push notification
(APNs, FCM or Web Push) today; see Known gaps.

## Screens
- Bell at the top of the rail, and in the title bar of Today and the dashboard on phones (`notifyNavButton()`) : unread count in red (99+ cap) and a sheet with the 20 newest items (`notifyBell()`, `openPanel()`)
- Unread ones are also listed under "Needs you" at the top of [Today](today.md) and the [dashboard](dashboard.md) (`electrical-app/js/lib/needs-you-ui.js`). `KIND_TONE` in `lib/notify.js` says which kinds are red.
- `#/notifications` : All or Unread, grouped New and Earlier, "Mark all read", and the "Daily summary email" switch
- `#/notifications?filter=unread` : opens on Unread
- The module is `hidden: true`; the bell is the way in. Items whose link points at a turned-off module are left out.

## Server routes/API
In `server/src/routes/v1/notifications.js`, sessions only (API keys have no bell):
- `GET /api/v1/notifications` : your notifications, newest first, with the unread count; `status`, `limit` (max 100), `cursor` (:28)
- `PATCH /api/v1/notifications` : mark read or unread by `ids` (max 200) or `all` (:59)
- `GET /api/v1/notifications/prefs` : your digest setting and last digest time (:82)
- `PUT /api/v1/notifications/prefs` : turn the digest on or off; audited as `notifications.digest` (:87)

Server side writers. `notify(tx, { userId | employeeId | role | perm, kind, title, body?, link?, ref? })`
in `server/src/services/notify.js:26` inserts one row per active member it targets, inside the
caller's transaction, with `ref` making it once-only per person. It never throws. Callers:
`server/src/integrations/payments.js:163` (payment), `server/src/integrations/leads.js:54` (lead),
`server/src/ai/background.js:256` (ai_suggestion), `server/src/services/workplan-events.js` (workplan),
`server/src/services/materials.js:93`, `server/src/services/period-lock.js:98`,
`server/src/services/receivables.js` (prompt_payment, gst_due, billing_cutoff, closeout_due, holdback_due),
`server/src/services/tickets.js`, `server/src/services/write-guards.js`, `server/src/routes/v1/closing.js:264`,
and `server/src/qbo/*` (quickbooks).

Worker jobs (`server/src/worker.js`): hourly housekeeping calls `scheduleNotificationDigest()`
(`notifications.js:108`), which queues one `notifications_digest` job a day at 13:00 UTC. The
handler (`createNotificationHandlers()`, `:150`) runs `runNotificationDigest()` (`:118`): for each
person with the digest on, it emails up to 50 unread, not-yet-emailed titles from the last 7 days
through the platform email outbox, marks them `emailed_at`, then queues the next day.

Push: none. A search of `server/src`, `mobile/` and `electrical-app/js` finds no APNs, FCM, Web
Push or VAPID code, and `mobile/package.json` has no push plugin.

## Code
- `electrical-app/js/modules/notifications.js` : bell, panel, page, polling and read state
- `electrical-app/js/lib/notify.js` : pure: derived items, merge, unread count, labels and icons
- `server/src/services/notify.js` : `notify()` and `MANAGER_ROLES`
- `server/src/routes/v1/notifications.js` : the routes and the digest
- Key functions:
  - `deriveNotifications()` at `electrical-app/js/lib/notify.js:42` jobs I'm on, time to approve, expiring items, extra sources
  - `mergeNotifications()` at `electrical-app/js/lib/notify.js:90` one list, newest first
  - `addNotificationSource()` at `electrical-app/js/lib/notify.js:16` hook for announcements
  - `items()` at `electrical-app/js/modules/notifications.js:30` merged list, filtered by module switches
  - `refresh()` at `electrical-app/js/modules/notifications.js:41` fetches the server list; polled every 60 s while visible (`start()`, :81)
  - `markRead()` at `electrical-app/js/modules/notifications.js:58` server ids by PATCH, derived keys in store meta
  - `notify()` at `server/src/services/notify.js:26` the server writer
  - `runNotificationDigest()` at `server/src/routes/v1/notifications.js:118` the daily email

## Data
- Device-derived items read `jobs`, `timeEntries`, `permits`, `certifications`, `employees`; their read keys are kept in store meta `notify.read` (pruned, max 500).
- Server tables (`server/migrations/0090_notifications.sql`): `notifications` (`kind`, `title`,
  `body`, `link`, `ref`, `read_at`, `emailed_at`; unique per person and `ref`) and
  `notification_prefs` (`digest`, `last_digest_at`). RLS limits every read and change to the person and company on the transaction.
- `settings.notifications` is a different thing: customer ETA and review emails (see [settings](settings.md)).

## Permissions
- Module `perm`: `dashboard` (every role). Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`).
- Plan: `notifications: 'starter'` (every plan).
- Who gets a server row is decided by the caller's target: a role, a permission key (resolved through `server/src/auth/permissions.js`), a user or an employee. Derived items check `time-approve`, `compliance` and `employees` on the device.

## Tests
- Unit: `electrical-app/tests/imports.test.mjs` (derive, merge, unread, sources, prune).
- E2E: `electrical-app/tests/e2e/modules.e2e.mjs` (bell hides turned-off modules), `electrical-app/tests/e2e/onboarding.e2e.mjs`.
- Server: `server/test/notifications.test.js` (targets and ref, own rows only, RLS, API keys refused, paging, Stripe payment, digest, work plans).

## Related docs
- [Email](../email/README.md), [mobile app](../mobile/README.md), [getting paid](../office/getting-paid.md), [prompt payment](../office/prompt-payment.md), [period lock](../office/period-lock.md)
- Sibling modules: [workplan](workplan.md), [materials](materials.md), [assistant](assistant.md), [quickbooks](quickbooks.md), [settings](settings.md)

## Known gaps / next upgrades
- No push notifications on iOS; crews miss work plans and approvals without them (docs/releases/gap-analysis-2026-10.md:209). The gap note says the workplan `notify()` is only a hook (:210); it now writes bell rows (`server/src/services/workplan-events.js`), but nothing is pushed to a phone.
- Jobs assigned, time to approve and expiring items are worked out on each device, so the daily email does not include them; move them server-side (docs/BACKLOG.md:136).
- Who in the office gets the material-request bell (owner, admin, office today) and whether foremen should is undecided (docs/BACKLOG.md:151).
