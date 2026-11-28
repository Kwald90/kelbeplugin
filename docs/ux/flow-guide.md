# Fishtape flow guide

The rulebook for making every Fishtape screen feel like an iPhone app that flows like Uber.
Read it before you touch a module. The reference screens are **Today** (`js/modules/today.js`)
and **Jobs** (`js/modules/jobs.js`, `css/job-experience.css`): when this guide and those files
disagree, copy the files and fix the guide.

The people using this are electricians on iPhones and iPads, in trucks and on job sites, often
with gloves on and in bright light. Office staff use it at a desk.

## 1. Principles

1. **One clear thing per screen.** The current state sits on top as a status card. Everything
   else supports it.
2. **One big action, in thumb reach.** The screen's main action goes in the bottom action bar
   (`ui.actionBar`). A screen has one primary action, or none.
3. **Details and edits slide up in sheets.** Tap a row to see more; edit in a sheet; come back
   to where you were.
4. **Few choices, smart defaults, search first.** Lists start with a search field. Pre-fill the
   job (Working on), the date (today) and the person (me). Hide advanced options behind a row.
5. **Instant feedback.** Every tap responds: a pressed state, a top banner (`ui.toast`), a haptic
   in the iOS app (`ui.haptic`). Store writes are local first, so update the screen at once.
6. **Apple conventions.** System font, large titles that collapse into a nav bar, a back button
   on every pushed screen, inset grouped lists, segmented controls, swipe actions, a bottom tab
   bar, safe areas, 44pt targets, real dark mode.
7. **Keep the brand.** Amber (`--accent-fill`) marks the primary action and the selected tab or
   sidebar row; the zap is the logo. Amber is never used for body text (use `--accent`, which
   passes contrast).

## 2. Navigation

| Width | Navigation |
| --- | --- |
| up to 1023px (iPhone, iPad portrait) | Bottom tab bar: **Today, Jobs, Time, Files, More** |
| 1024px and wider (iPad landscape, desktop) | Labelled grouped sidebar (collapsible), no tab bar |

- The tabs are the same for every role (`lib/navigation.js tabNavigation`). A tab the person can't
  open (role or module switch) is replaced by the role's next destination, never left blank.
- **More** is a screen (`#/more`), not a dialog: the account row, a search field, Frequent, then
  every group as an inset list, then This device (notifications, sync, appearance).
- A route keeps its tab selected (`#/jobs/123` keeps Jobs). Anything else selects More.
  Tapping the selected tab again goes back to its first screen, then scrolls to the top.
- Home: phones and iPads land on Today for every role; the crew lands on Today everywhere;
  office staff at a desk land on the Dashboard.
- Transitions are automatic (`app.js route`): deeper in the same screen pushes, shallower pops,
  switching tabs fades. A nav-bar back button always pops. Back restores the list's scroll
  position. `prefers-reduced-motion` turns all of it off.
- Full-bleed screens (`fullBleed: true`, the drawing canvas) hide the tab bar.

## 3. Components

All in `js/ui.js`, styled in `css/app.css`, built from tokens only (`css/tokens.css`). Never
use a raw colour in a module; never re-style a component per module unless the guide allows it.

### Page: nav bar and large title

```js
root.append(ui.page({
  title: job.title,                       // large title; collapses into the nav bar on scroll
  subtitle: `${job.number} · ${client}`,  // one line
  back: { href: '#/jobs', label: 'Jobs' },// pushed screens only
  trailing: [ui.navButton({ text: 'Edit', label: 'Edit job', onClick })],  // 0-2 compact buttons
  search: ui.searchField({ placeholder: 'Jobs, customers, streets', onInput }), // lists
  className: 'is-reading',                // one column, 880px max: detail screens and Today
}, ...body));
```

- `actions` (buttons under the title) still works for old screens. New screens put create in
  the action bar or a `+` nav button, and secondary actions in rows.
- Root screens (tabs, More) have no back button. Pushed screens always do.

### Inset grouped list and rows

```js
ui.listGroup({ header: 'Today’s jobs', footer: 'Swipe a job for directions.' },
  ui.listRow({
    icon: 'briefcase', tone: 'orange',      // a coloured tile; or leading: node (avatar, dot)
    title: job.title, subtitle: '1234 · 42 Example St',
    value: '6 h',                           // right-aligned, muted
    badge: ui.statusBadge(job.status),      // optional
    href: `#/jobs/${job.id}`,               // or onClick; a chevron shows automatically
    swipe: [{ label: 'Work on', icon: 'briefcase', tone: 'accent', onClick }],
  }));
```

- Tones: `amber blue green red purple teal orange gray`. Swipe tones: `accent info success danger neutral`.
- `listGroup({ className: 'prominent' })` gives a big sentence-case header (content screens like
  Today). The default small header suits settings-style lists.
- Rows are 48px tall minimum. One line of title, one of subtitle; use `multiline: true` for notes.
- Swipe actions are also real buttons: Tab reaches them and they slide into view on focus. Never
  put the only way to do something in a swipe; offer it on the detail screen too.
- `danger: true` makes a red, centred action row (Delete job). Confirm with `ui.confirmDialog`.

### Bottom sheet

```js
const s = ui.openSheet({ title: 'Pick a job', subtitle, body, actions, detent: 'medium' });
s.setDetent('large'); s.close();
```

- Phones: slides up from the bottom with a grabber; fits its content up to the large detent;
  drag to resize between `medium` and `large`, drag down to dismiss. iPad and desktop: a centred
  form sheet. `dialog: true` is an alert (confirmations, one question).
- Escape, the scrim and the close button dismiss. Focus is trapped and returns on close.
- `formSheet`, `confirmDialog` and `promptDialog` use it; their APIs did not change.
- Footer buttons fill the width on phones (Cancel left, primary right). One primary per sheet.

### Action bar (the one big action)

```js
ui.actionBar({ label: 'Clock in at 1234', icon: 'play', onClick, dataset: { primary: 'clock-in' } },
  { label: '', icon: 'navigation', title: 'Directions', href });   // optional icon secondaries
```

- Phones and iPad portrait: pinned above the tab bar. Wide: a floating bar centred at the bottom
  of the content. On phones and iPad portrait the + wheel hides while a screen has an action bar.
- Variants: `primary` (amber, default), `dark` (ending something: Clock out), `tinted` (a state
  that is already on: Working on this job).

### Status card

```js
ui.statusCard({ tone: 'live', icon: 'zap', eyebrow: 'On the clock', since: entry.clockIn,
  title: 'Working at 1234 · Smith reno', meta: '42 Example St · Since 7:02 AM',
  action: ui.button(...), secondary: ui.button(...) });
```

- Tones: `live` (dark, with a pulsing dot: something is running), `accent`, `info`, `success`,
  `warning`, `danger`, `neutral`. `since` shows a live timer ("2 h 14 m").
- One per screen, at the top. It answers "where am I and what's next".

### Segmented control

```js
ui.segmented([{ id: 'active', label: 'Active', count: 4 }, { id: 'all', label: 'All' }], current,
  (id) => { current = id; draw(); }, { label: 'Which jobs' });
```

Two to five short choices that filter or switch one screen. For more, or for sibling screens
that need to stay reachable, `ui.tabs` draws a scrollable row with the same look.

### Search field, quick actions, empty state, toast, haptic

- `ui.searchField({ placeholder, onInput })`: under the large title (`page({ search })`).
- `ui.quickActions([{ label, icon, tone, href }])`: round tiles, 4 per row on phones.
- `ui.empty({ icon, title, text, action, compact })`: say what goes here and the one way to add it.
- `ui.toast(message, 'success' | 'error' | 'info' | 'warning')`: banner from the top. Say what
  happened in plain words ("Clocked in", "Task started. Time clock unchanged.").
- `ui.haptic('light' | 'medium' | 'selection' | 'success' | 'error')`: buttons in `actionBar`,
  segments, sheets, swipes and toasts already call it. Only add it to custom controls.
  It needs `@capacitor/haptics` in the iOS app; without it, it does nothing.

### Tokens worth knowing

`--bg` grouped background, `--surface` cells, `--fill` control tracks, `--separator` hairlines,
`--material` translucent bars, `--accent` amber text and links, `--accent-fill` amber fills,
`--status-bg` the live card, `--tile-*` row tiles. Type: `--fs-large-title`, `--fs-title2`,
`--fs-headline`, `--fs-body` (17), `--fs-subhead` (15), `--fs-footnote` (13), each with `--lh-*`.
Sizes: `--tap` 44px, `--row` 48px, `--navbar`, `--tabbar`. Edit `replica/design/tokens.json`,
then `node tools/gen-tokens.mjs` (it fails on any WCAG AA contrast pair in light or dark).

## 4. Screen patterns

### List → detail → sheet (Jobs)

1. **List** (`#/jobs`): large title, search field, segmented control, inset grouped list grouped
   by what matters (status, date). The person's current item (Working on) is pinned on top. Rows
   swipe for the two or three most common actions. Create goes in the action bar.
2. **Detail** (`#/jobs/<id>`): back to the list, Edit in the nav bar, a status card with the next
   step, an info list (customer, address, dates, status, people), then "On this job": one row per
   section. Danger actions last, as a red row. The main action (Work on this job) in the action bar.
3. **Section** (`#/jobs/<id>?tab=money`): its own screen with a back button to the detail and a
   scrollable row of sibling sections. Read-only data is a list, not a table.
4. **Sheet**: every edit (status, a form, a picker) opens in a sheet and returns to the same spot.

### Home (Today)

Status card (the shift: off the clock / on the clock with a timer / travelling / on break), the
one big action at the bottom (Clock in at the suggested job, Clock out, Arrived), then the day:
timeline, Working on, tasks, today's jobs, tickets, tomorrow, quick actions. Managers get a
segmented control for the crew's day.

### Create flows

- Start from where the person is: the + action bar on a list, or a row on the parent ("New ticket"
  on Today, "Request material" on a job). Pre-fill the job, date and person.
- One sheet, the fewest fields that make a valid record; everything else after saving. Title
  first. Primary button names the outcome ("Create job", "Add task", not "Submit").
- After saving: close the sheet, banner "Job J-1004 created", and open the new record if the
  person will want to keep going.

### Search

Lists over about eight items get a `searchField` under the title, filtering as you type over
everything a person might type (number, name, customer, street). Empty results say what to try.
More searches screens and settings (`lib/quickfind.js`).

### Pickers

A choice from a long list (a job, a person) is a sheet with a search field and rows, most-used
first (`rankJobs`, `rankByUse`). The current choice shows a check. `today.js pickJob` is the model.

## 5. Do and don't (from the Jobs screens)

| Before | After | Why |
| --- | --- | --- |
| A row of nine tabs under the job title | An "On this job" list; each section is its own screen with Back | Tabs that scroll off a phone hide sections; rows are 48pt and show counts |
| `<select>` for job status in the header | Status row → sheet with a check on the current status | Bigger targets; complete/invoiced still run the checklist |
| Back as an icon button among the actions | `‹ Jobs` in the nav bar | Where iOS puts it; the transition slides the right way |
| Delete as a trash icon next to Edit | A red "Delete job" row at the bottom, confirmed | Destructive actions go last and never sit next to Edit |
| Table of jobs on desktop, list on phones | One list everywhere, grouped by status, Working on pinned | One design to maintain; the list carries the same facts |
| Tables for schedule, time, material, permits | Lists with a tile, title, subtitle, value | Readable on a phone without sideways scrolling |
| "Work on this job" ghost button in the header | The big amber action at the bottom | The main thing you do on a job, where your thumb is |
| Status-coloured strip and "Next step" box | `statusCard` with the next step and its button | The same pattern on every screen |

Don't:
- Don't add a second primary button. If two actions compete, one becomes a row.
- Don't put a table on a phone screen for read-only data. Keep tables for wide editing grids.
- Don't hide the only path to an action in a swipe or a long press.
- Don't use `style="..."` attributes in markup strings: the CSP blocks them. `h(..., { style: {...} })` is fine.
- Don't fetch fonts or scripts from the web (CSP `default-src 'self'`).
- Don't rename classes and `data-*` hooks that tests use (see the checklist).

## 6. Checklist: restyle one module

1. Read the module and its CSS file; list what tests select in it
   (`grep -n "<class-or-data-attr>" electrical-app/tests/e2e/*.mjs`). Keep those hooks.
2. Wrap each screen in `ui.page` with a title, a subtitle if useful, `back` on pushed screens.
3. Lists: `searchField` (over about eight items), `segmented` filters, `listGroup`/`listRow` rows
   with the most common actions as swipes. Detail: `statusCard` on top, an info `listGroup`,
   sections as rows.
4. Pick the one primary action; put it in `actionBar`. Demote the rest to rows or `navButton`s.
5. Edits in `openSheet`/`formSheet`. Short questions in `confirmDialog`.
6. Replace read-only tables with lists. Keep `ui.table` only for wide editing grids, inside
   `.table-wrap` so it scrolls on its own.
7. Delete module CSS that the components now cover; keep what is truly specific. Tokens only.
8. Check 44pt targets, visible focus, labels on icon-only buttons (`title`/`aria-label`), and that
   every swipe action also exists on the detail screen.
9. Screenshot at 390×844, 820×1180 and 1440×900, light and dark; no horizontal scroll
   (`main.scrollWidth <= main.clientWidth`).
10. Run `node --test "electrical-app/tests/*.test.mjs"` and the module's e2e tests. If a test
    selected something that is gone on purpose, update the test to cover the new behaviour.
11. `node tools/gen-precache.mjs` if you added or removed files.

## 7. Phase 2: who restyles what

Shared files (edit only with care, one owner at a time): `js/ui.js`, `css/app.css`,
`css/tokens.css` (generated), `replica/design/tokens.json`, `js/app.js`, `js/lib/navigation.js`,
`css/ops.css` (used by Jobs, Schedule, Clients and others), `css/workplan.css` (task cards on
Today and Work plans), `js/lib/job-focus-ui.js`. Modules should not need to touch them; ask for a
component change instead of overriding it in a module.

Suggested groups (roughly even in size, few shared CSS files between groups):

| Group | Modules |
| --- | --- |
| A. Sales and customers | clients, leads, sequences, servicerequests, memberships, service, dashboard |
| B. Estimating and money | estimates, invoices, getpaid, books, monthend, reports, assemblies, pricelists |
| C. Purchasing and stock | purchasing, procurement, inventory, materials, quickbooks |
| D. Field records | dailylog, punchlist, rfis, submittals, faverification, irinspection, testing, tickets, safety |
| E. Plans and drawings | drawings, drawingrevisions, files, walkthroughs, measure (canvas stays full-bleed) |
| F. Tools | calcs, bending, wireruns, panels, controlpanels |
| G. People and planning | schedule, workplan, employees, labour, sops, compliance |
| H. Admin and account | settings, integrations, billing, account, onboarding, import, developer, security, help, notifications, assistant |

`time.js` and `css/time.css` belong to the time-tracking workstream; restyle them only after it
lands, with that owner.
