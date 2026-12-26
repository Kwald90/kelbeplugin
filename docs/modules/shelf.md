# Shelf stock (`shelf`)

What is in the shop, where it sits, what it is worth, and what to buy next. It fills itself from supplier invoices.

## Purpose
A small shop wants to know what it has without running a warehouse system. File a supplier invoice
([parts](parts.md)) and the items that are on no job go on the shelf at the price paid. Take two for a
repair and the shelf goes down by what the job goes up. Each item has a spot (aisle, row, bin). When one
runs low it is on the shopping list by itself, and it comes off when its next invoice arrives.

It uses the same items, places and stock moves as [inventory](inventory.md), so both can be on and agree.
How to use it: [Shelf stock and tools](../office/shelf-and-tools.md).

## Screens
- `#/shelf` : everything on the shelf by aisle and row, its worth, low and "no spot" filters, search ("2-2-A" works),
  **Scan**, **Take items**. The menu has adding by hand, counting, labels, places, and "put new invoices on the shelf"
- `#/shelf/item/:id` : one item: how many, spot, order when below, worth, where it went, its invoices; take, count, label
- `#/shelf/place/:id` : what a scanned place label opens
- `#/shelf/list` : the shopping list by supplier with the last price; tick what is bought; send, print
- `#/shelf/taken` : who took what for which job; bring some or all of it back
- `#/shelf/labels` : QR stickers for items, large ones to read from across the aisle; write an NFC tag (Android Chrome)
- On an invoice before filing: a switch that puts the items without a job on the shelf. After filing: **On the shelf**, a line at a time, with "How
  many are in one" for boxes, and **This is a tool** ([toolbox](toolbox.md))
- On a job: **From the shelf** in Material and tools. In Parts & prices: the job's page, Overview and billing count it
- Dashboard: items that are low

## Server routes/API
`server/src/routes/v1/shelf.js`. Signed-in sessions only, no API keys. Quantities go out, never a price.
- `POST /api/v1/shelf/take` : for a job, the shop's own use or another place. 409 `not_enough` lists what is short; `force` takes it anyway
- `POST /api/v1/shelf/back/:moveId` : bring back some of it, at what it cost then, never more than is out
- `POST /api/v1/shelf/count` : set what is really there; each difference is an adjustment with the person's name
- `POST /api/v1/shelf/bills/:billId` : put a filed invoice's lines on the shelf, change how many, set how many in a box, take off
- `POST /api/v1/supplier-invoices/:id/file` with `shelf: true` : file, and put the lines on no job on the shelf
- `shopList` syncs through `/v1/sync`

## Code
- `electrical-app/js/modules/shelf.js` : the screens. `lib/shelf-ui.js` : take, count, item and spot sheets
- `electrical-app/js/lib/shelf.js` : pure logic: spots, packs, rows, worth, shopping list, what a bill puts on the shelf
- `electrical-app/js/lib/parts-shelf-ui.js` : the switch and the section on an invoice. `lib/job-shelf-ui.js` : on a job
- `electrical-app/js/lib/labels-ui.js` : stickers and tags. `lib/scanner.js` `resolveScan()` : what a scanned code is
- `electrical-app/js/lib/parts.js` : `shelfUses()`, `shelfByJob()`, `jobShelfRows()` : shelf stock as job cost
- `server/src/services/shelf.js` : `afterBillWrite()` keeps the shelf in line with every bill write (called from
  `services/records.js`); `take()`, `giveBack()`, `count()`, `shelveBill()`

## Data
- `items.stock { [place]: qty }`, `items.spots { [place]: { aisle, row, bin } }`, `items.packs { [unit]: how many }`,
  `items.reorderPoint`, `items.avgCostExact` (cents with up to 4 decimals, so a 1.6 cent marrette stays 1.6 cents)
- `bills.lines[].shelf { qty, locationId }` : this line is on the shelf. The bill is the source: void it, put the line on a
  job or change the number and the shelf follows with one correction, dated in an open period
- `stockMoves` : one for every change, with `billId`, `jobId`, `reversesId` and the person
- `shopList` : what somebody wrote down. Low items are added when the list is shown, not stored. Migration `0197_shelf_toolbox.sql`
- Setting: `settings.parts.shelf` (new invoices go on the shelf; the office may change it)

## Rules
- Costs are before tax; the tax stays with the invoice
- What a job took keeps the price it had when it was taken, even when the invoice is corrected later
- The money is spent once, when it is bought. Taking it moves the cost from stock to the job
- A purchase order received into stock and its invoice never fill the shelf twice
- Something put on the shelf by mistake and taken off is gone from the list; something used up stays at zero
- Moves an invoice made can't be undone by hand: change the invoice

## Permissions
- `perm: 'jobs'`. Everybody on jobs looks, takes, brings back and writes on the list. Counting, spots and places need
  `inventory`; invoices need `invoices`. Costs are never sent to the crew; the server stamps them
- Switch `shelf` in `electrical-app/js/lib/modules.js` (`core`). Plan: `shelf: 'starter'` (every plan) until Kelvin sets a price

## Tests
- Unit: `electrical-app/tests/shelf.test.mjs`, `scanner.test.mjs`, `parts-overview.test.mjs`
- Server: `server/test/shelf.test.js`, `receiving.test.js`
- E2E: `electrical-app/tests/e2e/parts.e2e.mjs <folder> shelf`

## Known gaps / next upgrades
- With no signal, the crew can't take or bring back (the app says so); the office and foremen can, and it syncs later
- Product barcodes scan in the iPhone app and in Chrome on Android. Safari in a browser reads our QR labels only
- NFC tags are written from Chrome on Android. Any phone opens a written tag; on an iPhone it opens in the browser, not the app
- Long-range RFID (a reader at the door that sees everything pass) needs hardware and is not built
- A drawn map of the shop or van is not built; spots are words
