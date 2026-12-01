# SOPs (`sops`)

A library of step-by-step procedures that the crew read and acknowledge, versioned, plus region-specific job standards (work-type playbooks).

## Purpose
Managers write procedures (safety, install, customer, admin) as numbered steps and choose which roles must acknowledge them. A worker opens a SOP, taps each step as they read it, then taps "I've read and understood". Changing the title or the steps publishes a new revision, and everyone must acknowledge again. A SOP with the job-standard fields filled in is a job standard: job type, scale, provinces and authority, region requirements, materials, breakers and panel preset, specs and a task list. The office applies a standard to a job from the Jobs screen ([job standards](../releases/job-standards.md)).

## Screens
- `#/sops` : search and a Procedures / Job standards segment. Procedures are grouped by category, the ones this person opens most first; rows show version, step count, acknowledgements and a "To read" or "Read" badge. `?view=standards` opens Job standards, with a Region picker (the company province by default, All regions, or another province in use).
- `#/sops/:id` : the reader. For a standard: region requirements for the company province, specs, breakers and panel, materials (cost only for people who see money), task list. Then the steps, the acknowledgement list for this revision, Print, and Edit for managers.
- `#/sops/new` (`?standard=1` for a job standard) and `#/sops/:id/edit` : the editor (managers only). Save from the action bar; Delete at the bottom.

## Server routes/API
- None of its own: records sync through `/v1/sync` (see [sync](sync.md)). The module makes no direct API calls.
- Applying a standard to a job is done in Jobs (`applyStandardSheet()` at electrical-app/js/modules/jobs.js:30, `applyStandard()` at electrical-app/js/lib/job-standards.js:251), also through sync.

## Code
- `electrical-app/js/modules/sops.js` : the screen
- `electrical-app/js/lib/job-standards.js` : standard checks and builders
- Key functions:
  - `sopRev()` and `ackRev()` at `electrical-app/js/modules/sops.js:16-17` : the document `revision` (the server owns `version`); older acks carry `version`
  - `ackProgress()` at `electrical-app/js/modules/sops.js:29` : who must acknowledge (active staff in the required roles, or everyone) and who has
  - `library()` at `electrical-app/js/modules/sops.js:63` : the list and the Region picker
  - `standardSections()` at `electrical-app/js/modules/sops.js:152` : the standard's crew-safe sections
  - `reader()` at `electrical-app/js/modules/sops.js:185` : step taps and the acknowledgement write
  - `editor()` at `electrical-app/js/modules/sops.js:252` and its `save()` at `:447` : bumps the revision when title or steps change
  - `isStandard()` at `electrical-app/js/lib/job-standards.js:24`, `filterStandards()` at `:62`, `visibleRequirements()` at `:81`

## Data
- Writes `sops`: `title`, `category`, `requiredRoles[]`, `steps[]` (`text`), `revision`, `acks[]` (`employeeId`, `revision`, `at`).
- Job standards add `isStandard`, `jobType`, `scale`, `region` (`provinces`, `authority`), `regionRequirements[]`, `materials[]` (`itemId`, `name`, `qty`, `unit`, `note`), `breakers[]`, `panelTemplateId`, `specs[]`, `tasks[]`. Unticking "job standard" clears the flag and keeps the data.
- Reads `employees`, `items` (price book), panel and breaker templates from `settings`.
- Table `sops` from server/migrations/0003_collections.sql; schema electrical-app/js/schema/sops.json; registry server/src/collections.js:92.

## Permissions
- Module `perm`: `sops` (every role has it). Switch `sops` in electrical-app/js/lib/modules.js, not core. Plan tier `pro` (electrical-app/js/plans.js:53).
- On the device, only managers see New, Edit and Delete; the editor shows "Managers only" to others.
- Server: non-managers may only append their own acknowledgement; they cannot create, delete, edit other fields, or remove or change acks (server/src/auth/access.js:390-398).

## Tests
- Unit: electrical-app/tests/job-standards.test.mjs (builders and idempotent apply), electrical-app/tests/esm-parse.test.mjs, electrical-app/tests/modules.test.mjs.
- E2E: None found.
- Server: server/test/unit.test.js (SOP write rules), server/test/auth.test.js.

## Related docs
- [job standards](../releases/job-standards.md), [safety](../safety/README.md), [flow guide](../ux/flow-guide.md)
- Sibling modules: [employees](employees.md) (SOP sign-offs per person), [jobs](jobs.md) (apply a standard), [safety](safety.md), [security](security.md)

## Known gaps / next upgrades
- Open questions for job standards: jobs carry no province or authority field (company province used); the panel auto-build shape; no company default markup for the draft estimate (docs/releases/job-standards.md:145-155).
- No TODO or VERIFY comments in sops.js or lib/job-standards.js.
