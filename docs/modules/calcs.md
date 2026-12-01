# Calculators (`calcs`)

21 electrical calculators that follow the company's code book (CEC 2024 by default, NEC 2023 when chosen) and cite rule and table numbers.

## Purpose
Voltage drop, wire size, conduit fill, box fill, service load, motors, Ohm's law, three-phase, breaker kA, pot lights, burial depth and conduit expansion, plus an engineering pack: arc flash, SCCR check, transformer, cable pull, duct bank, ground test, solar PV, battery (ESS) and generator/ATS (`electrical-app/js/modules/calcs.js:30-52`). Lengths and areas show in the user's units; everything is computed in SI (`electrical-app/js/modules/calcs.js:1-5`). Field crews use it on site; estimators use it for sizing. The engineering tabs are screening aids, not stamped studies.

## Screens
- `#/calcs` : the hub, calculators grouped (conductors and circuits, raceway and cable, loads and motors, protection and testing, solar/storage/backup), most-used first, with search
- `#/calcs/:id` : one calculator, where `:id` is one of `vd`, `wire`, `conduit`, `box`, `load`, `motor`, `ohms`, `3ph`, `ka`, `potlight`, `burial`, `expansion`, `arcflash`, `sccr`, `transformer`, `cablepull`, `ductbank`, `ground`, `solarpv`, `ess`, `generator`. An unknown id shows the hub.
- A "Switch calculator" picker in the nav bar; a footer with the code book, province amendments and a link to Settings for code book and units.

## Server routes/API
None. Every calculation runs on the device; there are no `api()` or `fetch()` calls in the module. The AI assistant's CEC tools call the same pure functions on the server (`server/src/ai/tools/cec.js:1-12`).

## Code
- `electrical-app/js/modules/calcs.js` : the screen (hub and every calculator view)
- `electrical-app/js/lib/cec/*.js` : CEC 2024 tables and rules (conductors, voltage drop, conduit, boxes, loads, motors, bonding, systems, amendments, provinces)
- `electrical-app/js/lib/nec.js` : NEC 2023 equivalents
- Engineering libs: `arc-flash.js`, `sccr.js`, `transformer.js`, `cable-pull.js`, `ductbank.js`, `grounding-test.js`, `solar-pv.js`, `ess.js`, `generator.js`, `breaker-ka.js`, `burial.js`, `conduit-expansion.js`, `lighting.js` (all in `electrical-app/js/lib/`)
- `electrical-app/js/lib/units.js` : unit parsing and formatting; `electrical-app/js/lib/calc-art.js` : card art
- Key functions:
  - `calcIndex()` at `electrical-app/js/modules/calcs.js:144` : the grouped hub with search
  - `calcPicker()` at `electrical-app/js/modules/calcs.js:180` : the switch-calculator sheet
  - `liveCalc()` at `electrical-app/js/modules/calcs.js:287` : form plus result that updates as you type
  - `cecVoltageDrop()` at `electrical-app/js/modules/calcs.js:334` and `cecLoad()` at `:502` : CEC views
  - `arcflashTab()` at `electrical-app/js/modules/calcs.js:1114` : arc-flash screening and label
  - `VIEWS` at `electrical-app/js/modules/calcs.js:1503` : calculator ids per code book
  - `codeBookOf()` at `electrical-app/js/lib/cec/provinces.js:9` : `CEC-2024` unless settings say `NEC-2023`
  - `voltageDrop()` at `electrical-app/js/lib/cec/voltage-drop.js:46` : the CEC voltage-drop maths

## Data
- No synced collection. Reads `settings` (`codeBook`, `company.province`, `company.name`, `units`).
- Last inputs per calculator are kept in browser storage under `kc.calc.<book>.<tab>` (`electrical-app/js/modules/calcs.js:235`). Use counts for "most used" go through `lib/usage-rank.js` (list `calcs`).

## Permissions
- Module `perm: 'calcs'` (`electrical-app/js/modules/calcs.js:1513`). Every built-in role has it, apprentice included (`server/src/auth/permissions.js:14-20`).
- Switch `calcs` in group `work`, core (on for a new company) (`electrical-app/js/lib/modules.js:31`).
- Plan tier `starter` (`electrical-app/js/plans.js:45`).
- No server-side checks: nothing is stored on the server.

## Tests
- Unit: `cec.test.mjs`, `arc-flash.test.mjs`, `sccr.test.mjs`, `transformer.test.mjs`, `cable-pull.test.mjs`, `ductbank.test.mjs`, `grounding-test.test.mjs`, `solar-pv.test.mjs`, `ess.test.mjs`, `generator.test.mjs`, `breaker-ka.test.mjs`, `burial.test.mjs`, `conduit-expansion.test.mjs`, `lighting.test.mjs`, `units.test.mjs`, `calc-art.test.mjs`
- E2E: `ux-navigation.e2e.mjs` (opens `#/calcs`)
- Server: `ai.test.js`, `mcp.test.js` (the CEC tools)

## Related docs
- [Code books](../code/README.md), [values to verify](../code/verify.md), [adoption by province](../code/adoption.md)
- [AI assistant](../ai/README.md), [assistant](assistant.md)
- [bending](bending.md), [panels](panels.md), [wireruns](wireruns.md), [settings](settings.md)

## Known gaps / next upgrades
- Arc flash is screening-only until the IEEE 1584-2018 purchase; CEC Section 64/46 rule numbers for solar, ESS and generator are pending (`docs/BACKLOG.md:60-61`).
- Burial depth figures are not confirmed against the 2024 text (`electrical-app/js/modules/calcs.js:1002`, `:1020`).
- Conduit expansion fitting threshold and rule reference are VERIFY (`electrical-app/js/modules/calcs.js:1026`, `:1061`).
- Transformer primary protection ladder (Rule 26-256) is VERIFY (`electrical-app/js/modules/calcs.js:1200`, `:1212`).
- Cable-pull maximum tension and duct-bank derating factors are VERIFY (`electrical-app/js/modules/calcs.js:1256`, `:1287`).
- Solar PV, ESS and generator rule numbers are VERIFY (`electrical-app/js/modules/calcs.js:1383`, `:1405`, `:1450`, `:1491`).
- CEC Table 14 (other occupancies) is not built (`docs/BACKLOG.md:131`).
- Buy CSA C22.1:24 to clear the VERIFY items (`docs/BACKLOG.md:90`).
