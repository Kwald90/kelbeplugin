# Inventory (`inventory`)

The price book, stock by location, stock moves, count sheets and valuation.

## Purpose
Inventory holds the company's items (the price book: SKU, cost, sell price, labour hours, reorder
point, barcode, preferred supplier) and, when stock is turned on, what sits in the shop and each
van. Moves record transfers, receipts into a location and material used on a job; a job move can
be tagged own use (warranty, no charge, shop, truck, tools). Count sheets are counted on a phone and
posted as adjustments; valuation values each location as of a day. Low stock can become draft
purchase orders. Office and foremen use it. With the stock switch off the screen is titled
"Price book" and shows only that tab.

## Screens
- `#/inventory` or `#/inventory/book` : price book: items, add or edit, CSV export, scan to find
- `#/inventory/stock` : stock by item and location (`?low=1` low stock only, `?loc=` one location),
  "Receive a delivery", auto-reorder to draft POs
- `#/inventory/moves` : stock moves; record a transfer, receive or use, with own-use reason and cost
  code; undo, or reverse a move in a closed period
- `#/inventory/locations` : shop, vans and bins
- `#/inventory/counts` and `#/inventory/counts/:id` : count sheets and one count (counted, then posted)
- `#/inventory/valuation` : value by location as of a day (hidden from users who do not see money)
- `#/inventory/labels?kind=items|bins` : printable QR stickers
- `?tab=` and `?q=` also pick the tab and the search text.

## Server routes/API
Items, locations, stock moves and stock counts sync through `/v1/sync` (see [sync](sync.md)).
Special endpoints (called through `receiveSheet()` from purchasing.js):
- `GET /api/v1/receiving?locationId=` : open PO lines to receive, no prices (server/src/routes/v1/receiving.js:22)
- `POST /api/v1/receiving/:poId` : records the receipt as system actor `receiving`: PO line
  received quantity, a receive move at the PO price, the location's stock and the item's moving
  average (receiving.js:36, `receive()` at server/src/services/receiving.js:42)

## Code
- `electrical-app/js/modules/inventory.js` : the screens
- `electrical-app/js/lib/stock-counts.js` : count sheets, adjustments, moving average, valuation
- `electrical-app/js/lib/reorder.js` : low-stock suggestions and draft POs
- `electrical-app/js/lib/scanner.js`, `electrical-app/js/lib/qr.js` : scanning and stickers
- `applyMove()` at `electrical-app/js/modules/inventory.js:572` : changes item stock and records the
  move (also used by purchasing.js demo receiving)
- `reverseLockedMove()` at `electrical-app/js/modules/inventory.js:605`, `undoMove()` at `:746`,
  `reverseMove()` at `:754` : undo, or reverse in a closed period
- `openCount()` at `electrical-app/js/modules/inventory.js:647`, `postCount()` at `:728` : count sheet and posting
- `countAdjustments()` at `electrical-app/js/lib/stock-counts.js:132` : one adjustment per difference
- `valuationByLocation()` at `electrical-app/js/lib/stock-counts.js:93` : value as of a day
- `movingAverage()` at `electrical-app/js/lib/stock-counts.js:24` : average cost after a receipt
- `reorderSuggestions()` at `electrical-app/js/lib/reorder.js:15`, `ordersFromReorder()` at `:46`

## Data
- Collections: `items` (`stock` map by location, `reorderPoint`, `maxStock`, `barcode`,
  `preferredVendorId`, `avgCostCents`), `locations`, `stockMoves` (type, item, from, to, job, qty,
  `use`, `ownUseReason`, `costCodeId`, `poId`), `stockCounts`.
- Also reads `jobs`, `vendors`, `payrollRuns` and `settings` (period lock); writes
  `purchaseOrders` (auto-reorder) and `settings.nextNumbers.po`.
- Tables: `items`, `locations`, `stock_moves` (`server/migrations/0003_collections.sql`);
  `stock_counts` (`server/migrations/0161_r1_collections.sql`).

## Permissions
- `perm: 'inventory'` (owner, admin, office, foreman).
- Switches in `electrical-app/js/lib/modules.js`: the screen shows when `pricebook` (`core`) or
  `inventory` ("Stock", not `core`) is on; tabs beyond the price book need `inventory`.
- Plan: `inventory: 'pro'` in `electrical-app/js/plans.js`.
- Server: `items` read by many perms, written with `inventory`; `locations` and `stockMoves` read
  with `inventory` or `jobs`, written with `inventory`; `stockCounts` read and written with
  `inventory` or `today` under the van-owner rule (server/src/services/write-guards.js:120).
  `priceCents`, `costCents`, `avgCostCents` and `stockMoves.unitCostCents` are stripped for
  readers without money (server/src/auth/access.js:186). Receiving needs `inventory` or `jobs`.

## Tests
- Unit: `electrical-app/tests/stock-counts.test.mjs`, `reorder.test.mjs`, `scanner.test.mjs`,
  `rst.test.mjs`, `materials.test.mjs` (imports `applyMove`, `undoMove`)
- E2E: `electrical-app/tests/e2e/costing.e2e.mjs`, `modules.e2e.mjs`
- Server: `server/test/receiving.test.js`, `r1-collections.test.js`, `period-lock.test.js`

## Related docs
- [Month-end and inventory](../office/month-end.md), [Job costing](../office/job-costing.md),
  [Period lock](../office/period-lock.md), [Cost codes](../office/cost-codes.md)
- Modules: [purchasing](purchasing.md), [materials](materials.md), [pricelists](pricelists.md),
  [monthend](monthend.md), [books](books.md)

## Known gaps / next upgrades
- Aisle, row and bin, taking stock for a job by scan, and a shopping list are in [Shelf stock](shelf.md), tools in
  [Toolbox](toolbox.md). Both use the same items and moves. Drawn trailer and van maps are not built (docs/BACKLOG.md).
- "Receive a delivery" answered 404 in production until v0.34.0: `routes/v1/receiving.js` was never registered. A test now
  checks that every route file is registered or listed as off on purpose.
- No TODO, VERIFY or FIXME comments in inventory.js, stock-counts.js or reorder.js.
