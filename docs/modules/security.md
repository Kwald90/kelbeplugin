# Security audit (`security`)

The PWA's Security screen: who can do what, what they did (the company audit log), and security audit checklists. This is the in-app screen, not the security policy documents in [docs/security](../security/README.md).

## Purpose
Owners and admins use it to review access: findings such as too many owners or admins, people with no PIN, inactive people whose devices and keys should be back, and expired licences. A score out of 100 sums those findings, failed and open audit items, and failed PIN sign-ins in the last 30 days. The Activity tab reads the company audit log from the server (every device, the API and agents) or this device's local log. The Audits tab runs checklists from four templates: quarterly security review, new-hire onboarding, leaver offboarding and device check.

## Screens
- `#/security` : the security score card, then an Access / Activity / Audits segment.
  - `?tab=access` (default) : Findings (High, Medium, Low), People and roles (role, number of areas, PIN set), "What each role can do" (a role by permission matrix), and a link to Employees.
  - `?tab=log` : signed in, a Company / This device segment. Company: the server log, 200 rows at a time, filter by action and area, Load more, Export CSV. This device: the local log with filters for user, action, area and date range (last 30 days by default), up to 300 rows shown, Export CSV.
  - `?tab=audits` : security checklists as cards, and "New audit" in the action bar. Only shown when the "Security checklist" switch is on.

## Server routes/API
- `GET /api/v1/auditLog` (server/src/routes/v1/records.js:40, the generic list route) : newest first, filters `collection`, `recordId`, `action`, cursor paging. Called by `serverActivity()` with `limit=200` (electrical-app/js/modules/security.js:207). Reading needs the `security` permission (server/src/auth/access.js:48).
- `POST`, `PATCH` and `DELETE` on `/api/v1/auditLog` return 405: the log is append-only and server-written (records.js:61-66).
- Every server write appends a row with `appendAudit()` (server/src/services/audit.js:31) to `audit_events`, hash-chained per tenant (server/migrations/0002_audit.sql).
- Checklists sync through `/v1/sync` (see [sync](sync.md)).

## Code
- `electrical-app/js/modules/security.js` : the screen
- `electrical-app/js/modules/compliance.js` : the shared checklist editor (`openChecklist`, `checklistCards`, `checklistProgress`, `newChecklistFromTemplate`)
- `electrical-app/js/auth.js` : `ROLES`, `PERMS` and the device PIN check
- Key functions:
  - `accessFindings()` at `electrical-app/js/modules/security.js:60` : the access findings
  - `securityScore()` at `electrical-app/js/modules/security.js:73` : 100 minus findings (12/6/2), failed audit items (8 each), open items on incomplete audits, failed sign-ins (3 each, up to 15)
  - `SECURITY_TEMPLATES` at `electrical-app/js/modules/security.js:7` : the four audit templates
  - `roleMatrix()` at `:123`, `access()` at `:134`, `serverActivity()` at `:171`, `activity()` at `:214`, `audits()` at `:258` (inside `render`)

## Data
- Reads `employees` (`role`, `pin`, `active`, `licenceNo`, `licenceExpiry`) and `auditLog` (local entries from `store.log`, for example `sign-in`, `sign-in-failed`, `permission-change`, `export`).
- Writes `checklists` with `kind: 'security'`, and a local `export` log entry when a CSV is downloaded.
- Local log entries push through sync and are appended to the server log as client events; they cannot be changed or deleted (server/test/records.test.js:204).
- `auditLog` is not a table but a view over `audit_events` (server/src/collections.js:27-28).

## Permissions
- Module `perm`: `security` (owner and admin only; office does not have it, server/src/auth/permissions.js:17).
- The screen has no switch of its own. The `security` switch ("Security checklist", group extras, not core) only adds the Audits tab (electrical-app/js/lib/modules.js:73-75; security.js:97). Plan tier `pro` (electrical-app/js/plans.js:54).
- Server: `auditLog` read needs `security`; `checklists` write needs `compliance` or `security` (server/src/collections.js:96).
- The PIN is a device check only; the server never stores it (see [employees](employees.md)).

## Tests
- Unit: None found that import the module.
- E2E: electrical-app/tests/e2e/onboarding.e2e.mjs (the security log step; see gaps).
- Server: server/test/records.test.js (auditLog read-only over REST, sync appends), server/test/auth.test.js, server/test/isolation.test.js.

## Related docs
- [security documents](../security/README.md), [threat model](../security/threat-model.md), [logging and monitoring](../compliance/logging-monitoring.md), [access control](../compliance/access-control.md), [compliance program](../compliance/README.md)
- Sibling modules: [employees](employees.md), [compliance](compliance.md), [settings](settings.md)

## Known gaps / next upgrades
- electrical-app/tests/e2e/onboarding.e2e.mjs times out at "security log shows the company audit log from the server"; e2e is not run in CI (docs/BACKLOG.md:116).
- The role matrix labels only the first 19 permissions; `safety`, `today`, `workplan` and `kpis` show as raw ids (`PERM_LABEL` at electrical-app/js/modules/security.js:52 has no entry for them).
- The score's failed sign-ins come from the local `auditLog` collection (security.js:80), not from the server log.
- No TODO or VERIFY comments in security.js.
