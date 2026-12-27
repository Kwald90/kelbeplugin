# Settings (`settings`)

The company's settings screen: a searchable list of grouped rows that open one screen per topic.

## Purpose
Owners and admins set up the company here: company details and logo, sales tax, rates and
defaults, document numbering, module switches, the sales pipeline, customer messages, the code
book and units, and field defaults for drawings and panel schedules. It also holds per-person and
per-device choices (appearance, the + wheel, drawing gestures) and the data and backup tools.
Rows in the Connections group link out to other screens (Integrations, QuickBooks, Import,
Developer).

## Screens
- `#/settings` : grouped list of every settings screen, with a search box that matches titles and keywords (`settings.js:753`)
- `#/settings/company` : company name, phone, email, website, address, province, licence, GST/HST and PST/RST numbers, logo
- `#/settings/tax` : provincial rates and default treatment, or up to three custom taxes
- `#/settings/defaults` : labour rate, material markup, fixed or T&M billing default, travel rate, currency, whether foremen see costs
- `#/settings/numbering` : next job, estimate, invoice and purchase order numbers
- `#/settings/modules` : presets (Recommended, Simple, Everything) and one switch per module
- `#/settings/pipeline` : lead stages (only when Leads is on)
- `#/settings/messages` : ETA "on the way" email and the review request on job close
- `#/settings/code` : CEC 2024 or NEC 2023, metric or imperial
- `#/settings/materials`, `#/settings/placement`, `#/settings/panels`, `#/settings/circuits`, `#/settings/drawing` : field defaults
- `#/settings/appearance`, `#/settings/wheel` : theme and the + button shortcuts
- `#/settings/data` : export a JSON copy, re-download from the server (signed in), restore and wipe (demo only)
- `#/settings/about` : version (`APP_VERSION`) and the code disclaimer
- The old link form `#/settings?section=<id>` still works (`settings.js:729`).

## Server routes/API
None of its own. Settings are one record (`settings`, id `settings`) that syncs through
/v1/sync like any other collection (see [sync](sync.md)). The server checks who may change
which keys (see Permissions).

## Code
- `electrical-app/js/modules/settings.js` : the screen and every section
- `electrical-app/js/lib/modules.js` : module switches, presets, `switchOn()`, `moduleOn()`
- `electrical-app/js/lib/tax.js` : tax set-up and provincial rates
- `electrical-app/js/lib/customer-comms.js` : customer message settings
- Key functions:
  - `company()` at `electrical-app/js/modules/settings.js:51` saves `settings.company`
  - `tax()` at `electrical-app/js/modules/settings.js:85` saves `settings.tax` and keeps the legacy `taxPct` in step (`syncLegacyTax()` at :81)
  - `modules()` at `electrical-app/js/modules/settings.js:195` writes `settings.modules` from a preset or one switch
  - `messages()` at `electrical-app/js/modules/settings.js:337` writes `settings.notifications`
  - `data()` at `electrical-app/js/modules/settings.js:601` export, restore, wipe and re-download
  - `GROUPS` at `electrical-app/js/modules/settings.js:677` the list of rows, with search keywords
  - `nextModules()` at `electrical-app/js/lib/modules.js:130` the full switch map to store after a change

## Data
- Reads and writes the single `settings` record through `store.settings()` and
  `store.saveSettings(patch)` (`electrical-app/js/store.js:444`). Keys used here include
  `company`, `tax`, `taxPct`, `labourRateCents`, `markupPct`, `currency`, `foremanSeesCosts`,
  `billing`, `nextNumbers`, `modules`, `pipeline`, `notifications`, `codeBook`, `units`,
  `materialRequests`, `placement`, `panelPrint`, `panelCircuitNames`.
- Schema: `electrical-app/js/schema/settings.json`. Server table `settings` (one row per company).
- `currency` is never empty: a database trigger fills in CAD (`server/migrations/0198_settings_currency.sql`), and the app's own fallback is CAD (`ui.setCurrency`).
- Theme is kept in `localStorage` (`kc.theme`); drawing gestures are per-person prefs (`savePref`).
- Reads `sequences` (pipeline screen) and counts several collections on the Data screen.

## Permissions
- Module `perm`: `settings` (owner and admin; office does not have it, `electrical-app/js/auth.js:21`).
- Always on: `settings` is in `ALWAYS_ON` (`electrical-app/js/lib/modules.js:81`); no switch.
- Plan: `settings: 'starter'` in `electrical-app/js/plans.js` (every plan).
- Server: `server/src/auth/access.js:405`. Without the `settings` permission a member may only
  change `nextNumbers`; members with `invoices` may also change the office keys listed in
  `OFFICE_SETTINGS` (`access.js:415`). Every member can read settings (`readAll` in
  `server/src/collections.js:98`).

## Tests
- Unit: `electrical-app/tests/modules.test.mjs` (switches), `electrical-app/tests/customer-comms.test.mjs`, `electrical-app/tests/placement.test.mjs`.
- E2E: `electrical-app/tests/e2e/modules.e2e.mjs`, `electrical-app/tests/e2e/onboarding.e2e.mjs`.
- Server: None found for the settings screen itself; the settings write rule lives in `server/src/auth/access.js`.

## Related docs
- [Code books](../code/README.md), [tax](../code/tax.md)
- [Data model](../architecture/data-model.md)
- Sibling modules: [integrations](integrations.md), [onboarding](onboarding.md), [import](import.md), [developer](developer.md), [account](account.md), [billing](billing.md)

## Known gaps / next upgrades
- New companies start with app defaults (province ON), not the province chosen at sign-up; seed `settings.company` and `settings.modules` server-side when a company is created (docs/BACKLOG.md:139, docs/BACKLOG.md:150).
- Material request send time: a changed time is picked up within the hour, not at once (docs/BACKLOG.md:150).
- Per-employee bill rates are read (`billRateCents`) but have no field yet (docs/BACKLOG.md:150).
- New estimates start with zero material markup although setup stores a company markup (docs/BACKLOG.md:119).
- The logo set here is not yet printed on estimates and invoices (docs/BACKLOG.md:134).
