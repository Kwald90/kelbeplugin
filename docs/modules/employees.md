# Employees (`employees`)

The crew list and one page per person: role, contact, licence, certifications, pay and burden, upcoming schedule and SOP sign-offs.

## Purpose
Managers add and edit staff here: name, role, cost rate, licence number and expiry, payroll ID, a 4-digit device PIN, colour and active flag. Release 1 added the hire date, a T&M bill rate, the truck a person drives (clock-ins charge it to the job), per-person burden overrides and a wage history: "New rate from" adds a dated rate and leaves earlier days at the old rate (see [r1-get-paid](../releases/r1-get-paid.md) 2.3 and 6.4, [job costing](../office/job-costing.md)). Pay, history and burden show only to managers who see money. A person can open and edit their own record.

## Screens
- `#/employees` : search, an Active / Everyone segment, then "Field crew" and "Office" groups. Rows show role, phone, a licence badge when expired or within 30 days, and the rate for managers who see money. Swipe to call or email.
- `#/employees/:id` : a "This week" card (hours, overtime over 40 h, SOPs signed), Contact, Licence and certifications, Pay and burden (money managers), Upcoming schedule (next 10), and SOP acknowledgements. Edit in the nav bar.

## Server routes/API
- None of its own: records sync through `/v1/sync` (see [sync](sync.md)). The module makes no direct API calls.
- Membership links (which login is which employee) and PIN changes on the server live in `PATCH /api/v1/members/:id` and `PUT /api/v1/members/:id/pin` (server/src/routes/v1/admin.js:104, :136); the Time clock's "Set up my timecard" calls the first (see [time](time.md)).

## Code
- `electrical-app/js/modules/employees.js` : the screen
- `electrical-app/js/lib/burden.js` : burden maths (`burdenRate()` line 91, `rateOn()` line 42, `wageOn()` line 48)
- Key functions:
  - `employeeForm()` at `electrical-app/js/modules/employees.js:29` : add or edit; only owners can make or edit owners and admins; the last active owner/admin cannot drop that role
  - `burdenFields()` at `electrical-app/js/modules/employees.js:91` : burden overrides and bill rate from the form (blank means the company default)
  - `withRate()` at `electrical-app/js/modules/employees.js:117` : add a dated rate to `rateHistory` (last 200 kept)
  - `newRateSheet()` at `electrical-app/js/modules/employees.js:124` : "New rate from" sheet
  - `payCard()` at `electrical-app/js/modules/employees.js:144` : wage today, cost per paid and per productive hour, warnings
  - `licenceFlag()` at `electrical-app/js/modules/employees.js:21` : expired or days-left badge
  - `listView()` at `electrical-app/js/modules/employees.js:167` and `detailView()` at `:220`

## Data
- Writes `employees`: `name`, `role`, `rateCents`, `rateHistory[]` (`from`, `rateCents`), `billRateCents`, `burden` (`vacationPct`, `holidayPct`, `wcbPct`, `nonProductivePct`, `annualHours`, `benefitsCentsPerHour`), `hireDate`, `defaultEquipmentId`, `email`, `phone`, `licenceNo`, `licenceExpiry`, `payrollId`, `pin`, `color`, `active`.
- Delete removes the record only when the person has no time entries; otherwise it sets `active: false`.
- Role or PIN changes are logged locally as `permission-change` (`store.log`).
- The server never stores `pin`: `sanitizeForStorage()` drops it (server/src/auth/access.js:719). The PIN in this form is a device-side check (electrical-app/js/auth.js:7 calls it access control for a trusted device).
- Reads `certifications`, `timeEntries`, `schedule`, `sops`, `equipment`, `rules`, `settings`.
- Table `employees` from server/migrations/0003_collections.sql; schema electrical-app/js/schema/employees.json; registry server/src/collections.js:88.

## Permissions
- Module `perm`: `employees`. Switch `employees` in electrical-app/js/lib/modules.js, `core: true`. Plan tier `pro` (electrical-app/js/plans.js:53).
- On the device: managers (`auth.isManager()`) add, edit and delete; others may edit only their own record and cannot change role, rate, PIN, payroll ID, hire date or truck.
- Server: write needs `employees` (server/src/collections.js:88). `rateCents`, `billRateCents`, `rateHistory` and `burden` are removed for readers without `employees` (server/src/auth/access.js:694, :704); `rateHistory` is also a money field (access.js:197).

## Tests
- Unit: electrical-app/tests/burden.test.mjs, electrical-app/tests/modules.test.mjs. No unit test imports the module itself.
- E2E: electrical-app/tests/e2e/costing.e2e.mjs, electrical-app/tests/e2e/get-paid.e2e.mjs, electrical-app/tests/e2e/drawings-collab.e2e.mjs (use employee records).
- Server: server/test/unit.test.js (PIN not stored, pay fields), server/test/records.test.js, server/test/auth.test.js.

## Related docs
- [job costing](../office/job-costing.md), [r1-get-paid](../releases/r1-get-paid.md), [flow guide](../ux/flow-guide.md), [access control](../compliance/access-control.md), [HR security](../compliance/hr-security.md)
- Sibling modules: [time](time.md), [compliance](compliance.md), [sops](sops.md), [security](security.md), [schedule](schedule.md), [labour](labour.md)

## Known gaps / next upgrades
- HR basics: time-off requests and onboarding documents (docs/releases/gap-analysis-2026-10.md:221).
- Apprentice hours and ratio: a level and hours log from approved timesheets, a ratio warning at dispatch, school-block dates (docs/releases/gap-analysis-2026-10.md:166-170).
- docs/BACKLOG.md:150 and gap-analysis-2026-10.md:221 still say per-employee bill rates have no field. The field exists now (electrical-app/js/modules/employees.js:56); those entries are out of date.
- No TODO or VERIFY comments in employees.js.
