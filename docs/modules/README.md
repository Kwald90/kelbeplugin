# Modules

One file per module or area. Each file has the same headings: Purpose, Screens, Server
routes/API, Code (with line refs), Data, Permissions, Tests, Related docs, Known gaps / next
upgrades. The change history is in [../PROGRESS.md](../PROGRESS.md).

How the files map to the code:

- One file per PWA module in `electrical-app/js/modules/*.js` (the registry and rail order is
  `electrical-app/js/modules/index.js`, which is not a module and has no file).
- `safety.md` covers `safety.js` and the whole `safety/` folder. `fielddocs.md` covers the shared
  kit in `fielddocs/kit.js`. No other modules are grouped: every other module file is over 80 lines.
- `account.md` documents `account.js`, which `app.js` adds itself (it is not in `index.js`).
- `import.md` is the module with id `import` (imported as `importer` in `index.js`).
- `notifications.md` covers the PWA bell and the server notify service.
- `hq.md`, `auth.md`, `sync.md`, `email.md`, `mobile.md` and `deploy.md` are platform areas, not
  PWA modules.

Line refs are as of commit `2ccf264` (2026-12-01).

## Field

| file | main route | what it is |
| --- | --- | --- |
| [today](today.md) | `#/today` | Field home: status card and clock action, own tasks (Start, Done, Blocked), day timeline, today's jobs and tickets |
| [workplan](workplan.md) | `#/workplan` | Foreman plans: phases, tasks across days and crew, publish each day, morning meeting, crew KPIs |
| [time](time.md) | `#/time` | Clock in/out, travel and breaks with location by consent; weekly timesheets, overtime, approval, payroll lock |
| [materials](materials.md) | `#/materials` | Crew ask for material; the office gets one daily list by job to order, fill, put on a PO or receive |
| [tickets](tickets.md) | `#/tickets` | Signed extra-work and T&M tickets taken offline, priced later by the office |
| [drawings](drawings.md) | `#/drawings` | Plan gallery and canvas editor: plan sets, symbols, rooms, code check, takeoff to estimate, multi-user merge |
| [wireruns](wireruns.md) | `#/wireruns` | Measured or traced wire runs with allowances, conductor totals, PDF/CSV, add to estimate, video upload |
| [panels](panels.md) | `#/panels` | Panel schedules: circuit directory, phase balance and load, print and QR label, .xlsx import/export |
| [controlpanels](controlpanels.md) | `#/controlpanels` | Industrial control-panel builds: BOM, I/O list, wiring and nameplate schedules, shop package |
| [calcs](calcs.md) | `#/calcs` | 21 on-device electrical calculators (CEC 2024 or NEC 2023) with rule citations |
| [bending](bending.md) | `#/bending` | Conduit bend calculator with marks, scaled diagram, saved bends, bender profiles |
| [measure](measure.md) | `#/measure` | AR tape: measure a length or area with the camera and save it to a job |
| [walkthroughs](walkthroughs.md) | `#/walkthroughs` | Video and photo walk of a site, optional AI transcript, client-share flag, printable report |
| [testing](testing.md) | `#/testing` | Test and commissioning readings with pass/fail and instrument calibration warning |
| [punchlist](punchlist.md) | `#/punchlist` | End-of-job deficiencies by area, trade and severity, with photos and a punch report |
| [dailylog](dailylog.md) | `#/dailylog` | Site diary: weather, crew, visitors, deliveries, delays, photos, printable report |
| [faverification](faverification.md) | `#/faverification` | CAN/ULC S537 fire-alarm verification with battery check and certificate |
| [irinspection](irinspection.md) | `#/irinspection` | Thermal/IR survey: hot spots with delta-T, severity band, photos, report |
| [safety](safety.md) | `#/safety` | FLHAs, toolbox talks, incidents, actions, inspections, training, emergency info, dashboard |
| [sops](sops.md) | `#/sops` | Versioned procedures staff read and acknowledge, plus job standards applied to jobs |
| [compliance](compliance.md) | `#/compliance` | Permits, inspections, licences and certificates with expiry; CEC/NEC checklists |
| [fielddocs](fielddocs.md) | - | Shared UI kit (job row, picker, cards, choice buttons, date helpers) for the field-doc modules |

## Office

| file | main route | what it is |
| --- | --- | --- |
| [dashboard](dashboard.md) | `#/dashboard` | Office home: status card, needs attention, quick actions, business numbers, crew board |
| [clients](clients.md) | `#/clients` | Customers with jobs, estimates, invoices, tax-exemption evidence, credit terms and hold |
| [leads](leads.md) | `#/leads` | Lead pipeline (list, board, funnel); Facebook and booking leads; Won creates the job |
| [sequences](sequences.md) | `#/sequences` | Follow-up email, SMS and task steps queued for enrolled leads |
| [servicerequests](servicerequests.md) | `#/servicerequests` | Inbox for public online-booking requests and booking page set-up |
| [jobs](jobs.md) | `#/jobs` | Job list and job page; final-billing checklist before complete or invoiced |
| [files](files.md) | `#/files` | Documents in customer, job and standard folders, filed by AI or rules, offline upload queue |
| [schedule](schedule.md) | `#/schedule` | Day, week and month crew assignment with drag, overlap warnings, dispatch hold |
| [service](service.md) | `#/service` | Recurring maintenance agreements and a register of equipment at customer sites |
| [employees](employees.md) | `#/employees` | Crew records: role, licence, PIN, dated cost rates, bill rate, burden, truck |
| [labour](labour.md) | `#/labour` | Crew levels with cost and charge, assembly time by level, apprentice hours, certified payroll CSV |
| [rfis](rfis.md) | `#/rfis` | RFI log per job with overdue flags and printable RFI and register |
| [submittals](submittals.md) | `#/submittals` | Submittal log through the review cycle with a printable register |
| [drawingrevisions](drawingrevisions.md) | `#/drawingrevisions` | Drawing register: current revision, history, supersede/void, transmittal |
| [procurement](procurement.md) | `#/procurement` | Long-lead gear from order to delivery with at-risk flags |
| [import](import.md) | `#/import` | Spreadsheet import wizard (clients, items, jobs, employees, suppliers; QuickBooks presets) and export |

## Money

| file | main route | what it is |
| --- | --- | --- |
| [estimates](estimates.md) | `#/estimates` | Quotes from the price book, assemblies and takeoffs; send, sign, revise, then job or invoice |
| [assemblies](assemblies.md) | `#/assemblies` | Reusable kits (components plus labour per unit) counted onto estimates |
| [invoices](invoices.md) | `#/invoices` | Invoices, payments, ageing, deposits, credits, holdback, statements, collections, Stripe pay link |
| [getpaid](getpaid.md) | `#/getpaid` | Four-step close-the-sale flow per job: quote, approval, invoice, payment |
| [memberships](memberships.md) | `#/memberships` | Homeowner service plans, renewed by hand or billed through the company's Stripe |
| [reports](reports.md) | `#/reports` | Job costing: profit, budget vs actual, WIP, RST worksheet, burden and break-even rates |
| [monthend](monthend.md) | `#/monthend` | Month-end cutoff for the accountant: accruals, balances, inventory, suggested journal, CSV |
| [books](books.md) | `#/books` | Books closing date and checklist, payroll runs, rules table, cost codes |
| [ledger](ledger.md) | `#/ledger` | Accounting: general ledger, chart of accounts, automatic postings, journal, opening balances, pay bills (cheque runs, AP aging), bank reconciliation, GST/HST/PST returns, year-end close, trial balance, P&L, balance sheet, KPIs |
| [purchasing](purchasing.md) | `#/purchasing` | Supplier bills and receipts, suppliers, purchase orders, receiving, supplier invoices by email |
| [parts](parts.md) | `#/parts` | Parts & prices: any supplier's invoice split into parts, price history by part and supplier, what each job bought |
| [inventory](inventory.md) | `#/inventory` | Price book, stock by location, moves, counts, valuation, QR labels, auto-reorder |
| [shelf](shelf.md) | `#/shelf` | Shelf stock: what is in the shop by aisle and row, taken for jobs, and a shopping list; fills itself from supplier invoices |
| [toolbox](toolbox.md) | `#/toolbox` | Every tool with its serial number, warranty and invoice, signed out to a job or a person |
| [pricelists](pricelists.md) | `#/pricelists` | Import a distributor price file and update price-book costs |
| [quickbooks](quickbooks.md) | `#/quickbooks` | QuickBooks Online two-way sync: connection, wizard, mappings, conflicts, log |

## Admin/Platform

| file | main route | what it is |
| --- | --- | --- |
| [settings](settings.md) | `#/settings` | Company settings: tax, rates, numbering, module switches, pipeline, messages, backup |
| [integrations](integrations.md) | `#/integrations` | The company's own Stripe, Resend/SendGrid, Twilio, Facebook, Anthropic, OpenAI and Gemini keys; signed webhooks |
| [connectors](connectors.md) | `#/mcp` | Connected apps: Claude, ChatGPT and other MCP apps a person signs in to; consent page, list, disconnect |
| [assistant](assistant.md) | `#/assistant` | AI chat and CEC helper, drafts a person approves, MCP guide, monthly AI cap |
| [billing](billing.md) | `#/billing` | The company's Fishtape plan, trial and seats through Stripe |
| [developer](developer.md) | `#/developer` | Company API keys with scopes, expiry and revoke (REST API and MCP) |
| [security](security.md) | `#/security` | Access findings, role matrix, company audit log, security checklists |
| [notifications](notifications.md) | `#/notifications` | The bell: server notify() rows plus device items, and the daily email digest (no push) |
| [onboarding](onboarding.md) | `#/onboarding` | First-week set-up checklist that ticks itself off from real data |
| [help](help.md) | `#/help` | In-app help centre and a rate-limited contact form |
| [account](account.md) | `#/account` | Sign-in gate (password, OIDC, TOTP, reset, crew PIN), company switcher, prefs, sync status |
| [auth](auth.md) | - | Sign-in, MFA, sessions, memberships, roles and perms, lockout and rate limits (server) |
| [sync](sync.md) | - | IndexedDB store, mutation queue, `/v1/sync`, records service, write guards, period lock |
| [email](email.md) | `#/mail` (HQ) | Outbound email, signed SendGrid event and inbound webhooks, HQ Mail, supplier mail |
| [hq](hq.md) | HQ `#/overview` | Fishtape staff console and the `/api/hq/*` routes |
| [activity](activity.md) | HQ `#/activity` | Who uses the app, step by step, and where they get stuck |
| [mobile](mobile.md) | - | Capacitor iOS wrapper, native plugins, TestFlight scripts, `native.js`, swipe back |
| [deploy](deploy.md) | - | Production `update.sh`, host profile, deploy gate, exposure gate, backups, nginx, staging |
