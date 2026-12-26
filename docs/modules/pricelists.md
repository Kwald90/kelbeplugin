# Price lists (`pricelists`)

Import a distributor price file (CSV) and update price-book costs by part number.

## Purpose
A distributor such as EECOL or Westburne sends account holders a price file with their negotiated
costs. The office pastes or uploads it, matches its columns, previews the cost changes, and applies
them to the price book. It can also set sell prices from a list column and create items for part
numbers not yet in the price book. It is the path that works without a distributor API.
Prices actually paid, from invoices, are in [Parts & prices](parts.md).

## Screens
- `#/pricelists` : one page in three steps.
  1. The price file: optional supplier (from `vendors`), paste area or `.csv` file picker.
  2. Match the columns: part number, description, your cost, list/sell (guessed from headers).
  3. Preview: the first 8 cost changes (old to new), a match summary, and options "Also set sell
     price" and "Create N new items". Action bar: Apply to price book.

## Server routes/API
- None of its own: item changes sync through /v1/sync (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/pricelists.js` : the screen
- `electrical-app/js/lib/pricelist.js` : pure logic
- Key functions:
  - `importView()` at `electrical-app/js/modules/pricelists.js:24` : the page and its state
  - `apply()` at `electrical-app/js/modules/pricelists.js:107` : writes updates and new items
  - `parseCsv()` at `electrical-app/js/lib/pricelist.js:10` : CSV with quotes, commas and CRLF
  - `parseMoneyCents()` at `electrical-app/js/lib/pricelist.js:32`
  - `guessMapping()` at `electrical-app/js/lib/pricelist.js:43` : prefers a net/cost column over list/sell
  - `planUpdate()` at `electrical-app/js/lib/pricelist.js:59` : matches rows by `sku` or `supplierSku`
  - `summarize()` at `electrical-app/js/lib/pricelist.js:82`

## Data
- Writes `items`: `costCents`, `lastCostUpdate`, and when a supplier is picked `supplier` and
  `supplierSku`; `priceCents` when "Also set sell price" is on.
- New items get `category: 'Imported'`, `labourHours: 0`, and a sell price from the list column or
  cost plus the company `markupPct`.
- Reads `items`, `vendors`, settings `markupPct`.
- No tables of its own (`items` is in server/migrations/0003_collections.sql).

## Permissions
- Module `perm: 'inventory'`. Switch `pricelists` in `electrical-app/js/lib/modules.js:57`, `core: true`.
  Plan tier `pro` (`electrical-app/js/plans.js:57`).
- Writing `items` needs the `pricebook` or `inventory` switch on (`electrical-app/js/lib/modules.js:160`).
- Server: `items` writes need the `inventory` permission (server/src/collections.js:85) and the
  `inventory` plan feature (server/src/services/entitlements.js:89).

## Tests
- Unit: `electrical-app/tests/pricelist.test.mjs`.
- E2E: None found.
- Server: None found.

## Related docs
- [Supplier email](../office/supplier-email.md)
- Sibling modules: [inventory](inventory.md), [purchasing](purchasing.md), [estimates](estimates.md),
  [assemblies](assemblies.md)

## Known gaps / next upgrades
- Import account price files and export POs in Guillevin quick-order and EECOL Excel formats
  (gap-analysis-2026-10.md:191). The file picker accepts `.csv` and plain text only
  (`electrical-app/js/modules/pricelists.js:41`).
- Live ordering (PunchOut/cXML, EDI) needs the distributor to enable it; a connector could sit on top
  of this import (`electrical-app/js/lib/pricelist.js:6`).
- An applied import has no undo; costs are overwritten in place (`electrical-app/js/modules/pricelists.js:111`).
- No TODO, VERIFY or FIXME comments in the module or its library.
