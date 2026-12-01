# Compliance (`compliance`)

Permits, inspections, licences and certificates, and electrical-code checklists, with the inspection authority for the company's province.

## Purpose
The office and the crew track each permit from application to close, book rough-in, service and final inspections and record the result, and keep licences and certificates with their expiry dates. Code checklists are created from templates for the company's code book: CEC 2024 with the province's amendments by default (electrical-app/js/lib/cec/checklists.js), or NEC 2023 when chosen. Each item is marked Pass, Fail, N/A or Open, with a note. The screen opens filtered to the job in the link, or to the "Working on" job, with a "Show all" to lift it. The checklist editor in this file is shared with the Security screen.

## Screens
- `#/compliance` : four tiles (permits open, inspections in the next 7 days, certificates expiring or expired, failed items), a Permits / Inspections / Licences / Checklists segment, search, and the tab's add button in the action bar.
  - `?tab=permits` : open and closed permits; badge when the permit expires within 30 days. Shows the code book and authority card.
  - `?tab=inspections` : upcoming and past; "result missing" when a scheduled date has passed.
  - `?tab=certs` : certificates plus each active employee's licence, grouped Expired, Expiring in 30 days, Valid. Licence rows open the employee record.
  - `?tab=checklists` : code checklists in progress and complete. Shows the code book and authority card.
- `#/compliance?jobId=<id>` : filtered to one job, with a back link to it.

## Server routes/API
- None of its own: records sync through `/v1/sync` (see [sync](sync.md)). The module makes no direct API calls.

## Code
- `electrical-app/js/modules/compliance.js` : the screen and the shared checklist editor
- `electrical-app/js/lib/cec/checklists.js` : CEC templates; `electrical-app/js/lib/cec/provinces.js` : `adoptionFor`, `permitAuthority`, `codeBookOf`
- Key functions:
  - `templatesFor()` at `electrical-app/js/modules/compliance.js:78` : NEC templates (`NEC_TEMPLATES`, line 16) or CEC templates for the province
  - `certStatus()` at `electrical-app/js/modules/compliance.js:84` : expired, expiring (30 days) or valid
  - `openChecklist()` at `electrical-app/js/modules/compliance.js:94` : the checklist sheet (Save, Mark complete, Reopen, Delete)
  - `checklistProgress()` at `electrical-app/js/modules/compliance.js:149` and `checklistCards()` at `:157` : used by Security too
  - `newChecklistFromTemplate()` at `electrical-app/js/modules/compliance.js:175` : creates a `code` or `security` checklist
  - `editPermit()` at `:256`, `editInspection()` at `:274`, `editCert()` at `:292`, `authorityCard()` at `:309` (inside `render`)

## Data
- Writes `permits`: `jobId`, `number`, `authority`, `type`, `status` (applied, issued, closed), `appliedDate`, `issuedDate`, `expiryDate`.
- Writes `inspections`: `jobId`, `permitId`, `type` (rough-in, service, final, other), `date`, `result` (scheduled, passed, partial, failed), `inspector`, `notes`.
- Writes `certifications`: `name`, `employeeId` (null for company-wide), `issuer`, `number`, `expiry`.
- Writes `checklists` with `kind: 'code'`: `title`, `jobId`, `items[]` (`text`, `ref`, `status`, `note`), `completedAt`.
- Reads `employees` (`licenceNo`, `licenceExpiry`), `jobs`, `settings.company.province` and the code book.
- Tables from server/migrations/0003_collections.sql; registry server/src/collections.js:93-96; schemas permits.json, inspections.json, certifications.json, checklists.json in electrical-app/js/schema/.

## Permissions
- Module `perm`: `compliance` (owner, admin, office, foreman, electrician; not apprentice). Switch `compliance` ("Permits and compliance") in electrical-app/js/lib/modules.js, not core. Plan tier `pro` (electrical-app/js/plans.js:54).
- The module's rail group is `field`; its switch sits under `people` in Settings.
- Add buttons are hidden in read-only mode (`ctx.readOnly`).
- Server: `permits` and `inspections` read `compliance` or `jobs`, write `compliance`; `certifications` write `compliance` or `employees`; `checklists` write `compliance` or `security` (server/src/collections.js:93-96).

## Tests
- Unit: electrical-app/tests/cec.test.mjs (CEC templates and provinces), electrical-app/tests/integrity.test.mjs, electrical-app/tests/modules.test.mjs.
- E2E: None found.
- Server: None found that target these collections specifically.

## Related docs
- [compliance program](../compliance/README.md) (company policies, a different subject), [flow guide](../ux/flow-guide.md)
- Sibling modules: [security](security.md) (shares the checklist editor), [employees](employees.md) (licences), [jobs](jobs.md), [safety](safety.md)

## Known gaps / next upgrades

- Since 2026-12-01 recording an inspection as passed/partial checks the job's photo checklists for that type
  (client `inspectionShortfalls`, server `photoProofGate` → 409 `photos_missing`); see [field/photo-proof.md](../field/photo-proof.md).
- Permits on new jobs: ask "Does this job need a permit?", pick the authority (City of Winnipeg inside the city, Manitoba Hydro outside), list the needed inspections and remind when each is due; today the authority is by province only (docs/BACKLOG.md:144; docs/releases/gap-analysis-2026-10.md:156-165). Inspection deadline figures are VERIFY.
- WCB, insurance and a compliance calendar: certificate PDFs, sending a packet to a GC, subcontractor clearance letters, T5018 (docs/releases/gap-analysis-2026-10.md:143-155).
- The code book card shows "check edition" when a province's adopted edition is not confirmed (`adoption.verify`, electrical-app/js/lib/cec/provinces.js; shown at electrical-app/js/modules/compliance.js:319).
- No TODO or VERIFY comments in compliance.js.
