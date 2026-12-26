# Customer activity (`activity`)

Who uses the app, what they do in it step by step, and where they get stuck, so Fishtape can help.

## Purpose
The audit log says what was changed. It can't say which screens somebody looked at, what they never found, or
where they gave up. This does. It is for Fishtape support, in HQ; companies do not see each other's or their own.

## Screens
- HQ `#/activity` : everybody seen in the period (today, 7, 30 or 90 days), with visits, time in the app, screens, saves
  and how often they got stuck; then the places people get stuck over all companies. Search by person or company.
- HQ `#/activity/<company>/<person>` : their sticking points, every visit step by step, the screens they used, and the
  screens they could open but never did. Also reached from a member's name on the company page.
- App: a notice on top of every screen until the person picks **OK** or **Turn it off**, and *Help from Fishtape*
  (On / Off) in Account.

Signs of being stuck: an error message; a fault in the app; a screen they are not allowed to open (role, plan, or
turned off by the company); the same spot tapped 4 times in 1.5 seconds; a search that finds nothing; the same screen
opened 4 times in 3 minutes with nothing saved; 5 minutes on a screen with nothing pressed or saved; a wrong password
or two-step code. The numbers are in `visitReport` (`electrical-app/js/lib/usage.js`).

Visits from before this existed, on an old copy of the app, or by someone who turned it off are put together from the
audit log and say "saves only".

## Server routes/API
- `POST /api/v1/usage` (`server/src/routes/usage.js`) : a batch from the app. Signed-in people only: no API keys, nothing
  kept for a crew PIN or for someone who turned it off. 120 a minute, 128 KB, unknown fields refused.
- `GET /api/hq/usage?days=` and `GET /api/hq/usage/:tenantId/:userId?days=` (`server/src/routes/hq-usage.js`) : HQ staff with
  two-step sign-in. Opening one person writes `hq.usage_view` to that company's audit log.
- `PATCH /api/v1/me/prefs {usage: 'on'|'off'}` : the choice. Off deletes everything kept about the person.

## Code
- `electrical-app/js/lib/usage.js` : screen names, what is taken out of labels and messages, and the telling of a visit.
  Pure; the app, the API and HQ all use it.
- `electrical-app/js/lib/usage-log.js` : listens in the app, sends every 20 seconds and on leaving, shows the notice.
- `electrical-app/js/app.js` : starts it after sign-in and tells it about screens opened and refused.
- `server/src/services/usage.js`, `hq/js/pages/activity.js`.

## Data
`usage_visits` and `usage_events` (`server/migrations/0196_usage.sql`). Kept 90 days (`usage_cleanup()` in the daily
`purge_expired` job) and deleted with the person or the company.

What is never kept: anything typed, a record's name or number, an amount, a file name, an email address. A screen is
kept without the record ("jobs, one record"). Button labels and error messages lose every word with a digit, everything
in quotes, and names. The app cleans before sending and the API cleans again. Nothing is recorded before the notice has
been on screen.

## Permissions
The app's database role can add (`usage_add`) and forget one person (`usage_forget`); it cannot read. HQ can read.

## Tests
`electrical-app/tests/usage.test.mjs`, `server/test/usage.test.js`, and the `activity` part of
`electrical-app/tests/e2e/parts.e2e.mjs` (the notice, dead ends, HQ on a desktop, phone and in the dark, turning it off).

## Known gaps / next upgrades
- A name in a button label that starts a sentence and is followed by plain words can get through the cleaning.
- The published privacy notice has to say this ([draft](../legal/privacy-notice.md)), and the App Store privacy answers have
  to list product interaction and crash data, linked to the person ([mobile](../mobile/privacy-manifest.md)).
- No alert yet when somebody gets stuck; HQ has to be opened.
