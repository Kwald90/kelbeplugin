# Parts & prices (`parts`)

Drop in any supplier's invoice. Fishtape splits it into parts, keeps every price paid, and shows what each job bought.

## Purpose
An electrical shop gets invoices from many wholesalers, each laid out its own way. This module reads
them without a template per supplier, a person checks the reading, and the invoice is filed as an
ordinary bill, line by line on one job or several. From the filed bills it works out the parts list,
the last and earlier price of each part, who charged less, and the cost breakdown of each job. It
needs no QuickBooks and no AI. How it reads, and how to use it:
[Supplier invoices](../office/supplier-invoices.md).

A filed invoice never changes the price book by itself. The part page offers **Update cost**.

## Screens
- `#/parts/overview` : what was spent, on which jobs, with which suppliers, by month; what is on no job and what is still
  to pay; biggest price changes. Filters for period, supplier and job
- `#/parts/charge/:jobId` : bill the customer for a job's parts at cost plus a markup, whole or one line, never twice
- `#/parts` : drop files, choose files or scan with the camera; the invoices to check; File all; **Select** to take several off; the latest filed
- `#/parts/pay` : every unpaid invoice by supplier. Tick one, a supplier, the next 50, all that show, or numbers pasted from a statement;
  mark them paid together with a date, how and a reference; **Undo**. **Paid** lists them by payment and puts them back. Terms per supplier; CSV
- `#/parts/files` : every file added, with how many of its invoices are on the list, filed, doubles or removed
- `#/parts/files/:id` : the invoices of one file: remove all of it or the ticked ones, and put them back
- `#/parts/invoices/:id` : one invoice before filing. The original beside what was read: supplier, number,
  date, PO, job, lines (edit, split, link to the price book, put on another job), charges, taxes, total. **One job** or
  **Choose per item** on top: per item, every line has a full-size job button, and each job's share shows as it grows
- `#/parts/bills/:id` : the same invoice after filing. Jobs (one item, or several ticked), part links, part
  number, description and due date can still be changed; **Mark paid** and back; Void
- `#/parts/prices` : every part with its last price and change; search, supplier, sort, CSV
- `#/parts/item/:key` : one part: last, previous, lowest, 12-month spend, chart by supplier, every purchase,
  the numbers suppliers know it by, merge with another item
- `#/parts/changes` : what went up or down, and parts another supplier charged less for
- `#/parts/jobs`, `#/parts/jobs/:id`, `#/parts/jobs/none` : what each job (or stock) bought; cost report (print or PDF) and CSV. On paper the page is the
  report (`lib/parts-report.js`, `.print-only`), whoever prints: the button, Ctrl+P or a phone's Share menu. Labour and travel are told from
  parts by the line's words (`isLabour`)
- `#/parts/setup` : email address, watched folder, Windows helper keys, AI account, remembered layouts, imports, removed
- `#/parts/import` : past purchases from a spreadsheet: which sheets, projects as jobs, new suppliers; undo in Setup
- With [Shelf stock](shelf.md) on: items without a job go on the shelf when an invoice is filed, what a job took from the
  shelf counts as its cost, in Overview, on the job and when billing, and a line can go to the [toolbox](toolbox.md)
- Links in: Purchasing home, a supplier's page ("Parts bought here"), a job's Materials

## Server routes/API
`server/src/routes/v1/supplier-invoices.js`. Signed-in sessions with the invoices permission, no API keys, except the folder route.
- `POST /api/v1/supplier-invoices` : add a file (raw body, `x-file-name`, `x-source: scan`); 200 with `duplicate` when it is already there
- `PUT` and `DELETE /api/v1/supplier-invoices/:id/reading` : save corrections; drop them and read again
- `POST /api/v1/supplier-invoices/:id/layout` : which column is which, for this and later invoices with the same headings. `refused: true` when the reader does better without them (`readsBetter` in `lib/invoice-table.js`): then they are neither used nor kept
- `POST /api/v1/supplier-invoices/:id/read-ai` : read with the company's own AI account (20 a minute, under its monthly cap)
- `POST /api/v1/supplier-invoices/:id/file` : file as a bill; `force` when something is still open
- `POST /api/v1/supplier-invoices/:id/restore` : put back one taken off the list, or one whose bill is void; lines without a part number get today's reading (`fillUnread`)
- `GET /api/v1/supplier-invoices/files`, `GET .../files/:id` : the files added and the invoices of one
- `POST .../files/:id/remove`, `POST .../remove` (`{ ids }`, up to 500) : take them out. One on the list comes off it, a filed one has its bill
  voided; one that is paid, billed to a customer or in a closed month stays, and the answer says why (`kept`). Nothing is erased. Audited
- `POST .../files/:id/restore` (`{ ids }` or all) : back on the list and read again
- `GET /api/v1/supplier-invoices/setup`, `DELETE .../layouts` : what Setup shows; forget a layout
- `POST` and `DELETE /api/v1/supplier-invoices/folder-keys[/:id]` : Windows helper keys, owner or admin, audited
- `POST /api/v1/supplier-invoices/folder` : the Windows helper. `Authorization: Bearer ftf_...`, checked before the
  body is read; 60 a minute. The key can only add files; it reads nothing back
- The list and the originals come from `/api/v1/supplier-mail` ([purchasing](purchasing.md))
- MCP: `part_prices` and `job_parts` ([ai/mcp.md](../ai/mcp.md))

## Code
- `electrical-app/js/modules/parts.js` : routes and tabs
- `electrical-app/js/lib/parts-files-ui.js` : the files, one file, and the remove dialog the list also uses
- `electrical-app/js/lib/parts-pay.js`, `parts-pay-ui.js` : To pay. Marking paid writes `status` and `payment` (`date`, `method`, `number`) on the
  bill and nothing else, so it works in a closed month. A bill an Accounting payment run paid (`payment.paymentId`) is undone there. With
  QuickBooks connected (`billPaidBy` in `qbo-ui.js`) nothing can be ticked: QuickBooks says what is paid
- Due date when filing: the one printed, else from the terms printed on it (NET30, NET EOM, NET EONM), else from `vendors.terms`
  (`dueFromTerms()` in `purchasing.js`), else the invoice date. Changing a supplier's terms moves unpaid invoices that had no date of their own
- The same invoice twice on the list (Excel and PDF): `duplicateOf()` in `supplier-mail.js` keeps the copy with fewer open questions, then the PDF;
  one a person corrected or filed always stays. The other is a double, and comes back when the kept one is removed
- EECOL's Excel export: `totalsBeside()` in `invoice-table.js` ends the items at the first total standing beside the "pay before" box
- `electrical-app/js/lib/parts.js` : pure logic: part identity, unit prices, purchases, changes, savings, job totals, splitting
- `electrical-app/js/lib/invoice-table.js` : reads any item table from its headings; `solveLine()` checks quantity x price = amount
- Hard layouts `invoice-table.js` handles: headings stacked over 3 to 5 rows and in two languages (Anixter), a description
  under the part number, prices per KM, and bold printed as the same text twice at the same place (EECOL):
  `overprinted()` drops the second copy, in `pdf-text.js` for new files and in the reader for files already stored
- Charges after the sales total (freight, reel charges, reel deposits, duty) go in `charges[]`, never as items;
  `reelsToCharge()` moves a reel line there when the totals say it is a charge. `checkTotals()` in `lib/supplier-mail.js` takes
  the total that adds up, so a "sales total" before tax is the subtotal
- `productNo()` in `lib/parts.js`: Anixter's "IO-..." numbers belong to one order, so its own product number is used for history
- US invoices: the bill is kept in Canadian dollars with `source.currency`, `source.rate` and `source.originalCents`; `usTotal()` in
  `parts-ui.js` writes the US amount on the filed list and the invoice.
- `electrical-app/js/lib/invoice-fields.js` : supplier, number, date, PO, currency, totals, letterhead; tells an order
  confirmation from an invoice; `splitPages()` finds several invoices in one PDF
- `electrical-app/js/lib/parts-overview.js`, `parts-overview-ui.js` : totals and charts for the overview
- `electrical-app/js/lib/parts-charge.js`, `parts-charge-ui.js` : cost plus markup into a customer invoice (`tm.billLineIds`,
  `tm.historyLineIds` mark what was billed); **Parts bought** in the invoice editor
- `electrical-app/js/lib/parts-copy.js` : the copy on the company's own drive (File System Access API)
- `electrical-app/js/lib/parts-review.js` : the reading as a draft a person edits, and what is still open; `jobsForPo()` finds the
  job earlier invoices with the same PO went to (worked out on the device from `bills.source.po`, so it is never stale). An
  emailed invoice is still filed by itself only when the PO names the job. A PO that only says SHOP or Stock is for the shop:
  it never picks a job unless one is called exactly that (`stockPo()` in `lib/supplier-mail.js`)
- `electrical-app/js/lib/parts-history.js` : past purchases from a spreadsheet; `linkProjects()` takes each line's project
  from another sheet by line ID (a heading ending in ID or Key, one value per line), never by position;
  `sameLists()` turns a repeated sheet off and `onlyHere()` finds the invoices only that sheet has
- `electrical-app/js/lib/parts-{inbox,invoice,item,jobs,setup}-ui.js`, `parts-ui.js` : the screens and shared pickers; `css/parts.css`
- `electrical-app/js/lib/parts-folder.js` : the watched folder in the browser, and the Windows helper script
- `electrical-app/js/lib/apex.js`, `electrical-app/vendor/apexcharts-4.7.0/` : ApexCharts 4.7.0 (MIT), loaded when a chart is
  drawn. Later major versions are not MIT; read its README before upgrading
- `server/src/services/supplier-invoices.js` : receiving files, saving readings, layouts, folder keys
- `server/src/services/invoice-split.js` : one entry per invoice when a file holds several (up to 200)
- `server/src/services/fx.js` : the Bank of Canada's US dollar rate for a date. Only the date goes out
- `server/src/services/invoice-ai.js` : reading a picture with Claude, ChatGPT or Gemini on the company's key
- `server/src/services/supplier-mail.js` : reading and filing, shared with emailed invoices
- `server/src/email/{pdf-text,sheet-text,sheet-worker,file-kind}.js` : PDF rows with positions, spreadsheets in a
  worker thread, telling a file by its first bytes
- `server/src/ai/tools/parts.js` : the two MCP tools

## Data
- No second copy of the prices: they are worked out from `bills` (and `priceHistory`) on the device. Correct a bill and
  every price and job total follows
- `parts-ui.js` keeps the worked-out prices until a bill, item, supplier or import changes (`store.revision()`), so changing
  screens costs nothing. Measured on a desktop: 5,000 invoices (60,000 lines) and 8,000 items take 0.6 s the first time, a
  job's page 22 ms. The lists are shared and read only: sort a copy
- A part is a price-book item, or a supplier's part number until someone adds it. `items.supplierParts` holds the numbers
  suppliers know an item by; `items.mergedInto` follows a merge
- `bills.lines[]`: `itemId`, `partNo`, `uom`, `price`, `per`, `jobId`. A line without `jobId` is on the bill's job
- `priceHistory` (synced): imported purchases, 200 rows a record. They never touch the books
- `supplier_emails` holds every invoice waiting or done, whatever way it came (`source`: email, upload, scan, folder)
- `supplier_layouts` : remembered columns. `supplier_folder_keys` : helper keys, stored as SHA-256
- Migrations `0192_supplier_uploads.sql`, `0193_price_history.sql`, `0195_invoice_parts.sql`. Originals are in `MAIL_DIR`
- Settings: `settings.parts.jobPerItem` (new invoices open per item; the office may change it), `settings.parts.aiProvider`,
  `settings.parts.aiAuto` (settings permission only)
- Environment: `SUPPLIER_UPLOADS_PER_DAY` (500 a company), `AI_INVOICE_MODEL`, `AI_INVOICE_EFFORT`, `OPENAI_INVOICE_MODEL`

## Permissions
- `perm: 'invoices'` (owner, admin, office). Electricians never receive a cost: bills and price history don't sync to them
- Switch `parts` in `electrical-app/js/lib/modules.js`; preset "Parts and job costs only"
- Plan: `parts: 'starter'` (every plan) until Kelvin sets a price. With it on, suppliers, bills and price-book items can be
  written on every plan; purchase orders and stock stay on theirs. Jobs keep their own plan, so putting parts on a job
  needs a plan with jobs

## Tests
- Unit: `electrical-app/tests/parts.test.mjs`, `parts-pay.test.mjs`, `parts-overview.test.mjs`, `parts-review.test.mjs`, `supplier-mail.test.mjs`, `imports.test.mjs`
- Server: `server/test/invoice-reader.test.js`, `supplier-invoices.test.js`, `supplier-invoice-parts.test.js`, `supplier-mail.test.js`, `mcp.test.js`
- E2E: `electrical-app/tests/e2e/parts.e2e.mjs <folder> invoices`, `projects`, `activity`, `shelf` and `pay` (run side by side)

## Related docs
- [Supplier invoices](../office/supplier-invoices.md), [Supplier invoices by email](../office/supplier-email.md), [Job costing](../office/job-costing.md)
- Modules: [purchasing](purchasing.md), [inventory](inventory.md), [pricelists](pricelists.md), [jobs](jobs.md), [integrations](integrations.md)

## Known gaps / next upgrades
- Checked on real invoices from Anixter, EECOL and three other suppliers. Real files from Westburne and
  Cobbe's are still needed. Invoices filed before v0.35.3 keep what was read then; one that was taken off the list is read again
  when it is put back
- EECOL prints a discount for paying early (2%, by the 10th of the next month). To pay does not work it out
- AI reading is tested against stand-in servers, not yet with a real Claude, ChatGPT or Gemini key
- Old `.xls` files are refused with a message to save as `.xlsx`; Word files are not read
- A PDF is read to page 400 (`MAX_PAGES`); the rest shows on the list as one entry, not read
- The copy on a drive needs Chrome or Edge on a computer with Fishtape open. It is a copy: Fishtape does not run from it
- Browser folder watching needs Chrome or Edge on a computer with Fishtape open. The helper is for Windows only
- The in-app assistant can't read parts and prices; that waits on the open question about purchasing records (BACKLOG)
