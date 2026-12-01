# Control panels (`controlpanels`)

Industrial control-panel builds: header, bill of materials, I/O list, wiring and nameplate schedules, printed as a shop package.

## Purpose
For panel shops and PLC jobs. One record is one built control panel: a header (tag, name, enclosure type and rating, system voltage, SCCR, job), a components list that rolls up into a bill of materials priced from the price book, an I/O list, a terminal/wiring schedule and a nameplate/engraving schedule (`electrical-app/js/modules/controlpanels.js:1-8`). The office or foreman prints it as a shop package and can push the priced BOM into a draft estimate. This is not the panelboard directory; that is [panels](panels.md).

## Screens
- `#/controlpanels` : the list, filtered to the "Working on" job when one is chosen; search by tag, name or job number
- `#/controlpanels/new` : creates `Panel N` on the job in `?jobId=` (else the "Working on" job) and opens it
- `#/controlpanels/:id` : the editor (BOM total, header, components, I/O, wiring, nameplates)
- Print the shop package: the action bar button. Add BOM to estimate: a sheet that picks a draft estimate or makes a new one.

## Server routes/API
None of its own: records sync through `/api/v1/sync/push` and `/api/v1/sync/pull` (see [sync](sync.md)). Generic record routes `/api/v1/controlPanels` also exist (`server/src/routes/v1/records.js:35`).

## Code
- `electrical-app/js/modules/controlpanels.js` : the screen
- `electrical-app/js/lib/controlpanels.js` : pure logic (record shapes, totals, estimate lines, limits)
- `electrical-app/css/controlpanels.css` : styles, loaded on first render
- Key functions:
  - `listView()` at `electrical-app/js/modules/controlpanels.js:50` : the list
  - `detail()` at `electrical-app/js/modules/controlpanels.js:98` : the editor
  - `addToEstimate()` at `electrical-app/js/modules/controlpanels.js:260` : BOM lines into a draft or new estimate, at cost
  - `printPanel()` at `electrical-app/js/modules/controlpanels.js:320` : the printed shop package
  - `newPanel()` at `electrical-app/js/lib/controlpanels.js:29` : a blank record tied to a job
  - `newComponent()` at `electrical-app/js/lib/controlpanels.js:50` : a BOM line from a price-book item
  - `bomTotals()` at `electrical-app/js/lib/controlpanels.js:84` and `ioCounts()` at `:94` : roll-ups
  - `estimateLines()` at `electrical-app/js/lib/controlpanels.js:104` : priced components as estimate lines

## Data
- Collection `controlPanels`. Key fields: `name`, `tag`, `enclosureType`, `enclosureRating`, `systemVoltage`, `sccr`, `jobId`, `clientId`, `createdBy`, `notes`, `components[]` (itemId, part, description, manufacturer, qty, unitCents), `io[]` (tag, type DI/DO/AI/AO, description, device, terminal, address), `wiring[]` (wire, from, to, gauge, colour, terminal), `nameplates[]` (item, legend, size, colour). Schema: `electrical-app/js/schema/controlPanels.json`.
- Limits: 300 components, 1000 I/O points, 2000 wires, 300 nameplates (`electrical-app/js/lib/controlpanels.js:10-13`).
- Reads `jobs`, `items` (price book) and `clients`; writes `estimates` from Add BOM to estimate.
- Server table `control_panels` (`server/migrations/0171_controlpanels.sql`); registry `server/src/collections.js:216`, 1 MB per record.

## Permissions
- Module `perm: 'jobs'` (`electrical-app/js/modules/controlpanels.js:30`).
- Switch `controlpanels` in group `work`, not core (`electrical-app/js/lib/modules.js:35`).
- Plan tier `pro` (`electrical-app/js/plans.js:58`); server feature map `server/src/services/entitlements.js:150`.
- Add BOM to estimate shows only with `auth.can('estimates')` (`electrical-app/js/modules/controlpanels.js:308`).
- Server: read/write `jobs` (`server/src/collections.js:217`). Writes are refused when the switch is off (`server/src/services/modules.js:27`).

## Tests
- Unit: `controlpanels.test.mjs`
- E2E: None found
- Server: None found

## Related docs
- [panels](panels.md), [estimates](estimates.md), [inventory](inventory.md) (price book), [jobs](jobs.md)
- [calcs](calcs.md) (SCCR check, arc flash)

## Known gaps / next upgrades
- BOM unit costs are copied from the price-book item's `costCents` (`electrical-app/js/lib/controlpanels.js:58`) into the record, which any `jobs` reader can read. `controlPanels` is not in the server's money-field redaction list (`server/src/auth/access.js:186`), so field roles can see costs the price book hides from them. Observed in code; not in the backlog.
- `docs/BACKLOG.md:67` still lists the control-panel package as "in flight"; it shipped in v0.15.0 (`docs/BACKLOG.md:33`).
- No TODO, VERIFY or FIXME comments in the module or its lib. No end-to-end or server test.
