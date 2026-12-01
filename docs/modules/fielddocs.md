# Field docs kit (`fielddocs/kit.js`)

Shared building blocks for the field-record screens: the job row, the job picker, grouped form cards, big choice buttons and small date and list helpers.

## Purpose
`electrical-app/js/modules/fielddocs/kit.js` is not a module and has no route, switch or plan tier. It holds the small UI pieces that the field-record screens share so they look and behave the same: daily log, punch list, RFIs, submittals, fire-alarm verification, IR, testing, field tickets and safety. The pieces follow [docs/ux/flow-guide.md](../ux/flow-guide.md) and are built only from `ui.js` components and tokens. Their few styles are in `electrical-app/css/fielddocs.css`, which each screen loads once with `loadKitCss()` (`kit.js:1-11`).

## Screens
None of its own. It provides parts of other screens:
- the "which job" row on top of a list and the job picker sheet it opens
- inset grouped cards for form fields, a "More details" disclosure, and the red Delete row
- big Pass / Fail / N/A style buttons sized for gloves (44 pt)
- a sheet footer with Cancel and one primary button

## Server routes/API
None.

## Code
`electrical-app/js/modules/fielddocs/kit.js` (151 lines):
- `loadKitCss()` at `kit.js:17` : adds `css/fielddocs.css` once
- `pickJob()` at `kit.js:30` : search-first job picker sheet (search shows when there are more than 6 jobs); the "Working on" job and most-used jobs first; resolves to a job id, `''` (All jobs), `'__none'` (not linked) or `null`
- `jobScope()` at `kit.js:68` : the tappable job row on top of a list ("All jobs" or "1234 · Smith reno"); opens `pickJob()`
- `group()` at `kit.js:83` : an inset grouped card with optional header and footer
- `more()` at `kit.js:92` : a quiet `<details>` disclosure for less-used fields
- `choice()` at `kit.js:101` : big radio-group buttons with tones; can be clearable
- `dangerRow()` at `kit.js:117` : the red last row (the caller confirms)
- `sheetFoot()` at `kit.js:122` : Cancel plus the primary button for a sheet footer
- `dayLabel()` / `monthLabel()` at `kit.js:127` / `:137` : "Today", "Yesterday", "Tue, Nov 24"; "November 2026"
- `groupBy()` at `kit.js:144` and `matches()` at `kit.js:151` : group rows by a key in first-seen order; simple search match
- Re-exports `jobLabel` from `electrical-app/js/lib/job-focus.js` (`kit.js:14`), and uses `jobFocus` and `rankJobs` from the same file.

## Which modules use it
| module | imports |
| --- | --- |
| [dailylog](dailylog.md) | `jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, monthLabel, groupBy, matches, loadKitCss` |
| [faverification](faverification.md) | same as dailylog |
| [irinspection](irinspection.md) | same as dailylog |
| [testing](testing.md) | same as dailylog |
| [punchlist](punchlist.md) | `jobScope, group, more, choice, dangerRow, sheetFoot, dayLabel, matches, loadKitCss` |
| [rfis](rfis.md) | `jobScope, group, more, dangerRow, sheetFoot, dayLabel, matches, loadKitCss` |
| [submittals](submittals.md) | same as rfis |
| [tickets](tickets.md) | `jobScope, group, more, dangerRow, dayLabel, groupBy, matches, loadKitCss` |
| [safety](safety.md) | `safety.js`: `dayLabel, groupBy, loadKitCss`; sub-files `actions`, `common` (`jobScope`), `dashboard`, `flha`, `incidents`, `inspections`, `jobinfo`, `talks`, `training` use `group`, `more`, `choice`, `sheetFoot`, `dayLabel`, `groupBy` |

[walkthroughs](walkthroughs.md) and [procurement](procurement.md) do not use the kit; they keep their own list layout and job filter.

## Data
None. It reads `jobs` through `store.list('jobs')` / `store.get('jobs', id)` for the picker and the job row.

## Permissions
None of its own. It shows whatever jobs the store holds for the signed-in user.

## Tests
- Unit: None found (no test imports `fielddocs/kit.js`; it is covered only through the modules that use it)
- E2E: `electrical-app/tests/e2e/safety.e2e.mjs` exercises it through the Safety screens
- Server: None

## Related docs
- [flow guide](../ux/flow-guide.md), [design brief](../ux/DESIGN-BRIEF.md)
- The modules in the table above

## Known gaps / next upgrades
- No unit test of its own.
- Walkthroughs and procurement still use their own job filter instead of `jobScope()`, so those two lists behave a little differently from the other field records.
- No TODO, VERIFY or FIXME comments in the file.
