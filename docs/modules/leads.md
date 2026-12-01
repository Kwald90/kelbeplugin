# Leads & funnels (`leads`)

A pipeline for enquiries, from first call to a won job, as a list, a kanban board or a conversion funnel.

## Purpose
The office records each enquiry as a lead: the work, the contact, an estimated value, a source and a next-action date. Leads move through the company's pipeline stages (editable in Settings, Sales pipeline). Moving a lead to a stage can enrol it in a follow-up sequence, and moving it to Won offers to create the job (and the client first if needed). Leads also arrive without anyone typing them: from Facebook Lead Ads and from the public online-booking form (as `kind: 'service'` leads).

## Screens
- `#/leads` : status card (follow-ups due and overdue, open pipeline value), search, and a List / Board / Funnel segment. The board is the default on screens 1024 px wide or more.
  - List: "Follow up now" first, then one group per open stage, leads on removed stages under "Other", won and lost behind a toggle. Swipe to change stage, call or email.
  - Board: one column per stage with count and value; drag a card to move it.
  - Funnel: win rate, lead-to-quote rate, average value, conversion by stage and pipeline value by source.
- `#/leads?view=list|board|funnel` picks the view. `#/leads?new=1&clientId=<id>` opens a new lead for a client.
- The lead sheet (no route of its own) has Call, Email, Create estimate, Create or open client, Create job (when won) and the follow-up sequence enrolments.

## Server routes/API
- None of its own for the screen: records sync through `/v1/sync` (see [sync](sync.md)). The module makes no direct API calls.
- `POST /api/v1/webhooks/facebook/:tenantId` (server/src/routes/v1/webhooks.js:91) : Facebook Lead Ads. It checks `X-Hub-Signature-256` against the app secret before doing anything (webhooks.js:98), dedupes on the leadgen id, fetches the lead and creates it with `createFacebookLead()` (server/src/integrations/leads.js:45).
- `GET /api/v1/webhooks/facebook/:tenantId` (webhooks.js:77) : Meta's verify-token handshake.
- `POST /api/v1/integrations/facebook/subscribe` (server/src/routes/v1/integrations.js:213) : subscribes the Page; plan feature `integrations.facebook`.
- `POST /api/v1/public/book/:slug` (server/src/routes/public-booking.js:71) : the public booking form; `createServiceLead()` in server/src/services/booking.js writes one `kind: 'service'` lead and an audit row.

## Code
- `electrical-app/js/modules/leads.js` : the screen
- `electrical-app/js/lib/pipeline.js` : stages and funnel maths
- `server/src/integrations/leads.js`, `server/src/integrations/facebook.js` : Facebook intake
- Key functions:
  - `setStage()` at `electrical-app/js/modules/leads.js:60` : change stage, start the stage's sequence, offer a job on Won
  - `createJobFromLead()` at `electrical-app/js/modules/leads.js:41` : client if missing, then a `scheduled` job linked to an unattached accepted estimate
  - `openLeadSheet()` at `electrical-app/js/modules/leads.js:85` : add or edit a lead, enrol it in a sequence
  - `leadDue()` at `electrical-app/js/modules/leads.js:30` : overdue or due today
  - `pipelineStages()` at `electrical-app/js/lib/pipeline.js:54`, `funnelOrder()` at `:82`, `reachedCounts()` at `:91`
  - `verifyFacebook()` at `server/src/integrations/facebook.js:12` and `mapLead()` at `:53`
  - `dueSteps()` at `server/src/integrations/leads.js:23` : queues day-0 steps on the server for a Facebook lead

## Data
- Writes `leads`: `title`, `contactName`, `phone`, `email`, `clientId`, `stage`, `valueCents`, `nextActionAt`, `source`, `notes`.
- Writes `enrolments` (`sequenceId`, `leadId`, `startedAt`, `stepIndex`, `status`), and on Won may write `clients` and `jobs`.
- Deleting a lead stops its enrolments.
- Table `leads` from server/migrations/0003_collections.sql; schema electrical-app/js/schema/leads.json; registry server/src/collections.js:76 (`status` column generated from `stage`).

## Permissions
- Module `perm`: `leads`. Switch `leads` in electrical-app/js/lib/modules.js, not core. Plan tier `pro` (electrical-app/js/plans.js:51); Facebook Lead Ads is `business` (`integrations.facebook`, plans.js).
- Server: read needs one of `leads`, `sequences`, `estimates`, `clients`; write needs `leads`, `estimates` or `sequences` (server/src/collections.js:76). Roles with `leads`: owner, admin, office (server/src/auth/permissions.js).
- A Facebook lead that arrives on a plan without the feature is not imported and the integration is set to error (webhooks.js:100).

## Tests
- Unit: electrical-app/tests/pipeline.test.mjs, electrical-app/tests/booking.test.mjs, electrical-app/tests/service-requests.test.mjs, electrical-app/tests/modules.test.mjs (switch defaults).
- E2E: None found.
- Server: server/test/integrations-unit.test.js (Facebook mapping, `dueSteps` checked against the PWA's `processSequences`), server/test/integrations.test.js (Facebook webhook), server/test/booking.test.js. Note: server/test/leads.test.js covers the HQ Enterprise form, not this module.

## Related docs
- [flow guide](../ux/flow-guide.md)
- Sibling modules: [sequences](sequences.md), [clients](clients.md), [servicerequests](servicerequests.md), [estimates](estimates.md), [jobs](jobs.md), [integrations](integrations.md)

## Known gaps / next upgrades
- Facebook leads that arrive after a downgrade get a 403 and are lost once Meta stops retrying; store them and show them locked instead (docs/BACKLOG.md:122).
- Steps after day 0 are queued only on a device: when someone opens Sequences or the dashboard, or moves a lead to a stage (docs/BACKLOG.md:120). See [sequences](sequences.md).
- No TODO or VERIFY comments in leads.js or lib/pipeline.js.
