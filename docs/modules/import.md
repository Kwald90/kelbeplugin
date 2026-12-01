# Import and export (`import`)

Bring clients, price-book items, suppliers, jobs and employees in from a spreadsheet; export customers, invoices and payments for QuickBooks Online or any bookkeeping tool.

## Purpose
The office moves a company's lists out of another system (Jobber, QuickBooks Online, Housecall
Pro, Xero, Sage, or any spreadsheet) into Fishtape. A wizard maps columns, checks every row
(errors per row, duplicates by email, phone, name or SKU), then imports in chunks so an iPad stays
responsive. Each import is a batch that can be undone. The export tab writes QuickBooks Online
(Canada) import files and a plain CSV. The module id is `import`; `modules/index.js` imports it
as `importer`.

## Screens
- `#/import` : the import wizard (choose target and source, read the file, map columns, preview, import, done)
- `#/import?target=<clients|items|jobs|employees|vendors>` : opens the wizard on that target (used by the set-up checklist)
- `#/import/export` : QuickBooks customers, invoices and payments files, and a generic invoice CSV, for a date range
- `#/import/history` : the last 10 import batches on this device, each with Undo

## Server routes/API
None of its own. Imported records are ordinary creates and updates that sync through /v1/sync
(see [sync](sync.md)); the server applies its normal permission, plan and module checks to each.
Files are read on the device (CSV, TSV, `.xlsx`); nothing is uploaded.

## Code
- `electrical-app/js/modules/import.js` : the wizard, export tab and history
- `electrical-app/js/lib/importers.js` : pure: targets, source presets, column mapping, row checks and merge
- `electrical-app/js/lib/qbo-export.js` : pure: QuickBooks Online rows, tax codes and file splitting
- `electrical-app/js/lib/csv.js` : CSV and XLSX reading, CSV writing
- Key functions:
  - `TARGETS` at `electrical-app/js/lib/importers.js:188` the five targets, each with its collection and permission
  - `PRESETS` at `electrical-app/js/lib/importers.js:283` source formats (`jobber-clients`, `qbo-customers`, `hcp-customers`, `xero-contacts`, `sage-customers` and others)
  - `autoMap()` at `electrical-app/js/lib/importers.js:437` matches headers to fields
  - `planRows()` at `electrical-app/js/lib/importers.js:680` checks rows and finds duplicates
  - `runImport()` at `electrical-app/js/modules/import.js:260` writes in chunks of 200 and records the batch
  - `undoBatch()` at `electrical-app/js/modules/import.js:323` removes created records and restores updated ones
  - `invoiceRows()` at `electrical-app/js/lib/qbo-export.js:189` and `paymentRows()` at `:245` build the QuickBooks files

## Data
- Writes `clients`, `items`, `jobs`, `employees` or `vendors` (the target's collection); jobs link to
  existing clients by email or name; items go to the shop location. Reserves job numbers in
  `settings.nextNumbers` (`reserveNumbers()`, `import.js:252`).
- Batches for undo are kept in local store meta `import.batches` (last 10; `UNDO_KEEP`).
- Export reads `clients`, `invoices`, `payments` and `settings.currency`.
- Limits: 20,000 rows per file (`MAX_ROWS`); QuickBooks limits in `QBO_LIMITS` (`qbo-export.js:20`).

## Permissions
- Module `perm`: `clients`. Each target is offered only if the person has its own permission
  (`TARGETS[x].perm`, `import.js:34`); invoice and payment exports need `invoices` (`import.js:411`).
- Always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`); no switch.
- Plan: `import: 'starter'` (every plan). Writes into a collection whose module is off or outside the plan are refused by the server like any other write.

## Tests
- Unit: `electrical-app/tests/imports.test.mjs` (CSV, XLSX, presets, mapping, duplicates, QuickBooks rows and tax codes), `electrical-app/tests/qbo-ui.test.mjs`.
- E2E: `electrical-app/tests/e2e/onboarding.e2e.mjs` (visits `#/import`).
- Server: None found.

## Related docs
- [Import and export formats](../code/imports.md), [moving from QuickBooks Online](../office/quickbooks-import.md), [QuickBooks contract](../integrations/quickbooks.md)
- Sibling modules: [onboarding](onboarding.md), [clients](clients.md), [inventory](inventory.md), [jobs](jobs.md), [employees](employees.md), [purchasing](purchasing.md), [quickbooks](quickbooks.md)

## Known gaps / next upgrades
- Undo works only on the device that ran the import (batches are in local meta); files over 20,000 rows need a server-side import job (docs/BACKLOG.md:135).
- QuickBooks export headers and Canadian tax code names are not checked against a real QuickBooks file (docs/BACKLOG.md:135, `electrical-app/js/lib/qbo-export.js:14` VERIFY).
- Several import presets are written from vendor documentation, not a real export (`electrical-app/js/lib/importers.js:333`, `:346`, `:375`, `:389`, `:403`, all VERIFY).
