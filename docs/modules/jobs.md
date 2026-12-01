# Jobs (`jobs`)

The job list and the job page: status, crew, contract, money, change orders and every section that hangs off a job.

## Purpose
Jobs is the record most other screens point at (schedule, time, materials, tickets, drawings, invoices). The office creates and edits jobs; crew open them read-mostly for the address, crew, notes and their own work. It is the reference screen for the Apple-style flow in [the flow guide](../ux/flow-guide.md). Changing status to complete or invoiced runs the final-billing checklist, and the server refuses `invoiced` without it.

## Screens

- `#/jobs/<id>?tab=photos` (`&req=<id>` opens one): photo checklists, see [field/photo-proof.md](../field/photo-proof.md).
  Code: `js/lib/photo-proof-ui.js` (`jobPhotosSection`), rules `js/lib/photo-proof.js`; collection `photoRequirements`.
- `#/jobs` : list with search and segments Active, Leads, Closed, All; Active groups by status with the "Working on" job pinned (jobs.js:290)
- `#/jobs?status=<status>` : opens the list on one exact status (links from Import and reports, jobs.js:294)
- `#/jobs?new=1` : opens the new-job form (managers, jobs.js:360)
- `#/jobs/<id>` : the overview: status card, next step, customer, address, dates, status, billing mode, crew, scope, crew and timing, work blockers, material needs, hours, notes, contract (jobs.js:390)
- `#/jobs/<id>?tab=drawings|money|changes|tickets|schedule|time|materials|compliance|panels` : one section as its own screen; sections for switched-off modules are left out (jobs.js:439-462)

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)) and the generic `/api/v1/jobs` record routes (`server/src/routes/v1/records.js:35-99`).
- Write guard: a person's write that moves a job to `invoiced` needs a checked `closeout` record, else 422 `closeout_required` (`server/src/auth/access.js:445-450`).
- The T&M invoice, signature and change-order flows on the job page write ordinary records (invoices, signatures, jobs).

## Code
- `electrical-app/js/modules/jobs.js` : the list, the job page and its section screens
- `electrical-app/js/lib/job-overview.js` : the overview's next step, visit and blockers
- `electrical-app/js/lib/closeout.js` : the final-billing checklist
- `electrical-app/js/lib/tm.js` : billing modes, unbilled T&M, T&M invoice builder, job costing
- `electrical-app/js/lib/job-standards.js` : "Apply a standard" seeding
- Key functions:
  - `setJobStatus()` at `electrical-app/js/modules/jobs.js:131` : status change; complete and invoiced go through the checklist, invoiced needs a reason (10+ characters) to override blocks
  - `applyStandardSheet()` at `electrical-app/js/modules/jobs.js:30` : seed materials, tasks, SOP, panel and a draft estimate from a regional job standard
  - `tmSources()` at `electrical-app/js/modules/jobs.js:108` : everything the T&M and costing maths read (also used by the dashboard)
  - `jobForm()` at `electrical-app/js/modules/jobs.js:206` : new and edit job form
  - `detailView()` at `electrical-app/js/modules/jobs.js:390` : the job page and its sections
  - `jobOverview()` at `electrical-app/js/lib/job-overview.js:2` : the overview summary
  - `closeoutChecklist()` at `electrical-app/js/lib/closeout.js:43` : open items before complete or invoiced
  - `buildTmInvoice()` at `electrical-app/js/lib/tm.js:316` : draft T&M invoice for a date range

## Data
- Writes `jobs` (number, title, clientId, address, status, startDate, endDate, crewIds, changeOrders, kind, billable, contract, closeout, appliedStandards; schema `electrical-app/js/schema/jobs.json`). Table `jobs` from `server/migrations/0003_collections.sql`.
- Reads clients, estimates, invoices, payments, timeEntries, stockMoves, materialRequests, items, employees, fieldTickets, bills, purchaseOrders, permits, inspections, schedule, workTasks and settings.
- Job kinds are standard, service, warranty and callback (jobs.js:686); warranty, callback and unbilled jobs feed own-use RST in [materials](materials.md).

## Permissions
- Module `perm: 'jobs'` (every role). Jobs is in `ALWAYS_ON` (`electrical-app/js/lib/modules.js`), so no switch turns it off.
- Plan tier: `jobs: 'pro'` (`electrical-app/js/plans.js:51`).
- Only managers edit (`auth.isManager()`, jobs.js:293). Crew never see money: no money section or totals (jobs.js:394-395), and the server strips prices for them.
- Server: collection `jobs` reads by many perms, writes by `jobs`, `estimates`, `leads`, `schedule` with `managerWrite: true` (`server/src/collections.js:80`).

## Tests
- Unit: `job-overview.test.mjs`, `closeout.test.mjs`, `job-standards.test.mjs`
- E2E: `get-paid.e2e.mjs`, `collections.e2e.mjs`, `ux-navigation.e2e.mjs`, `modules.e2e.mjs`, `rst.e2e.mjs`, `safety.e2e.mjs`, `location.e2e.mjs`, `drawings-collab.e2e.mjs`
- Server: `r1-collections.test.js` and `unit.test.js` (the `closeout_required` guard)

## Related docs
- [Getting paid and closeout](../office/getting-paid.md), [job costing](../office/job-costing.md), [prompt payment](../office/prompt-payment.md), [cost codes](../office/cost-codes.md), [field tickets](../field/tickets.md)
- [R1 get paid spec](../releases/r1-get-paid.md) (4.8 final-billing checklist), [job standards](../releases/job-standards.md)
- Sibling modules: [schedule](schedule.md), [materials](materials.md), [files](files.md), [workplan](workplan.md), [today](today.md), [service](service.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- No "Does this job need a permit?" prompt when a job is created; the job form has no permit step (docs/BACKLOG.md:144).
- "Jobs assigned" notifications are worked out on each device, not server-side, so the daily email leaves them out (docs/BACKLOG.md:136).
- Per-employee bill rates: `billRateCents` is read but Employees has no field for it; no T&M progress invoices for change orders (docs/BACKLOG.md:150).
- Schedule of values and full progress billing are not built (docs/releases/gap-analysis-2026-10.md:182).
- Client portal for customers to view, sign and pay is not built (docs/BACKLOG.md:132).
