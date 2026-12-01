# Safety (`safety`)

Hazard assessments (FLHAs), toolbox talks, incidents and near misses, corrective actions, inspections, training and orientations, emergency info per job, and a manager dashboard.

## Purpose
Every role files and signs safety records from the phone; managers (owner, admin, office, foreman) review, investigate, assign actions and see medical details. The full background, record shapes, the per-province reporting rules and the VERIFY list are in [docs/safety/README.md](../safety/README.md); this page is the code map. The screen is `electrical-app/js/modules/safety.js`, and each tab or record screen lives in a file under `electrical-app/js/modules/safety/`.

## Screens
`modules/safety.js` routes `#/safety/...` to the sub-files (`electrical-app/js/modules/safety.js:35-45`):
- `#/safety` or `#/safety?tab=<id>` : the tabbed home. Tabs: Today, FLHAs, Toolbox talks, Incidents, Actions, Inspections, Training, Dashboard (managers only) (`safety.js:23-27`)
- `#/safety/flha/new?jobId=&copy=` and `#/safety/flha/:id` : one FLHA
- `#/safety/talks/:id` : one toolbox talk
- `#/safety/incidents/new?kind=near-miss|incident` and `#/safety/incidents/:id` : report form, then the report
- `#/safety/inspections/:id` : one inspection
- `#/safety/job/:jobId` : emergency info for a job (also linked from the job screen, `electrical-app/js/modules/jobs.js:498`)

Files and the screens they draw:

| file | screen |
| --- | --- |
| `modules/safety.js` | Router, tab bar, the Today tab (`today()`, line 77: report tiles, today's FLHA status card, emergency cards, talks to sign, my actions, "Needs a manager") and the FLHAs tab (`flhaTab()`, line 154) |
| `modules/safety/flha.js` | FLHA editor and read view with the foreman's review (`flhaView()` line 9, `editor()` 36, `reader()` 130) |
| `modules/safety/talks.js` | Toolbox talks tab, scheduling from the topic library, a talk with signed attendance and print (`talksList()` 11, `scheduleTalk()` 37, `talkView()` 66, `signSheet()` 123) |
| `modules/safety/incidents.js` | Incidents tab, quick report form, the report with status, medical (managers), reportable-by-province panel and 5-whys investigation (`incidentsList()` 22, `incidentForm()` 44, `incidentView()` 134, `reportablePanel()` 212, `investigation()` 239) |
| `modules/safety/actions.js` | Actions tab and the corrective-action sheet: assign, close with evidence, verify (`newAction()` 15, `openAction()` 48, `actionsTab()` 111) |
| `modules/safety/inspections.js` | Inspections tab with recurring due dates, a checklist inspection where a fail raises an action (`inspectionsList()` 17, `startInspection()` 45, `inspectionView()` 66) |
| `modules/safety/training.js` | Training tab: certifications with expiry, per-worker sheet, site orientations (`trainingTab()` 13, `addCert()` 66, `newOrientation()` 104) |
| `modules/safety/dashboard.js` | Manager dashboard: FLHA completion, incident trend, open actions, overdue inspections, expiring training, CSV export (`dashboardTab()` 10) |
| `modules/safety/jobinfo.js` | Emergency info per job (`jobInfoView()` 10) |
| `modules/safety/common.js` | Shared helpers: `me()`, `todaysJobs()`, signature view, `notifySafety()` 101, bell items `safetyNotifications()` 107 |

## Server routes/API
None of its own: records sync through `/api/v1/sync` (see [sync](sync.md)), with generic record routes per collection (`server/src/routes/v1/records.js:35`). The `/api/hq/compliance/incidents` routes in `server/src/routes/hq-compliance.js:78` are Fishtape's own security incidents, not safety incidents.

## Code
- Pure logic: `electrical-app/js/lib/safety.js` (FLHA gate, dashboard maths, CSV), `safety-reporting.js` (rules by province), `safety-inspections.js` (templates, due dates), `safety-topics.js` (talk library), `safety-pdf.js` (talk record)
- Browser helpers: `electrical-app/js/lib/safety-capture.js` (signature pad, photo downscale; also used by the field-doc modules, tickets and `lib/esign.js`), `safety-emergency.js` (emergency card)
- Shared kit: `group`, `more`, `choice`, `dayLabel`, `jobScope` from `electrical-app/js/modules/fielddocs/kit.js` (see [fielddocs](fielddocs.md))
- Key functions:
  - `home()` at `electrical-app/js/modules/safety.js:48` : tabs and live redraw on safety collection changes
  - `flhaFor()` / `hasFlhaToday()` at `electrical-app/js/lib/safety.js:80` / `:100` : today's FLHA for a worker and job
  - `flhaRequired()` at `electrical-app/js/lib/safety.js:107` : whether the job needs an FLHA before work
  - `copyFlha()` at `electrical-app/js/lib/safety.js:123` : "same as last time, re-checked"
  - `safetyWriteRule()` at `server/src/auth/access.js:566` : what a non-manager may write

## Data
- Collections: `flhas`, `toolboxTalks`, `incidents`, `correctiveActions`, `safetyInspections`, `siteOrientations`, `jobSafety` (one per job), plus the shared `certifications`. Field lists are in the [README Records section](../safety/README.md#records).
- Also reads `jobs`, `employees`, `schedule` and `timeEntries` (today's jobs, dashboard).
- Server tables in `server/migrations/0110_safety.sql`; registry `server/src/collections.js:107-113`. Schemas: `electrical-app/js/schema/{flhas,toolboxTalks,incidents,correctiveActions,safetyInspections,siteOrientations,jobSafety}.json`.

## Permissions
- Module `perm: 'safety'` (`electrical-app/js/modules/safety.js:34`); every role holds `safety` (`server/src/auth/permissions.js:15-20`). The Dashboard tab is managers only.
- Switch `safety` in group `people`, `core: true` (`electrical-app/js/lib/modules.js:64`).
- Plan tier `pro` (`electrical-app/js/plans.js:53`); server feature map `server/src/services/entitlements.js:106-112`.
- Server: read/write `safety`; `siteOrientations` and `jobSafety` are manager-write (`server/src/collections.js:112-113`). Non-managers are held to `safetyWriteRule()`; incident medical details are stripped for anyone but session managers (`seesMedical()`, `server/src/auth/access.js:561`).

## Tests
- Unit: `electrical-app/tests/safety.test.mjs`, `imports.test.mjs`
- E2E: `electrical-app/tests/e2e/safety.e2e.mjs`
- Server: `server/test/safety.test.js`

## Related docs
- [Safety README](../safety/README.md) (rules, records, who can do what, VERIFY list)
- [employees](employees.md) and [compliance](compliance.md) (shared `certifications`), [jobs](jobs.md), [workplan](workplan.md) (FLHA gate), [fielddocs](fielddocs.md)

## Known gaps / next upgrades
- Plan tier mismatch: the README says Safety is in every plan (`safety: 'starter'`, `docs/safety/README.md:5`), but `electrical-app/js/plans.js:53` has `safety: 'pro'`. One of them is out of date.
- Bell items are worked out on each device; moving them to the server's `notify()` so the daily email includes them needs a hook on safety writes (`docs/safety/README.md:178-185`; the same backlog item for other bell items is `docs/BACKLOG.md:136`).
- VERIFY list of regulation citations, thresholds and deadlines by province (`docs/safety/README.md:187-196`); the incident screen shows "VERIFY with the regulator" and "VERIFY with the board" flags (`electrical-app/js/modules/safety/incidents.js:229`, `:233`).
- COR audit binder: lockout and energized-work permits, an SDS library and headcount warnings are not built (`docs/releases/gap-analysis-2026-10.md:235`).
