# Toolbox (`toolbox`)

Every tool with its serial number and proof of purchase, and where it is right now.

## Purpose
Serial numbers wear off, and then a warranty claim is hard. Tools move between jobs and people, and nobody
remembers who has the ladder. The toolbox keeps the serial number, the invoice and the warranty date, and says
whether a tool is in the shop, on a job, with a person, at repair or missing.
How to use it: [Shelf stock and tools](../office/shelf-and-tools.md).

## Screens
- `#/toolbox` : all tools, grouped by where they are or by kind; Out and Check (late, missing, warranty ending);
  search by name, serial or job; **Scan**, **Sign out** (several at once), bring back
- `#/toolbox/tool/:id` : one tool: where it is, serial number (copy), warranty, invoice, photos, history, label
- `#/toolbox/labels` : QR stickers; write an NFC tag (Android Chrome)
- Adding: by hand, from an invoice line (**This is a tool**), a picture of the rating plate, or a pasted list from notes,
  which is read into names, makers and serial numbers and shown before anything is saved. CSV out
- On a job: **Tools on this job**. Dashboard: late tools and warranties about to end

## Server routes/API
None of its own: `tools` and `toolMoves` sync through `/v1/sync`, so signing out works without a signal.

## Code
- `electrical-app/js/modules/toolbox.js` : the screens. `electrical-app/js/lib/toolbox.js` : pure logic
- `electrical-app/js/lib/plate-ui.js` : reading a rating plate. In the iPhone app Apple's Vision reads it on the phone
  (`FishtapeLabelReader`, [mobile](mobile.md)); the picture is not sent anywhere
- `electrical-app/js/lib/job-shelf-ui.js` : tools on a job
- `server/src/auth/access.js` `toolRule()` : what somebody who isn't a manager may change

## Data
- `tools` : name, make, model, serial, category, `status` (in, out, repair, lost, sold), `jobId`, `holderId`, `outAt`,
  `dueBack`, `placeNote`, bought date, price, supplier, `billId`, warranty end, photos
- `toolMoves` : one for every change of place. Never edited or rewritten. Migration `0197_shelf_toolbox.sql`

## Permissions
- `perm: 'jobs'`. Everybody signs out, brings back and reports missing. Adding, editing and selling is for owners, admins,
  the office and foremen; the server refuses it from anyone else. Prices are never sent to the crew
- Switch `toolbox` in `electrical-app/js/lib/modules.js` (`core`). Plan: `toolbox: 'starter'` (every plan) until Kelvin sets a price

## Tests
- Unit: `electrical-app/tests/toolbox.test.mjs`. Server: `server/test/shelf.test.js` (the toolbox)
- E2E: `electrical-app/tests/e2e/parts.e2e.mjs <folder> shelf`

## Known gaps / next upgrades
- Reading the serial number from a picture works in the iPhone app. In a browser, a barcode on the plate can be scanned
  and the number is typed
- Fishtape knows where a tool was signed out to, not where it is on a map. No GPS or long-range RFID
- Late tools show on the dashboard; no message goes to the person who has them
