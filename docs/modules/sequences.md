# Sequences (`sequences`)

Automatic follow-up steps for leads (email, text or task on a day schedule), the leads enrolled in them, and the outbox of messages they produce.

## Purpose
A sequence is a list of steps, each due a number of days after a lead is enrolled. When a step comes due, the app writes an `outbox` message with merge fields filled in (`{{name}}`, `{{fullname}}`, `{{company}}`, `{{job}}`). Leads are enrolled by hand from the lead sheet or the sequence editor, or automatically when a lead moves to a pipeline stage that names a sequence. An enrolment stops when its lead is won, lost or deleted. The office uses it so no enquiry is forgotten. The UI switch label is "Follow-ups".

## Screens
- `#/sequences` : a Sequences / Enrolled / Outbox segment, "Run now" in the nav bar and "New sequence" in the action bar. Opening the screen queues every due step.
  - `?tab=sequences` : each sequence with step count, length in days and active enrolments; swipe to pause or turn on.
  - `?tab=enrolments` : active enrolments by next due date, then finished or stopped; swipe to stop.
  - `?tab=outbox` : queued messages (or all); open one in Mail or Messages through a `mailto:`/`sms:` link, copy it, or mark it sent.
- `#/sequences/:id` : the editor: name, Active switch, steps (day, channel, subject, message; reorder or remove), Add step, enrol an open lead, Delete. Leaving with unsaved changes saves them.

## Server routes/API
- None of its own: records sync through `/v1/sync` (see [sync](sync.md)). The module makes no direct API calls.
- Queued `outbox` email and SMS records are sent by the server worker `integrations_dispatch` (every minute) through `dispatchTenant()` (server/src/integrations/outbox.js:80), using the company's own SendGrid or Resend (email) or Twilio (SMS) account, gated by the plan features `integrations.email` and `integrations.sms` (outbox.js:84). A text to a number that replied STOP is marked failed (outbox.js:122). Task steps are not sent.
- Facebook leads enrolled on arrival get their day-0 steps queued on the server (server/src/integrations/leads.js:23); see [leads](leads.md).

## Code
- `electrical-app/js/modules/sequences.js` : the screen and the step runner
- Key functions:
  - `processSequences()` at `electrical-app/js/modules/sequences.js:35` : queue every due step of every active enrolment; stop enrolments whose lead is won, lost or gone; skip paused sequences
  - `stepDueAt()` at `electrical-app/js/modules/sequences.js:26` : enrolment start plus the step's day offset
  - `mergeFields()` at `electrical-app/js/modules/sequences.js:17` : fill the four merge fields (copied on the server at server/src/integrations/leads.js:13)
  - `outboxTab()` at `electrical-app/js/modules/sequences.js:195` and `outboxHref()` at `:164` : the outbox list and its mail/sms links
  - `editorView()` at `electrical-app/js/modules/sequences.js:252` : the step editor; save sorts steps by day
  - `listView()` at `electrical-app/js/modules/sequences.js:220` : the three tabs
- `processSequences()` is also called from leads.js (stage changes, enrolment) and from electrical-app/js/modules/dashboard.js:59.

## Data
- Writes `sequences`: `name`, `active`, `steps[]` (`dayOffset`, `channel` email/sms/task, `subject`, `body`). New sequences start paused.
- Writes `enrolments`: `sequenceId`, `leadId`, `startedAt`, `stepIndex`, `status` (active, done, stopped).
- Writes `outbox`: `channel`, `to` (lead email or phone, else the client's), `subject`, `body`, `relatedId` (the lead), `status` (`queued`, then `sent` by hand or by the server), `dueAt`.
- Reads `leads`, `clients`, `settings.company.name`.
- Tables from server/migrations/0003_collections.sql; registry server/src/collections.js:77-79; schemas electrical-app/js/schema/sequences.json, enrolments.json, outbox.json.

## Permissions
- Module `perm`: `sequences`. Switch `sequences` in electrical-app/js/lib/modules.js, not core, `needs: 'leads'`. Plan tier `pro` (electrical-app/js/plans.js:54); sending SMS through Twilio is `integrations.sms` (business).
- Server: `sequences` collection read `sequences` or `leads`, write `sequences`; `enrolments` and `outbox` writable with `sequences` or `leads` (outbox also `estimates`, `invoices`) (server/src/collections.js:77-79). Roles with `sequences`: owner, admin, office.
- Outbox rows that cost money to send come from signed-in staff through sync, from the signature-checked Facebook webhook, or from server-side triggers; the module itself has no public entry point.

## Tests
- Unit: electrical-app/tests/modules.test.mjs (switch defaults and `needs`).
- E2E: None found.
- Server: server/test/integrations-unit.test.js (imports `processSequences` and checks the server's `dueSteps` gives the same messages), server/test/integrations.test.js (outbox sending).

## Related docs
- [email](../email/README.md), [flow guide](../ux/flow-guide.md)
- Sibling modules: [leads](leads.md), [clients](clients.md), [integrations](integrations.md), [dashboard](dashboard.md)

## Known gaps / next upgrades
- No server-side runner for later steps: steps after day 0 are queued only when a device opens Sequences or the dashboard, or a lead changes stage (docs/BACKLOG.md:120).
- The screen still says providers are not connected (electrical-app/js/modules/sequences.js:2-3 and :199), while the server now sends queued email and SMS when the company connected a provider. Failed outbox items are hidden unless "All messages" is on (docs/BACKLOG.md:121).
- CASL: confirm whether "reply unsubscribe" is enough in follow-up emails and texts, or a one-click link and consent records are needed (docs/BACKLOG.md:110).
- No TODO or VERIFY comments in sequences.js.
