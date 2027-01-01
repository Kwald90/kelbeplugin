# Progress log

Newest first. One entry per change that shipped: date, module(s), what changed, commit or tag,
where it is deployed, and what is still open. Module names link to [docs/modules](modules/README.md).

History before 2026-12-01 was rebuilt from `git log --first-parent` and the release tags on the
main line. Those entries do not record where each release was deployed; the tag is the release.
Small patch series (v0.11.x, v0.14.x) are grouped into one entry.

## Open

- Accounting ([design](releases/accounting-gl.md)): budgets and comparatives, payroll posting, cut-over; cheque
  MICR/alignment, EFT bank files, partial payments in a run.
- Photo checklists: push notifications to the phone (needs Apple push), per-item numbering ("box 17 of 40").
- Watch-a-worker notifications (follow one person's clock-ins, tasks and tickets).
- HQ improvements ([hq](modules/hq.md)).
- Off-site backups: copy the production backups off the server and prove a restore
  ([deploy](modules/deploy.md), [offsite backups runbook](runbooks/offsite-backups.md)).

## 2027-01-01

- **Terms of Service published** (site, [billing](modules/billing.md)). v0.40.1. fishtapehq.com/terms is now the full agreement, in plain words:
  trial and $1 deposit, renewing and cancelling, whose data it is, checking calculators and AI, QuickBooks, the iPhone app, liability
  (3 months of fees, at least $100), Alberta law. Reviewed by two AI agents (facts against the code, Canadian law), not by a lawyer. The
  privacy policy now says the activity log is kept for a year and that the assistant can read records from QuickBooks. Sign-up refuses
  Quebec until the terms exist in French, and the welcome email gives a yearly plan its yearly price. Live 2027-01-01 22:35 UTC (`f78ac823c`), web only. Open: see docs/BACKLOG.md.
- **A real cost report for a job, and printing that works from a phone and in dark mode** ([parts](modules/parts.md)). v0.40.0. Print on a
  job's breakdown gives a project cost report: total, how it adds up, by supplier, by month, labour and travel on their own, every part and
  every invoice, each section adding up to the cent. Printing from the browser's own menu gives the same report. Two faults fixed for every
  screen: dark mode printed near-white text on white paper (dark colours are now `@media screen` only, in `tools/gen-tokens.mjs`), and on
  iPhone, iPad and Android browsers the print copy was taken away after half a second, before the phone had laid it out, so the screen was
  printed instead. All print copies now go through `lib/print-copy.js`. The breakdown also shows labour and travel apart from parts.
  Live 2027-01-01 20:09 UTC (`0b79a7d11`), on TestFlight as build 20270101.2009. Open: not yet printed from a real iPhone or iPad.

## 2026-12-31

- **To pay: tick fifty invoices and mark them paid** ([parts](modules/parts.md), [purchasing](modules/purchasing.md)). v0.39.0. Parts & prices has
  a **To pay** list: every unpaid supplier invoice by supplier, tick one, a supplier, the next 50, everything, a Shift range, or the numbers
  pasted from a statement, then mark them paid together with a date, how and a cheque number. Undo right after; **Paid** puts any of them back.
  One invoice can be marked paid on its own page, where its due date and each item's part number and description can now be edited too.
  Terms printed on an invoice (NET30, NET EOM, NET EONM) set its due date; before, only a printed date did. A supplier's terms can be set from
  the list. A bill marked paid by card is booked against the card, not the bank. The Windows folder helper asks Windows for UTC itself:
  on one PC the conversion was an hour out on December 31, and new files waited an hour. Open: EECOL's early-payment discount isn't worked out.
  Live 2027-01-01 07:35 UTC (`556b8e2b6`), on TestFlight as build 20270101.735.

## 2026-12-30

- **HQ can edit a company's people** ([hq](modules/hq.md)). v0.38.0. The Members table on a company's page has **Edit** (role, sign-in on or
  off, remove) and **Add member**. HQ admins only, and the company sees each change in its own log. Same rules as the app's Team screen, now
  shared in `services/members.js`: a company keeps an active owner, and whoever leaves is signed out there. HQ staff accounts are never added
  or raised this way. Plan and features now says that the plan only allows a feature and the company turns it on in Settings, Modules.
  Live 2026-12-31 03:37 UTC (`8ccaa4707`). Nothing in the iPhone app changed, so no TestFlight build.

- **An invoice put back reads its descriptions; picked columns can't make a reading worse** ([parts](modules/parts.md)). v0.37.2.
  An invoice filed before v0.35.3, voided and put back, kept the old reading: only an order code on each item. Picking the columns by hand
  then read one item of five, and would have been used on every later invoice with those headings. Put-back now fills in part numbers and
  descriptions the older reader missed and keeps the jobs. Picked columns are used only when they read at least as well as the reader does
  alone. **More** always offers **Read it again**, and the column screen starts from the headings Fishtape uses.
  Live 2026-12-31 03:12 UTC (`ed87147f4`), and on TestFlight 1.0 (20261231.313). Open: a filed invoice's part number can't be edited, bills are
  marked paid one at a time and only in Purchasing, and NET30 on some invoices isn't read as a due date.

## 2026-12-29

- **AR tape works without a flat surface** ([wireruns](modules/wireruns.md), [measure](modules/measure.md), [mobile](mobile/README.md)).
  In a smithy the iPhone's AR tape never found a surface, and the Add button stayed hidden until it did. The controls now come up as soon as
  the phone is being tracked. With no flat surface it uses the LiDAR distance, then the rest of a known wall, then the details it is
  tracking (the last two are marked rough). New: a **Light** button, plain help after 7 seconds, **Start over** and **Type the length**. No
  point can be added while the phone has lost its own position. No migration. v0.37.1. Open: try it on a real phone; the Simulator has no AR.
  Live in production 2026-12-29 (`b3127bb54`), exposure gate passed on every host. TestFlight 1.0 (20261230.409).
- **What needs you is first, in red** ([today](modules/today.md), [dashboard](modules/dashboard.md), [notifications](modules/notifications.md)).
  Today had no notifications at all (a link to the dashboard as its last row; the bell sat under More on phones and at the foot of the
  sidebar), and unread ones had an amber dot. **Needs you** is now the first thing on Today and on the dashboard: follow-ups that are due,
  overdue invoices, blocked tasks, time to approve, licences, permits and tickets running out, late tools, then unread notifications. Each
  has a red mark, the total is in red, and the Today tab shows the same number. A row goes when it is done or read, and nothing is listed
  twice. The bell is in the title bar on phones and at the top of the sidebar. A follow-up opens its lead. The crew no longer sees each
  other's expiring tickets. No migration. v0.37.0.
  Live in production 2026-12-29 (`dc183c9c7`), exposure gate passed on every host. The first deploy try stopped before the migrations on a
  busy Docker mount; the second went through. TestFlight 1.0 (20261229.1803).
- **Take a file of supplier invoices out again, whole or in part** ([parts](modules/parts.md)). Someone added the same invoices as Excel and
  as PDF and had no way back. **Files** on Parts & prices lists every file added; open one to remove all of it or only the ticked invoices,
  and to put them back. **Select** does the same on the list. Filed ones have their bill voided; paid, billed on or closed-month ones stay,
  with the reason. The same invoice in two files now counts once: the copy that adds up is kept, then the PDF, and the other comes back if
  that one is removed. EECOL's Excel export reads right: the "pay before" box beside the totals was taken for items (124 of 134 real invoices
  did not add up; now all lines check and 127 add up, the other 7 leave a battery fee out of the total in the Excel file itself).
  No migration. v0.36.0.
  Live in production 2026-12-29 (`d9eccb496`), exposure gate passed on every host. TestFlight 1.0 (20261229.1622).
- **Anixter and EECOL invoices read whole** ([parts](modules/parts.md)). On Anixter the description, the unit price and the unit were
  missed and the total was the one before tax; on EECOL every bold item line was missed or doubled, because the PDF prints bold text twice
  at the same place. Both now read from headings to amount due. Reel charges and other extras after the sales total are read as charges
  with their own name, and **Other** beside Tax and Freight adds one by hand. A line with only a part number says "Add a description".
  Checked on 163 real invoices from the two, 134 of them in one EECOL PDF: all 163 add up, and 577 of 582 lines check (the other five
  are printed a few cents off). Of the 93 read before, none added up. Bills already filed are not changed.
  A PDF was read to page 80 and the rest left out without a word; now 400 pages are read and anything beyond is shown on the list. Dropping
  a file with several invoices in it again brings in the ones that are missing or were taken off the list. No migration. v0.35.3.
  Live in production 2026-12-29 (`8a00f025f`), exposure gate passed on every host. TestFlight 1.0 (20261229.1528).

## 2026-12-27

- **Money shows in Canadian dollars unless the company picks another currency** ([parts](modules/parts.md), [settings](modules/settings.md)).
  A company that had never saved its Defaults page saw "US$" on every amount: the app's own fallback was US dollars since the first
  version. Only the label was wrong; saved amounts were right, and US supplier invoices were converted at the day's rate. The app now falls
  back to Canadian dollars and redraws when the currency changes on another device. The server gives every settings row a currency
  (migration 0198, which also fills in older rows), so iPhone builds already installed or in review show it right too. An invoice that came
  in US dollars shows its US amount on the filed list, and its items say so in their price history. v0.35.2.
  Live in production 2026-12-27 (`a60763598`), exposure gate passed on every host. TestFlight 1.0 (20261227.1448); the App Store review
  keeps build 20261227.450.

## 2026-12-26

- **The privacy policy is published** ([mobile](modules/mobile.md)): https://fishtapehq.com/privacy replaces the draft with the full policy,
  written from what the code does, with Kelvin's yes. Run by True Collar Built, privacy officer Kelvin Waldner,
  support@inbox.fishtapehq.com. It is now in the sitemap and open to search engines. New sign-ups store the privacy version 2026-12-27
  (`PRIVACY_VERSION` in `signup.js`), apart from the terms, which are still a draft. No migration. v0.35.1.
  Live in production 2026-12-26 (`a2a6e68a5`), exposure gate passed on every host. Site and server only, so no new TestFlight build.
- **Fishtape 1.0 is with Apple** ([mobile](modules/mobile.md)): build 20261227.450 submitted for review 2026-12-26, status Waiting for
  Review, Canada only. Privacy answers published (15 data types, none used for tracking). It goes live on its own once Apple approves it
  (Kelvin's choice, set 2026-12-27). Open: the terms page is still a draft.
- **The app asks before anything goes to an AI company, and links to the privacy policy** ([assistant](modules/assistant.md),
  [mobile](modules/mobile.md)). Without a key of its own, a company's assistant runs on Fishtape's Google Gemini key, and walkthrough
  transcription always does; nobody was told. Each person is now asked once per AI company (Google, Anthropic, OpenAI) before the
  assistant, a transcription or a scanned invoice sends anything, with who gets it and what is sent; Account has a switch for each.
  Apple requires this (guideline 5.1.2) and a policy link inside the app (5.1.1): it is on the sign-in screen and in Account. The app
  gave support@ and setup@fishtapehq.com, which cannot receive mail (the domain has no mail server); it now gives
  support@inbox.fishtapehq.com, which does. No migration. v0.35.0.
  Live in production 2026-12-26 (`a2f9c806a`), exposure gate passed on every host. TestFlight 1.0 (20261227.450), attached to the
  App Store draft.
- **Fishtape's emails arrive from "Fishtape HQ", not "no-reply"** ([email](modules/email.md)).
  HQ had the sender saved as a bare address since 2026-11-02, which overrode the name in the server settings, so mail apps showed
  "no-reply" on every invite, sign-in and alert email. A sender without a name now always gets one: Fishtape HQ for our own mail, the
  company's name for a company that saved only its address. No migration. v0.34.3.
  Live in production 2026-12-26 (`bc4e1e4dc`), exposure gate passed on every host. Server only, so no new TestFlight build.
- **Emails to customers look like they come from the company** ([email](modules/email.md), [tickets](modules/tickets.md), [invoices](modules/invoices.md)).
  They were plain text on a bare page. Ticket copies, written notices, statements, invoices, estimates and reminders now carry the
  company's logo, the number that matters in large type, tables for the work and the account, a Pay online button when an invoice
  can be paid online, and the contact details. Sales follow-ups stay plain. Fixed on the way: a written notice for a ticket nobody
  signed printed "I confirm the work..." as if somebody had; it now says the agreement was not signed. No migration. v0.34.2.
  Live in production 2026-12-26 (`a7fdb31c6`), exposure gate passed on every host; TestFlight 1.0 (20261226.2222).
- **The office can email ticket copies, written notices and statements** ([tickets](modules/tickets.md), [invoices](modules/invoices.md)).
  The buttons were there and answered 404: the routes were never registered. Now on, with a limit of 200 a day for a company,
  a question first that shows the address, and a proper ticket copy (who, when, which job). A payment lifts a customer's hold.
  Nothing goes out unless the company has connected its own email. The three emails were sent to Kelvin to look at. No migration. v0.34.1.
  Live in production 2026-12-26 (`b3d0d6e33`), exposure gate passed on every host; TestFlight 1.0 (20261226.2010).
  Open: automatic reminders, automatic ticket copies and refusal notices are still not scheduled; Kelvin decides.
- **Shelf stock, a shopping list and a toolbox** ([shelf](modules/shelf.md), [toolbox](modules/toolbox.md), [parts](modules/parts.md)).
  File a supplier invoice and the items without a job go on the shelf at the price paid; take two for a repair and the
  shelf goes down by what the job goes up, and billing that job includes them once. Items have an aisle, row and bin, print
  QR labels, and go on the shopping list by themselves when they run low. The toolbox keeps each tool's serial number, invoice
  and warranty, and which job or person has it; a list pasted from notes, or in the iPhone app a picture of the plate, fills it in.
  Fixed on the way: "Receive a delivery" answered 404 in production (its route was never registered); an invoice with PO "SHOP"
  could go on a job with "shop" in its name; a new job could get a number another job already had. Migration 0197. v0.34.0.
  Live in production 2026-12-26 (`c4c10c990`), exposure gate passed on every host; TestFlight 1.0 (20261226.1928).
  Open then: `tickets.js` and `receivables.js` were not registered either (on since v0.34.1); `reports.js` still isn't, nothing calls it.

- **One invoice, several jobs, in plain sight** ([parts](modules/parts.md)). Putting single items on different jobs was already
  possible, but as a small chip below the fold, and people missed it. The invoice now starts with **One job** or **Choose per
  item**; per item, every line has a full-size job button and the page shows what each job gets. Several items can be ticked
  and moved together after filing too. Setup has a switch for how new invoices open, which the office may change. A PO that
  names no job now follows the last invoice with the same PO. The AI switches in Setup no longer look usable to people whose
  change the server refuses. No migration. v0.33.1.
  Live in production 2026-12-26 (`f67cb1bf6`), exposure gate passed on every host; TestFlight 1.0 (20261226.1825).
- **HQ shows who uses the app and where they get stuck** ([activity](modules/activity.md)). The audit log only had sign-ins and
  saves. The app now also notes the screens people open, the buttons they press, error messages, dead ends, searches that
  find nothing and going in circles, and HQ has a Customer activity page: everybody, then one person step by step, with
  what they could open and never did. Never what is typed. People are told once and can turn it off in Account, which
  deletes it; kept 90 days; HQ opening a person is in that company's audit log. Migration 0196. v0.33.0.
  Live in production 2026-12-26 (`31f85807c`), exposure gate passed on every host; TestFlight 1.0 (20261226.1652).
  Open: the privacy notice and the App Store privacy answers must mention it before either is published.
- **A backup sheet no longer hides purchases that are nowhere else** ([parts](modules/parts.md)). Importing a workbook turned
  off a sheet that repeats another one, and said nothing when that sheet also held newer invoices. Those invoices are now
  found, shown with their count, dates and total, and brought in unless someone says no. Lines that disagree with the main
  sheet, or have no invoice number, are left out with a warning. A backup that is mostly new was also counted twice where
  the two overlap; now it is not. v0.32.4.
  Live in production 2026-12-26 (`fb76a3770`), exposure gate passed on every host; TestFlight 1.0 (20261226.922).
- **Parts & prices matches projects by line ID when they are on a sheet of their own** ([parts](modules/parts.md)). Some
  people keep a list of purchases and, on another sheet, the project of each one. The import now joins the two by the line's
  ID and says how many lines show another project beside them (a formula that copies "the same row" goes wrong as soon as
  either sheet is sorted). It also shows the total before tax, says how many lines had nothing shipped, and folds the sheets
  that aren't purchases into one row. Invoices whose labels are in English and French together ("INVOICE NO / NO DE FACTURE")
  now give their number, date and PO, and a price per KM counts metres. v0.32.3.
  Live in production 2026-12-26 (`1ccc7eb73`), exposure gate passed on every host; TestFlight 1.0 (20261226.656), which is
  not yet the build attached to the App Store version.
  Open: original EECOL and Anixter files; the layouts were tested with made-up ones.
- **App Store listing filled in, not submitted** ([mobile](modules/mobile.md)). Version 1.0 with build 20261226.558: text,
  category, age rating, price (free), Canada only, privacy answers (saved, not published), review notes, and screenshots
  from the real app with a made-up company (7 iPhone at 6.9" and 6.3", 6 iPad at 13"). Release is manual after approval.
  Apple still asks for: copyright, content rights, a public privacy policy address, publishing the privacy answers, a
  reviewer sign-in and a review contact. The draft privacy notice wrongly said Fishtape keeps no health information;
  injury reports do. Both that draft and the data processing addendum's now say so. Open:
  a lawyer's review of both and the company's legal details.

## 2026-12-25

- **Parts & prices reads real invoices without AI, and runs projects from invoice to customer bill** ([parts](modules/parts.md)).
  Supplier, number, date, PO, taxes and totals come from the page itself; several invoices in one file are split; order
  confirmations are marked; US dollars use the Bank of Canada's rate or your own. New: Overview, projects and suppliers from
  a workbook, billing a job's parts at cost plus markup, and a copy of every invoice on the company's own drive. The company
  logo now prints on documents. Fixed: an invoice with no printed subtotal never added up after a correction. The iPhone app
  no longer offers plans for sale (Apple's rule). Migration 0195. v0.32.0, production and TestFlight 1.0 (20261226.534).
  v0.32.1: amounts beside short bars are readable, and the "Parts and job costs only" preset includes customer invoices.
  v0.32.2: twelve screens could print the word "null" where an optional block was missing (Wire runs with no runs, Parts
  for staff who can't edit, job costs, settings and others); fixed, with a test that stops it coming back. Production (0aac75d, 2026-12-26) and TestFlight 1.0 (20261226.558).
  Open: real EECOL and Anixter files, a first reading with real AI keys, the price.
- **TG Electric is off Fishtape's web server** ([deploy](modules/deploy.md)). It has its own container, files, image name and
  nightly backup on the box; Fishtape's nginx, settings and setup guide no longer mention it. Rate limits and sign-in
  lockouts now count each visitor's own address (every visitor used to be 127.0.0.1). v0.31.0, production.
  Open: the test site still lives at tgelectrical.truecollarbuilt.com. v0.31.1: `install-nginx.sh` no longer undoes a good
  install when its last check stops reading early.
- **Parts & prices: any supplier's invoice into parts, prices and job costs** ([parts](modules/parts.md), how to use it in
  [office/supplier-invoices.md](office/supplier-invoices.md)). Drop in PDFs, Excel, CSV or photos, scan with the phone, or
  watch a folder. Invoices are read from their own headings with no template per supplier; unknown headings are asked
  about once and remembered. A person checks and files, whole or line by line on several jobs. Every part's price over
  time by supplier (ApexCharts 4.7.0, self-hosted), what went up, who charged less, and each job's cost breakdown. Past
  purchases import from a spreadsheet. Scans can be read on the company's own Claude, ChatGPT or Gemini key, under its
  monthly cap. Stays quick with years of invoices: prices are worked out once and kept until something changes. Connected apps get `part_prices` and `job_parts`. Migrations 0192 and 0193. On every plan until Kelvin sets a
  price, which also opens suppliers, bills and price-book items on the lowest plan. v0.31.0, production.
  Open: real invoices from the suppliers, a first reading with real AI keys, the price.
- **Connect Claude and ChatGPT with your Fishtape login** ([connectors](modules/connectors.md), how it works and the
  publishing checklist in [ai/connectors.md](ai/connectors.md)). Anyone can add `https://app.fishtapehq.com/api/mcp` in
  Claude, ChatGPT or another MCP app, sign in as usual and pick read only or read and write. New consent page and a
  Connected apps screen (`#/mcp`) with last used and Disconnect; owners and admins see everyone's. OAuth with PKCE,
  audience-bound one-hour tokens, rotating refresh tokens, stored as hashes; the person's current role is the ceiling;
  a connection can't delete, record payments, change settings or cause a message to a customer. MCP 2026-07-28 next to
  the older versions; every tool has its hints. API keys work as before. `mcp` is on every plan until Kelvin sets a
  price; `api` keys stay on Business. Migration 0194. nginx: `/.well-known/oauth-*` goes to the API, and `/api/mcp`
  and `/api/oauth/token` have their own rate zone; the exposure check covers them. v0.31.0, production.
  Open: a first connection from the real Claude and ChatGPT, the public privacy and help pages, the directory listings.

## 2026-12-04

- **Accounting: pay bills, bank reconciliation, tax returns, year-end close** ([ledger](modules/ledger.md),
  [design](releases/accounting-gl.md)). New tabs Pay bills (AP aging, cheque/EFT runs, printed cheques and
  remittances, void), Bank (statement import CSV/OFX, auto-match, ticks, record fees, finish/reopen) and Tax
  (GST/HST, PST, QST returns from the ledger, file, pay, undo); year-end close in Setup. While QuickBooks Online
  is connected it keeps paying bills. Migration 0190 (`gl_payments`, `gl_bank_lines`, `gl_recs`, `gl_cleared`,
  `gl_tax_returns`). Owner/admin with two-step sign-in for every write, all audited. v0.30.0, production.

## 2026-12-01

- **Accounting: a general ledger in Fishtape** ([ledger](modules/ledger.md), design and status in
  [releases/accounting-gl.md](releases/accounting-gl.md)). Chart of accounts (contractor default, QuickBooks
  account-list import), automatic double-entry postings from invoices, payments, bills and receipts (edits and
  voids reverse; append-only, balance checked by the database), manual and opening entries (QuickBooks trial
  balance import), trial balance, P&L, balance sheet, account detail, KPIs. Migration 0189. v0.29.0.
- **Master-rule fixes found by the docs pass** ([walkthroughs](modules/walkthroughs.md), [deploy](modules/deploy.md)).
  AI walkthrough transcription now has a cap (WALKTHROUGH_TRANSCRIBE_PER_DAY per company per 24 h, default 20,
  then 429; rule C.3; test `server/test/walkthrough-transcribe-cap.test.js`). The staging deploy's exposure gate
  now fails the deploy (records `exposure_failed`, exits 1) instead of only warning (rule A.3).
  Still open: control panel bill-of-materials costs (`components[].unitCents`) are visible to field roles
  (MONEY_FIELDS can't name array items yet); tickets send route not registered; public booking ignores plan and
  module switch; API-key reads not plan-limited (see each module file's Known gaps).
- **Photo checklists for permits and QC** ([jobs](modules/jobs.md), [files](modules/files.md),
  [compliance](modules/compliance.md); guide [field/photo-proof.md](field/photo-proof.md)). A job asks for
  proof photos ("at least 10 of the 40 boxes before cover-up"); the crew shoots them online or offline into
  the job's Photos folder with caption, time, place and who took it; foremen review (OK / flag, the photo's
  taker is notified); a permit package prints them; a passed inspection is refused while its checklist is
  short unless waived. Migrations 0187 (photo_requirements) and 0188 (proof columns on files). Not yet on
  the production server.
- **QuickBooks Online import: suppliers and employees** ([import](modules/import.md),
  [quickbooks](modules/quickbooks.md)). New import presets for QuickBooks Online supplier and
  employee exports, and a step-by-step guide: [office/quickbooks-import.md](office/quickbooks-import.md).
  Commit `2ccf264`. Pushed and in a TestFlight build. Not yet on the production server.
- **Email receiving on** ([email](modules/email.md)). `inbox.fishtapehq.com` MX points to SendGrid
  Inbound Parse, which posts to the signed inbound webhook. The secrets are saved in HQ platform
  keys. Server configuration only, no code change.
- **iOS edge swipe back** ([mobile](modules/mobile.md)). Swipe in from the left edge to go back
  (and from the right edge to go forward), like Safari. Commit `ab11b87` (committed 2026-11-29).

## 2026-11-29

- **v0.27.0** ([purchasing](modules/purchasing.md), [email](modules/email.md)). Supplier invoices
  by email: EECOL invoices are matched to the PO and filed to the job; the stop time follows the PO.
  The inbound mail webhook now requires a signature. See [office/supplier-email.md](office/supplier-email.md).
- **v0.26.1** ([security](modules/security.md)). The company audit log is always reachable for
  owners; the public site phone menu no longer overflows; e2e fixes.
- **v0.26.0** (all screens, [time](modules/time.md), [tickets](modules/tickets.md),
  [reports](modules/reports.md), [monthend](modules/monthend.md)). Apple-style redesign of every
  screen. Automatic day: home, site and supplier geofences, km, auto clock. Field tickets, job
  costing reports and month-end are registered and reachable.

## 2026-11-25

- **v0.25.0 to v0.25.2** ([schedule](modules/schedule.md), [files](modules/files.md),
  [drawings](modules/drawings.md), [bending](modules/bending.md), [calcs](modules/calcs.md),
  [panels](modules/panels.md), [wireruns](modules/wireruns.md), [deploy](modules/deploy.md)).
  Schedule day/week/month views with start and end times; app-wide "Working on" job filter and
  most-used ordering; Drive-style Files with AI filing; drawing smoothness, colours and gestures;
  calculator and bending picture cards; AR wire-run video with resumable upload; TG panel sheet
  with .xlsx import/export; job-site video served through signed short-lived links.
  Deploy kit for the dotmoose VPS: host profile, container nginx, exposure gate fails the deploy.
  v0.25.1 and v0.25.2 fixed redirects and the container nginx config behind the front door.

## 2026-11-11

- **v0.24.3 to v0.24.7** ([assistant](modules/assistant.md), [import](modules/import.md),
  [hq](modules/hq.md), [mobile](modules/mobile.md)). Gemini retries and model fallover on 503;
  `cec_lookup` tool for the assistant; Xero and Sage import presets; HQ create-company drops the
  retired Enterprise plan. First Android APK builds (android-v0.24.3, v0.24.6, v0.24.7 with
  `allowBackup=false`). Compliance tasks and an HQ-only API process mode (commit `73c1f19`).

## 2026-11-10

- **v0.23.1 to v0.24.1** ([assistant](modules/assistant.md), [calcs](modules/calcs.md)). AI shows
  the real upstream error; default Gemini model moved off the retired 2.5; Gemini 3.x tool-loop fix.
  v0.24.0: calculators grouped into a hub with a jump picker.

## 2026-11-09

- **v0.23.0** ([measure](modules/measure.md)). AR tape area and perimeter mode.
- **v0.21.0, v0.22.0** ([measure](modules/measure.md), [assistant](modules/assistant.md)). AR tape
  as its own feature with saved measurements; AI provider toggle (Claude, Gemini, auto).
- **v0.20.0, v0.20.1** ([assistant](modules/assistant.md)). Assistant on Gemini through a provider
  adapter, re-enabled; navigation crowding hotfix.
- **v0.19.0** ([dashboard](modules/dashboard.md), [onboarding](modules/onboarding.md)). Global
  quick-find search and a guided residential set-up step.
- **v0.18.0** ([getpaid](modules/getpaid.md)). Get paid: quote, sign, invoice, pay in one flow.
- **v0.17.0** ([servicerequests](modules/servicerequests.md), [memberships](modules/memberships.md)).
  Residential service lane: online booking and its inbox, ETA and review emails, membership plans.
- **v0.16.0** ([faverification](modules/faverification.md), [irinspection](modules/irinspection.md),
  [rfis](modules/rfis.md), [submittals](modules/submittals.md),
  [drawingrevisions](modules/drawingrevisions.md), [procurement](modules/procurement.md),
  [calcs](modules/calcs.md)). Wave 2: fire-alarm S537 verification, IR inspection, RFI and
  submittal logs, drawing register, procurement log, solar/ESS/generator calculators.
- **v0.15.0** ([punchlist](modules/punchlist.md), [dailylog](modules/dailylog.md),
  [controlpanels](modules/controlpanels.md), [calcs](modules/calcs.md),
  [servicerequests](modules/servicerequests.md)). Wave 1: engineering calculator pack, control
  panels, service-request foundation, punch list and daily log; service worker cache v66.

## 2026-11-02 to 2026-11-07

- **v0.14.0 to v0.14.22** ([inventory](modules/inventory.md), [labour](modules/labour.md),
  [estimates](modules/estimates.md), [bending](modules/bending.md),
  [walkthroughs](modules/walkthroughs.md), [dashboard](modules/dashboard.md)). Inventory
  auto-reorder, QR stickers and barcode scanning; certified payroll export; opt-in crew productivity
  on estimates; saddle presets and per-bend photos; a long series of hand-bender diagram fixes;
  native iOS live transcription for walkthroughs; editable quick actions; My-location map fix.
- **v0.13.0 to v0.13.2** ([labour](modules/labour.md), [hq](modules/hq.md),
  [walkthroughs](modules/walkthroughs.md)). Labour levels and apprentice hours; HQ marketing hub
  and 75-day funnel; Gemini walkthrough transcription.
- **v0.12.0** ([walkthroughs](modules/walkthroughs.md)). Walkthrough video synced to the server,
  transcoded, with in-video photo capture.
- **v0.11.20, v0.11.21** ([billing](modules/billing.md), [walkthroughs](modules/walkthroughs.md),
  [assemblies](modules/assemblies.md), [service](modules/service.md), [testing](modules/testing.md),
  [pricelists](modules/pricelists.md)). Five ERP features (commit `7cc2a29`): walkthroughs,
  assemblies, service agreements, test and commissioning, price-list import. New pricing tiers.

## 2026-10-23 to 2026-10-29

- **v0.11.0 to v0.11.19** ([sops](modules/sops.md), [panels](modules/panels.md),
  [purchasing](modules/purchasing.md)). v0.11.0 job standards on SOPs
  ([releases/job-standards.md](releases/job-standards.md)). Then panel schedules: tandems,
  quad breakers, manufacturer/line/size picker, Canadian Square D part numbers, QR label and a
  branded one-page print ([releases/panel-print.md](releases/panel-print.md)). Snap a receipt from
  the wheel (v0.11.18); pinch-zoom allowed (v0.11.19).
- **v0.10.0, v0.10.1** ([onboarding](modules/onboarding.md), [panels](modules/panels.md)). UX sprint
  two (onboarding, quote guidance, navigation, iOS privacy manifest) with offline precache; panel
  templates and phase colours.
- **v0.9.1** (service worker `electrical-app/sw.js`). Full offline precache of every screen and guide.

## 2026-10-19 to 2026-10-21

- **v0.9.0** ([tickets](modules/tickets.md), [invoices](modules/invoices.md),
  [reports](modules/reports.md), [books](modules/books.md)). Release 1 "Get paid and know the
  margin": signed tickets, deposits, collections, prompt payment, job costing, month-end lock,
  Manitoba RST fixes, off-site backup drill. Contract: [releases/r1-get-paid.md](releases/r1-get-paid.md).
- **v0.8.0** ([quickbooks](modules/quickbooks.md), [purchasing](modules/purchasing.md)).
  QuickBooks Online two-way sync (off until Intuit keys are set), purchasing, Stripe fees and payouts.
- **v0.7.0, v0.7.1** ([time](modules/time.md)). GPS clock-in with consent, travel time, automatic
  timesheets with provincial overtime, payroll exports; fixes for 33 review findings.
- **v0.6.0 to v0.6.2** ([drawings](modules/drawings.md), [settings](modules/settings.md),
  [materials](modules/materials.md)). Drawing attribution, history, per-item merge, cost impact and
  change orders; module switches; T&M and fixed billing; material requests; eraser and gestures.
- **v0.5.0, v0.5.1** ([account](modules/account.md), [drawings](modules/drawings.md)). Public
  site, password change, settings layout; pen strokes no longer cut out.
- **v0.4.0** ([hq](modules/hq.md)). HQ finance, invoicing, developer, AI, settings, users,
  announcements, help centre, audit log.
- **v0.3.0** ([onboarding](modules/onboarding.md), [import](modules/import.md),
  [notifications](modules/notifications.md), [developer](modules/developer.md)). Onboarding,
  import and QuickBooks export, notifications, developer API keys.
- **v0.2.0** ([safety](modules/safety.md), [workplan](modules/workplan.md), [email](modules/email.md)).
  Safety, work plans, SendGrid and HQ Mail, landing page, sign-up.
- **v0.1.0**. First production release (staging-tested).
