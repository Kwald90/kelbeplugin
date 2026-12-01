# Estimates (`estimates`)

Quotes built from the price book, assemblies and drawing takeoffs, then sent, signed and turned into a job or invoice.

## Purpose
The office builds a quote line by line from the price book, counts assemblies onto it, or starts it
from a drawing or a whole plan set (takeoff). The quote is marked sent, then accepted by an on-device
signature, an email reply kept as evidence, or a recorded approval. An accepted quote becomes a job and
can be invoiced (full or deposit). A signed or accepted quote changes only by a revision, which
supersedes the original when it is accepted.

## Screens
- `#/estimates` : list with summary tiles (awaiting, accepted, win rate), segments Open, Accepted,
  Closed, All, and search. `?status=<status>` opens on one status.
- `#/estimates/new` : creates a draft and redirects to it. Query: `jobId`, `clientId`, `leadId`,
  `fromDrawing` (takeoff from one drawing), `fromPlanSet` (takeoff from every sheet of a plan set).
  A plan-gated (read-only) user sees a "view only" page instead.
- `#/estimates/:id` : the builder. Header, pricing and tax settings, line editor, assembly picker,
  residential essentials checklist, totals, status card with the next step, customer answers
  (sign, mark sent, record approval, accepted by email, declined), revise, duplicate, delete, and
  links to the source drawing, plan set or lead.

## Server routes/API
- None of its own: records sync through /v1/sync (see [sync](sync.md)).
- Emailing the quote: `POST /api/v1/integrations/email/document` (server/src/routes/v1/integrations.js:394),
  reached through `previewDocument` in `electrical-app/js/lib/doc-view.js:703` (`emailDocAction`).
- QuickBooks status badges and lookups come from `lib/qbo-ui.js` (see [QuickBooks](../integrations/quickbooks.md)).

## Code
- `electrical-app/js/modules/estimates.js` : the screen
- Pure logic it uses: `lib/money.js` (totals), `lib/tax.js` (`newDocTax`), `lib/doc-view.js` (line
  editor, preview, send check), `lib/esign.js` (signatures), `lib/assemblies.js`,
  `lib/labour-levels.js`, `lib/plansets.js`, `lib/panel-templates.js`, `lib/costing.js` (budget).
- Key functions:
  - `acceptSideEffects()` at `electrical-app/js/modules/estimates.js:37` : supersedes the revised quote and stores the job budget (also used by Get paid)
  - `storeBudget()` at `electrical-app/js/modules/estimates.js:22` : writes `jobs.costing.budget` from `budgetFromEstimate`
  - `createNew()` at `electrical-app/js/modules/estimates.js:166` : new draft from a job, client, lead, drawing or plan set
  - `takeoff()` at `electrical-app/js/modules/estimates.js:239` : counts drawing symbols and flags (GFCI, WP, AFCI) into price-book lines
  - `renderDetail()` at `electrical-app/js/modules/estimates.js:268` : the builder
  - `assemblyPicker()` at `electrical-app/js/modules/estimates.js:372` : count assemblies, optional crew level
  - `signHere()` at `electrical-app/js/modules/estimates.js:496` : on-device signature, signature synced first
  - `revise()` at `electrical-app/js/modules/estimates.js:536` and `createJob()` at `electrical-app/js/modules/estimates.js:546`

## Data
- Writes `estimates`: `number`, `clientId`, `jobId`, `title`, `status` (draft, sent, accepted,
  declined, superseded), `lines`, `labourRateCents`, `markupPct`, tax fields (`taxes`, `taxPct`,
  `taxProvince`, `taxTreatment`, `taxNoneReason`), `validUntil`, `notes`, `revisionOf`,
  `signatureId`, `signedAt`, `signedName`, `acceptedVia`, `drawingId`, `planSetId`, `leadId`.
- Writes `signatures` (on-device or email acceptance), `jobs` (Create job; `costing.budget`), and
  `leads` (stage `won` on recorded approval).
- Reads `items`, `assemblies`, `drawings`, `clients`, `jobs`, settings (`labourRateCents`,
  `labourLevels`).
- Server table `estimates` (server/migrations/0003_collections.sql); `signatures` (0161_r1_collections.sql).

## Permissions
- Module `perm: 'estimates'`. Switch `estimates` in `electrical-app/js/lib/modules.js:51`, `core: true`.
  Plan tier `pro` (`electrical-app/js/plans.js:51`).
- When the plan gates Estimates out, `ctx.readOnly` is true: existing quotes are view only, and a
  signed or superseded quote is read-only for everyone.
- Server: collection `estimates` writes need the `estimates` permission (server/src/collections.js:82)
  and the `estimates` plan feature (server/src/services/entitlements.js:86).
- Create invoice / deposit invoice rows show only with the `invoices` permission and switch.

## Tests
- Unit: `electrical-app/tests/estimates.test.mjs` (read-only gating, reads the source),
  `assemblies.test.mjs`, `labour-levels.test.mjs`, `plansets.test.mjs`, `tax.test.mjs`, `money.test.mjs`.
- E2E: `electrical-app/tests/e2e/estimate-experience.e2e.mjs`, `onboarding-flow.e2e.mjs`.
- Server: none specific to the module (estimates sync through the generic records tests).

## Related docs
- [Getting paid](../office/getting-paid.md) (signing estimates and change orders, deposits)
- [Job costing](../office/job-costing.md) (budget from the accepted estimate)
- [Sales tax](../code/tax.md), [Release 1 contract](../releases/r1-get-paid.md) 4.2, 4.3
- Sibling modules: [assemblies](assemblies.md), [labour](labour.md), [invoices](invoices.md),
  [getpaid](getpaid.md), [pricelists](pricelists.md), [jobs](jobs.md)

## Known gaps / next upgrades
- Signed estimates: `readOnly` mixes plan locks and signed-record freezing, which blocks Revise and
  Create job on an unlinked signed quote (docs/BACKLOG.md:118).
- New quotes start with `markupPct: 0` (`electrical-app/js/modules/estimates.js:180`) while setup stores
  a company markup; the default is undecided (docs/BACKLOG.md:119).
- Company logo is not printed on estimates (docs/BACKLOG.md:134).
- Next-step guidance work pending merge from `codex/ux-sprint-02` (docs/BACKLOG.md:117).
- Client portal to view, sign and pay online (docs/BACKLOG.md:132, gap-analysis-2026-10.md:197).
- Commercial bidding: labour-unit database with difficulty factors and bid-day alternates
  (gap-analysis-2026-10.md:241).
- The comment on `storeBudget()` says `budgetFromEstimate` has not shipped
  (`electrical-app/js/modules/estimates.js:18`), but it exists at `electrical-app/js/lib/costing.js:237`.
  The comment is out of date.
