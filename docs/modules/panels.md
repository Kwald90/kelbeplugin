# Panel schedules (`panels`)

Panel directories as an editable spreadsheet in the company's own template, with phase balance, load, print, label and .xlsx export.

## Purpose
One record is one panelboard: its system voltage, main and bus amps, slot count, manufacturer line and the circuits in each slot. The editor lays the circuits out as the TG Electric sheet (DESCRIPTION | CCT. NO | AMP || AMP | CCT. NO | DESCRIPTION), with tandems split A/B, multi-pole breakers merged and the circuit-number cells coloured by leg (`electrical-app/js/modules/panels.js:1-6`). It shows live phase balance, load against the main and a service/feeder summary for the company's code book (CEC 2024 by default, NEC 2023 when chosen). Electricians and foremen fill it in on site; the office prints the directory and label.

## Screens
- `#/panels` : the list, opened on the "Working on" job when one is chosen; search by name, location or job number
- `#/panels?jobId=:id` : the list for one job
- `#/panels?all=1` : every panel, ignoring the "Working on" job
- `#/panels/:id` : the editor (sheet, summary, progress, breaker list, label, service card, colour legend)
- New panel: a sheet on the list (blank, from a saved template or from the manufacturer catalogue). Import a filled .xlsx from the list header.
- The printed label carries a QR code that opens `#/panels/:id` (`panelUrl()` at `electrical-app/js/lib/qr.js:12`).

## Server routes/API
None of its own: records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)). Generic record routes `/api/v1/panels` also exist (`server/src/routes/v1/records.js:35`). Phase, load and .xlsx work runs on the device.

## Code
- `electrical-app/js/modules/panels.js` : the screen (list and editor)
- `electrical-app/js/lib/panel-sheet.js` : sheet layout, occupancy, .xlsx workbook and import parsing
- `electrical-app/js/lib/panel-templates.js` : breaker types, built-in and company templates, residential essentials
- `electrical-app/js/lib/panel-catalog.js` : manufacturer lines and sizes
- `electrical-app/js/lib/breaker-partnumbers.js` : breaker part numbers per family
- `electrical-app/js/lib/cec/systems.js`, `electrical-app/js/lib/nec.js` : systems, colours, ratings
- `electrical-app/js/lib/xlsx.js` : the .xlsx reader and writer
- Key functions:
  - `listView()` at `electrical-app/js/modules/panels.js:427` : list, create, import
  - `editorView()` at `electrical-app/js/modules/panels.js:592` : the editor and all its cards
  - `placement()` at `electrical-app/js/modules/panels.js:375` : where a breaker of N poles fits
  - `panelFromCatalog()` at `electrical-app/js/modules/panels.js:230` : a new panel from a catalogue line and size
  - `panelFromImport()` at `electrical-app/js/modules/panels.js:315` : a panel from an imported .xlsx
  - `sheetLayout()` at `electrical-app/js/lib/panel-sheet.js:204` : the six-column sheet model
  - `panelXlsx()` at `electrical-app/js/lib/panel-sheet.js:380` : the .xlsx export
  - `partNumber()` at `electrical-app/js/lib/breaker-partnumbers.js:69` : a part number for one breaker

## Data
- Collection `panels`. Key fields: `jobId`, `name`, `location`, `voltage`, `mainAmps`, `busAmps`, `slots`, `mainType`, `feedThrough`, `manufacturer`, `line`, `breakerFamily`, `breakerWidth`, `tandemsMode`, `quad`, `circuits[]` (`slot`, `half`, `poles`, `amps`, `description`, `loadVA`, `phase`, `breakerType`, `status`, `subFeed`, `partNo`). Schema: `electrical-app/js/schema/panels.json`.
- Company settings it writes with `store.saveSettings()`: `panelPrint` (print options), `panelSheet` (sheet layout), `panelColours` (wire colour legend) and `panelTemplates` (saved breaker templates).
- Reads `jobs`. The breaker list can add lines to `materialRequests` (`electrical-app/js/modules/panels.js:1641`).
- Server table `panels` (`server/migrations/0003_collections.sql:658`); registry `server/src/collections.js:97`.

## Permissions
- Module `perm: 'panels'` (`electrical-app/js/modules/panels.js:1860`). Roles with it: owner, admin, office, foreman, electrician; not apprentice (`server/src/auth/permissions.js:14-20`).
- Switch `panels` in group `work`, not core (`electrical-app/js/lib/modules.js:34`).
- Plan tier `starter` (`electrical-app/js/plans.js:45`); server feature map `server/src/services/entitlements.js:100`.
- Server: read `panels` or `jobs`, write `panels` (`server/src/collections.js:97`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `panels.test.mjs`, `panel-sheet.test.mjs`, `panel-catalog.test.mjs`, `panel-picker.test.mjs`, `residential-essentials.test.mjs`, `imports.test.mjs` (xlsx)
- E2E: None found
- Server: `entitlements.test.js` (plan gate only)

## Related docs
- [Panel schedule print and label](../releases/panel-print.md)
- [Code books](../code/README.md), [values to verify](../code/verify.md)
- [controlpanels](controlpanels.md) (industrial control panels, a separate module), [calcs](calcs.md), [materials](materials.md), [jobs](jobs.md)

## Known gaps / next upgrades
- Catalogue sizes (amps, spaces, bus) are typical values, not confirmed against the can label (`electrical-app/js/lib/panel-catalog.js:3`, and per line at `:29`, `:55`, `:67`).
- Quad and tandem part-number forms are not catalogued for every family; the app flags them for editing (`electrical-app/js/lib/breaker-partnumbers.js:84`, `:107`, `:121`).
- Panels are not linked to a site as equipment with serial numbers (`docs/releases/gap-analysis-2026-10.md:205`).
- Printed panel directories are not yet part of a closeout package (`docs/releases/gap-analysis-2026-10.md:237`).
- No end-to-end test for the editor.
