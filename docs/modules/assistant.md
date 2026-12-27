# Assistant (`assistant`)

Chat with the Fishtape assistant and the CEC helper, review AI drafts and background suggestions, connect outside agents.

## Purpose
The assistant answers questions about the company's records, drafts estimates and invoices, and
answers code questions with the CEC calculators. Background agents run daily checks and draft
follow-ups for a manager to approve. Every call uses the company's own Anthropic key and counts
against a monthly cap. The AI only drafts; a person accepts, approves or discards it here. The
module also adds an "Ask Fishtape" button on estimates, invoices and jobs.

## Screens
- `#/assistant` : the chat (tab `chat`)
- `#/assistant/cec` : the CEC helper chat
- `#/assistant/drafts` : estimate and invoice drafts waiting for a decision
- `#/assistant/suggestions` : background suggestions to approve or dismiss, and "run now" for managers
- `#/assistant/agents` : how to connect outside agents (MCP) with an API key, and the AI settings card (cap, background options) for owners and admins
- "Ask Fishtape" button : shown on estimate, invoice and job screens (`updateAskButton()`, `openAsk()`)

## Server routes/API
All in `server/src/routes/v1/ai.js`, sessions only (API keys use `/api/mcp`):
- `GET /api/v1/ai/status` : connected, in plan, month usage and cap (:50)
- `PUT /api/v1/ai/settings` : monthly cap and background options, owner or admin (:74)
- `GET /api/v1/ai/usage` : month usage by feature, managers (:104)
- `POST /api/v1/ai/conversations`, `GET /api/v1/ai/conversations`, `GET` and `DELETE /api/v1/ai/conversations/:id` (:114, :138, :140, :143)
- `POST /api/v1/ai/conversations/:id/messages` : send a message; the reply streams as server-sent events (:146)
- `GET /api/v1/ai/drafts`, `GET /api/v1/ai/drafts/:id`, `POST .../accept`, `POST .../discard` (:178, :183, :186, :191)
- `GET /api/v1/ai/suggestions`, `POST .../:id/approve`, `POST .../:id/dismiss` (:213, :227, :248)
- `POST /api/v1/ai/background/run` : run the checks now, managers, at most every 10 minutes (:258)
- MCP for outside agents: `POST /api/mcp` (`server/src/routes/mcp.js:35`), see [developer](developer.md)

## Code
- `electrical-app/js/modules/assistant.js` : the screen, tabs and the Ask button
- `electrical-app/js/lib/assistant-api.js` : fetch wrapper, SSE reader, photo resize, reply rendering
- `server/src/ai/*` : `chat.js` (tool-use loop), `prompts.js`, `tools/`, `data.js` (tenant reads), `drafts.js`, `usage.js` (cost and cap), `background.js`, `jobs.js`, `mcp.js`, `gemini-client.js`
- Key functions:
  - `chatPanel()` at `electrical-app/js/modules/assistant.js:116` the chat UI for both modes
  - `draftCard()` at `electrical-app/js/modules/assistant.js:276` accept or discard a draft
  - `suggestionsTab()` at `electrical-app/js/modules/assistant.js:358` approve or dismiss suggestions
  - `streamMessage()` at `electrical-app/js/lib/assistant-api.js:61` reads the event stream
  - `assertUnderCap()` at `server/src/ai/usage.js:106` refuses with 429 `ai_cap_reached`
  - `acceptDraft()` at `server/src/ai/drafts.js:267` turns a draft into a real record
  - `scanTenant()` at `server/src/ai/background.js:188` the daily checks for one company

## Data
- Reads records through the server only. `ASSISTANT_COLLECTIONS` (`server/src/ai/data.js:26`) lists what the assistant may read.
- Server tables (`server/migrations/0050_ai.sql`): `ai_settings`, `ai_conversations`,
  `ai_messages`, `ai_drafts`, `ai_suggestions`, `ai_usage`, `ai_agent_runs`.
- An accepted draft becomes an `estimates` or `invoices` record; an approved suggestion queues an `outbox` message.
- Worker jobs (`server/src/ai/jobs.js`): `ai_background_dispatch`, `ai_background_scan`, `ai_purge`.

## Permissions
- Before anything is sent to an AI company the person is asked (`electrical-app/js/lib/ai-consent.js`, `askAi(ui, provider)`): one answer per company, saved in `users.prefs` (`aiAnthropic`, `aiOpenai`, `aiGemini`), changed in Account; a crew PIN is asked every visit. Any new AI feature must call it first. Tests: `ai-consent.test.mjs`, `parts.e2e.mjs ai`.
- Module `perm`: `dashboard`. Switch `assistant` in `electrical-app/js/lib/modules.js` (not core).
- Plan: `assistant`, `ai.assistant`, `ai.cec` and `ai.background` are `business`; `mcp` is on every plan ([connectors](connectors.md)) (`electrical-app/js/plans.js`).
- Server: chat routes need the `assistant` module on (`requireModule`, `ai.js:112`) and the plan
  feature for the mode (`server/src/ai/chat.js:103`). Settings need owner or admin; usage and run-now need a manager.
  Suggestions are filtered by the permission each kind needs (`SUGGESTION_READ`, `ai.js:29`).
- Cost cap: default US$50 a month (`AI_DEFAULT_MONTHLY_CAP_CENTS`, `server/src/ai/config.js:37`).

## Tests
- Unit: `electrical-app/tests/session-native.test.mjs` (assistant-api in the iOS shell).
- E2E: None found.
- Server: `server/test/ai.test.js`, `server/test/ai-agents.test.js`, `server/test/ai-gemini.test.js`, `server/test/mcp.test.js`.

## Related docs
- [Fishtape AI](../ai/README.md), [MCP](../ai/mcp.md), [code books](../code/README.md)
- Sibling modules: [integrations](integrations.md), [developer](developer.md), [estimates](estimates.md), [invoices](invoices.md), [notifications](notifications.md)

## Known gaps / next upgrades
- AI defaults still need a decision: the US$50 cap, the model, whether MCP agents may write, and keeping chats 180 days (docs/BACKLOG.md:93).
- The assistant cannot read vendors, bills or purchase orders; decide whether to add them (docs/BACKLOG.md:191).
- AI receptionist and after-hours booking on top of the assistant (docs/releases/gap-analysis-2026-10.md:239).
- The comment above `assistant: 'business'` in `electrical-app/js/plans.js` says the module is hidden, but `lib/modules.js` and `modules/index.js` register it; the comment is stale.
