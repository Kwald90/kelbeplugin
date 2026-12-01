# Assemblies (`assemblies`)

The company's library of reusable kits (material components plus labour hours) that are counted onto estimates.

## Purpose
An assembly is a list of price-book items or custom parts with quantities and a material cost per
unit, plus a labour value in hours per unit. The office builds kits like "duplex receptacle" once,
then counts them on an estimate instead of adding each part. On the estimate each counted assembly
explodes into a priced material line and a labour line. Estimators and office staff use it.

## Screens
- `#/assemblies` : the library, most-used first, with search by name or category. Each row shows
  parts count, material cost, labour hours and the sell price per unit.
- `#/assemblies/new` : creates an empty assembly and redirects to its editor.
- `#/assemblies/:id` : editor with per-unit totals (material, labour, sell), name, category, labour
  hours per unit, unit, notes, the component rows (pick a price-book item or type a custom part, qty,
  unit cost) and Delete.

## Server routes/API
- None of its own: records sync through /v1/sync (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/assemblies.js` : the screen
- `electrical-app/js/lib/assemblies.js` : pure logic
- Key functions:
  - `listView()` at `electrical-app/js/modules/assemblies.js:36` : the library
  - `editor()` at `electrical-app/js/modules/assemblies.js:73` : edit one assembly, autosaves
  - `newAssembly()` at `electrical-app/js/lib/assemblies.js:17` and `newComponent()` at `electrical-app/js/lib/assemblies.js:32`
  - `materialUnitCents()` at `electrical-app/js/lib/assemblies.js:45` : material cost per unit
  - `explodeAssembly()` at `electrical-app/js/lib/assemblies.js:61` : a count into a material line and a labour line (used by the estimate builder)
  - `unitSellCents()` at `electrical-app/js/lib/assemblies.js:77` : sell per unit at a labour rate plus markup
  - `activeAssemblies()` at `electrical-app/js/lib/assemblies.js:85` : drops archived kits
- The estimate builder's `assemblyPicker()` (`electrical-app/js/modules/estimates.js:372`) is where
  assemblies are counted, with an optional crew level from [labour](labour.md).

## Data
- Writes `assemblies`: `name`, `category`, `description`, `unit`, `labourHours`, `components`
  (`itemId`, `sku`, `description`, `qty`, `unitCents`). At most `MAX_COMPONENTS` = 60 components
  (`electrical-app/js/lib/assemblies.js:14`).
- Reads `items` (price book) and settings `labourRateCents` (default 9500) and `markupPct`.
- Server table `assemblies` (server/migrations/0165_assemblies.sql).
- Deleting an assembly leaves estimate lines already built from it unchanged.

## Permissions
- Module `perm: 'estimates'`. Switch `assemblies` in `electrical-app/js/lib/modules.js:52`, `core: true`.
  Plan tier `pro` (`electrical-app/js/plans.js:57`).
- Server: collection `assemblies` reads and writes need the `estimates` permission
  (server/src/collections.js:192) and the `assemblies` plan feature
  (server/src/services/entitlements.js:140).

## Tests
- Unit: `electrical-app/tests/assemblies.test.mjs`.
- E2E: None found.
- Server: None found.

## Related docs
- [Job costing](../office/job-costing.md) (budgets from estimate lines)
- Sibling modules: [estimates](estimates.md), [labour](labour.md), [pricelists](pricelists.md)

## Known gaps / next upgrades
- The gap analysis asks for good/better/best options and member pricing on flat-rate kits
  (gap-analysis-2026-10.md:175). The editor has neither.
- Commercial labour units with difficulty factors (gap-analysis-2026-10.md:241).
- No TODO, VERIFY or FIXME comments in `modules/assemblies.js` or `lib/assemblies.js`.
