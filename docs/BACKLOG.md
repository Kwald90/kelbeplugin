# Backlog

Open items raised while building. Newest decisions live in [BUILD-PLAN.md](BUILD-PLAN.md).
Tag: **K** needs Kelvin, **legal** needs a lawyer or accountant, **dev** is code.

## Product direction (2026-11-08, Kelvin)

Kelvin reviewed an expert gap analysis (three rounds) and set direction.

**Decisions**
- **Tenancy:** keep the current **hardened shared Postgres + `FORCE ROW LEVEL SECURITY`** model. NOT
  multi-entity single-login — each company is a fully separate tenant (own login, own data, no bridge).
  Dedicated DB-per-tenant stays an option for one enterprise client later without an app change.
  RULE: every new tenant table gets `FORCE ROW LEVEL SECURITY`, a `(tenant_id, …)` index, and lives
  behind `withTenant`.
- **First lane: residential service shop**, with a hard "everything flows nice + user-friendly setup"
  constraint. Claude is driving this lane directly.

**Migration numbers consumed (shipped v0.15.0 / v0.16.0 / v0.17.0):** 0171 control panels · 0172 punch
list · 0173 daily log · 0174 fire-alarm verification · 0175 thermal/IR · **0176 FREE (unused)** · 0177
RFI · 0178 submittal · 0179 drawing register · 0180 procurement · 0181 booking_pages (public slug→tenant,
no RLS) · 0182 service_memberships · 0183 measurements (AR tape saved lengths). **Next free migration =
0184** (0176 also still free).

**Resi-service roadmap (build order):** (1) online service-request / booking front door (public
per-tenant intake → lead/job; none today) · (2) request → scheduled job → dispatch glue · (3) customer
"on-the-way" ETA (reuse time-clock travel; email via SendGrid now, SMS later) · (4) on-site quote →
e-sign → invoice → pay in one flow · (5) review/reputation ask on job close · (6) residential
membership/service plans (recurring Stripe).

**SHIPPED 2026-11-09 (two waves of parallel agents, orchestrator-integrated):**
- **v0.15.0 (wave 1):** engineering calc pack (arc-flash+Z462 screening, SCCR, transformer, cable-pull,
  duct-bank, grounding — Calcs tabs); control panels; punch list; daily log; resi service-request
  foundation (lib/service-requests.js, reuses leads — no UI yet); marketing site resi-first.
- **v0.16.0 (wave 2):** fire-alarm ULC S537 verification + thermal/IR; RFI + submittal logs; drawing
  register + procurement/long-lead; solar PV/ESS/generator calc tabs.
- **v0.17.0 (wave 3 — the resi service lane):** online booking front door (EMBED widget / hosted link +
  iframe, NOT subdomains) → `kind:'service'` lead in the right tenant via a public slug→tenant resolver
  (`booking_pages`, mig 0181, no RLS); in-app service-request inbox/triage (`#/servicerequests`, switch
  `booking`, group sales); customer "on-the-way" ETA + review-ask emails (SendGrid, reuse time-clock
  travel + job-close, dedupe via outbox ids, `settings.notifications`, no new collection); residential
  membership/service plans (`serviceMemberships`, mig 0182, recurring Stripe via the existing webhook
  pipeline, manual fallback). Public booking endpoint security-reviewed + verified live (only `/embed`
  is frameable; rest of app keeps `frame-ancestors 'none'`). Pending Kelvin: Stripe per shop + webhook
  events; GST/HST on memberships (left all-in, no tax assumption); SMS later (Twilio; outbox has an sms
  channel).
- **v0.18.0 (resi roadmap step 4 — close the sale):** a new **Get paid** flow (`#/getpaid`, money group,
  off by default, pro) that walks a job quote → customer signature → invoice → payment as one guided
  checklist. Pure client orchestration — NO new collection/migration/server change: it reuses the
  estimate sign+accept (exported `acceptSideEffects`), the invoice-from-estimate builder
  (`#/invoices/new?estimateId=`) and the existing Stripe pay-link (`invoiceOnlineTools`), falling back
  to recording cash/cheque. Render-checked in the real PWA. Resi roadmap now: steps 1–5 done; step 6
  (membership plans) done in v0.17.0; only deeper dispatch/booking polish remains.
- **v0.19.0–v0.21.0:** global quick-find search (Ctrl/Cmd+K, synonym-aware); AI assistant re-enabled
  and able to run on **Gemini** (chat.js chooseProvider; reuses the HQ gemini.api_key; business tier);
  **AR tape** standalone feature `#/measure` (camera measure or type-in → save to the `measurements`
  collection, mig 0183, starter tier). Hotfix v0.20.1: nav-crowding from the search button + a Gemini
  tool-schema bug (enum on integer CEC tool fields 400'd the CEC helper).
- All pro-tier, OFF by default; four office modules under a new "Office & project admin" switch group.
  All waves shipped to production + TestFlight. **Pending Kelvin VERIFY:** arc-flash IEEE 1584-2018
  purchase (screening-only until then); CEC Section 64/46 rule numbers (solar/ESS/gen); ULC S537 device
  list; NETA ΔT severity bands.

**Vetted gap backlog for later lanes** (confirmed NOT built):
- **Commercial/GC:** WIP %-complete billing, schedule-of-values progress draws, RFI + submittal logs,
  3-week look-ahead / Gantt, drawing revision control.
- **Industrial:** control-panel package (in flight), arc-flash/coordination (in flight), solar/ESS +
  CEC Section 64 interconnection, fire-alarm ULC S537 verification certs, generator/ATS standby.
- **Service/resi extras:** thermal/IR inspection reports, warranty/callback (RMA) loop.
- **Platform:** bilingual EN/FR (no i18n today), Android/Play build, 2FA/SSO, data export, webhooks/API.
- **Finance (beyond receivables):** AP vendor-bill entry + bill pay, cash-flow forecast,
  overhead-recovery / break-even.
- **People:** apprentice logbook → provincial board format, qualification matrix, PTO/WSIB.
- **Already strong — do NOT re-pitch:** CEC Section 8 load calcs incl. EVEMS, bonding, receivables
  (aging/statements/interest/dunning/holdback), certifications w/ expiry, permits + inspections,
  closeout w/ substantial-completion, job costing, certified payroll.

## Needs Kelvin

- **K** iOS device acceptance and public App Store release: the FishTapeHQ app record exists, and `1.0 (20261023.25)` is available to the internal TG Electrical TestFlight group (verified 2026-10-22). Complete the device checks and public-release review in [the release record](mobile/UX-TESTFLIGHT.md).
- **K** Production VPS at dotmoose: host, SSH access, OS, data-centre country, disk encryption.
- **K** Domain: confirm the spelling registered (fishtapehq.com vs fishtapewq.com) and point DNS (`app.`, `hq.`, `status.`).
- **K** Real tier prices (placeholders in `electrical-app/js/plans.js`), the failed-payment grace period (7 days now), the trial length (14 days now, `TRIAL_DAYS`) and the deleted-company grace (30 days now).
- **K** Self-serve sign-up: the published terms say the $1 deposit is refunded on request when someone cancels during the trial (by hand in Stripe for now; make it automatic). Keep an abandoned sign-up's email for follow-up, or wipe it at expiry (today: wiped)? GST/HST on the deposit? Run `node scripts/stripe-setup.js` to create `fishtape_signup_deposit_cad`, and add the `checkout.session.expired`/`async_payment_*` events to the platform webhook.
- **legal** Terms of Service are published (site/terms.html, 2027-01-01) after two AI reviews, no lawyer. Before sign-up opens: a lawyer's read, the company's exact registered name on the page, French terms or Quebec stays closed, insurance (technology errors and omissions).
- **ops** Before the first paying company: `tenant_purge` must delete uploaded files and site videos (it deletes rows only), back up FILES_DIR and MEDIA_DIR (backups hold the database only), email the owner when a payment fails, and set the Stripe portal to cancel at the period's end.
- **legal** QuickBooks: read Intuit's developer terms 8.2(f) in full. It may require deleting records that came from QuickBooks within 30 days of a disconnect; today only the links are deleted.
- **K** When a subscription is cancelled or unpaid past grace: free Starter (current behaviour) or suspend the company?
- **K** Charge GST/HST on Fishtape subscriptions through Stripe Tax, or another way? Needs a GST/HST registration for Fishtape itself.
- **K** TG Electrical's province, GST/HST number and ECRA/ESA numbers.
- **K** Which benders the crew uses (make, sizes, hydraulic shoes) and the box-offset rule used in the field.
- **K** Buy CSA C22.1:24 to clear the `VERIFY` items (`docs/code/verify.md`, `docs/field/*.md`).
- **K** "Ask us to set this up": real address (placeholder `setup@fishtapehq.com`) and price.
- **K** "FB Muse": Facebook Lead Ads (built) or Meta's Muse AI model?
- **K** AI defaults: a US$50/month cap per company, the model (Opus 5.5 now, about US$0.10–0.15 per drafted estimate, unmeasured; `AI_MODEL` can switch to a cheaper one), whether MCP agents with an API key may create and update records or only read and draft (connected apps: the person picks), the price of connected apps (every plan for now, `mcp` in `plans.js`), and keeping chats (with photos) 180 days.
- **K** GitHub: make `claude/electrical-concept-app-h4qz12` the default branch, turn on branch protection ("CI passed"), private vulnerability reporting, and the `staging`/`production` environments with secrets (`docs/runbooks/deploy-staging.md`). Dependency graph and Dependabot vulnerability alerts enabled with Kelvin's approval on 2026-10-21; see [CI remediation](ux/CI-REMEDIATION.md).
- **K** Offsite backup target in Canada, an uptime monitor, a backup heartbeat URL.
- **K** Move the backup private key (`C:\Users\Kelvin\.fishtape-keys\fishtape-staging-backup.key`) into the password manager and onto a USB stick.
- **K** Change the build Mac's password and turn on "Prevent automatic sleeping when the display is off".

## Running Fishtape as a business (Kelvin)

- **K** Decide which company sells Fishtape (True Collar Built's Stripe account takes the payments today), its GST/HST registration (required once taxable sales pass $30,000 in four quarters; voluntary earlier lets you claim input tax credits) and bookkeeping for SaaS revenue.
- **K** File a CIPO trademark application for "Fishtape" (software, class 9 and 42) before spending on marketing.
- **K** Insurance: technology errors & omissions and cyber liability before taking paying customers.
- **K** Support: hours, response times, refund and cancellation policy (shown on pricing and in the terms).
- **K** An external uptime monitor (the status page on the same box goes down with it).
- **K** Hero videos (prompts in `docs/marketing/hero-video-prompts.md`) and product screenshots for the landing page.

## Needs a professional

- **legal** CASL: is "reply unsubscribe" enough in follow-up emails and SMS, or do we need a one-click unsubscribe link and consent records?
- **legal** PST on Saskatchewan and Manitoba contracts (labour taxed) and BC mixed real-property/goods jobs: confirm defaults with an accountant.
- **legal** Privacy policy and terms (PIPEDA, provincial laws), and the export-compliance answer for the App Store. `site/terms.html` and `site/privacy.html` are DRAFT placeholders linked from the sign-up form; bump `TERMS_VERSION` in `server/src/services/signup.js` when they change.

## Code

- **dev** `electrical-app/tests/e2e/onboarding.e2e.mjs` (codex sprint-02, never run in CI since e2e needs Chrome) has pre-existing failures from the "security log shows the company audit log from the server" step onward: it times out waiting for the server audit rows to render. The audit feature itself is real and server-tested (services/audit.js, api_key.revoke event, 989 server tests pass); this is a test timing/selector issue in the never-run e2e. The "rates/logo/crew" steps were a real test bug (toggling an already-open step shut) and are fixed. Get the whole onboarding.e2e green in a dedicated pass and add it to CI with a headless-Chrome runner.
- **dev, implemented on `codex/ux-sprint-02`, pending merge** Estimate next-step guidance restored alongside R1 signing/deposit/revision controls; see [Sprint 02](ux/SPRINT-02.md) for validation.
- **dev** Signed estimates: existing `readOnly` combines plan locks with signed-record freezing, preventing Revise and Create job for an unlinked signed quote. Separate immutable quote fields from authorized handoff/revision actions with server-contract regression coverage; keep signed evidence unchanged.
- **dev** Quote defaults: new estimate creation currently initializes material markup to zero, while setup stores a company markup. Decide and test how company defaults should seed new quotes; onboarding now asks users to review each quote's pricing rather than promising automatic application.
- **dev** Server-side sequence runner: steps after day 0 are only queued when someone opens Sequences.
- **dev** Sequences screen still says providers aren't connected and hides failed outbox items unless "Show sent" is on.
- **dev** Facebook leads after a downgrade get a 403 and are lost once Meta stops retrying: store them and show them as locked instead.
- **dev** Stripe refunds don't sync back; emailed invoices carry a summary and pay link but no PDF attachment.
- **dev** A dev script that serves the PWA with an `/api/` proxy to a local API (the E2E driver has one).
- **dev** Photos and drawing underlays as data URLs: move to object storage. A dense 20-sheet plan set is about 140 MB held in memory and synced as whole records (each sheet up to ~7 MB).
- **dev** Plan sets: the wire-runs plan picker still copies full drawings; job and client tabs list sheets one by one instead of grouped; read sheet numbers from the title block when a PDF has no page labels.
- **dev** Server hardening from the platform review: HQ-only mode for `hq-api`, `__Host-` session cookie, decrypt-only previous master key for rotation, a CSP report endpoint, a full resync after a database restore.
- **dev** `docs/architecture/api.md`: add the integrations, webhooks, `/me` and pay-link endpoints.
- **dev** Drop `blob:` from `worker-src` after a test pass with the self-hosted pdf.js.
- **dev** BC jobs with mixed tax treatment need tax per line, not per document.
- **dev** CEC Table 14 (other occupancies) not built: no reliable source found.
- **dev** Client portal (homeowners/GCs view, sign and pay) once integrations are live.
- **dev** QuickBooks Online two-way sync: built from [the contract](integrations/quickbooks.md) and running against the fake QuickBooks server until Intuit keys exist (see "QuickBooks Online" below). The CSV export at `#/import/export` stays for Starter (formats in `docs/code/imports.md`).
- **dev** Imports: undo only on the device that ran it (batches in local meta); a server-side import job for files over 20,000 rows; VERIFY QuickBooks export headers and CA tax code names with a real QuickBooks file.
- **dev** Notifications: jobs assigned, time to approve and expiring items are worked out on each device; move them server-side (notify() on job/time writes) so the daily email includes them.
- **dev** Production nginx: serve `site/` (pricing, Enterprise form) on the marketing domain once it's confirmed, and the status page on `status.` (today it returns the status JSON).
- **dev** Production nginx: serve `site/` (pricing, Enterprise form, sign-up, terms, privacy) on the marketing domain once it's confirmed, with `location = /signup { return 302 /site/signup.html$is_args$args; }` (or a rewrite), and set `SIGNUP_PAGE_URL`; and the status page on `status.` (today it returns the status JSON).
- **dev** Sign-up: the new company's Settings start with the app defaults (province ON), not the province chosen at sign-up; seed `settings.company` (name, province) when the company is created. The welcome link is web-only (`session.js` does not ask for a bearer token on it in the iOS app).
- **dev** Google/Microsoft sign-in in the iOS app (hidden there today): native OIDC through `ASWebAuthenticationSession` with PKCE, and a server endpoint that returns a bearer session instead of a cookie.

## Requested next (Kelvin and Travis, 2026-10-20)

- **dev** Permits on new jobs: "Does this job need a permit?" when a job is created; create the permit (authority by province, e.g. Manitoba Hydro), list the inspections it needs (rough-in, service, final), remind when each is due, and open the authority's online portal in one tap. No public booking API is known for Manitoba Hydro, so booking stays a person's click: VERIFY.
- **dev** Trailer and van layout maps: draw shelves and bins. Aisle, row and bin, "where is it?" search and counting shipped in v0.34.0 ([shelf](modules/shelf.md)); the drawn map is what is left.
- **dev** Tool tracking: QR labels, NFC tags (written from Android Chrome), sign-out by person and job, and late returns shipped in v0.34.0 ([toolbox](modules/toolbox.md)). Left: CoreNFC in the iOS app, a message to whoever has a late tool, and fixed RFID gate readers on trailers (hardware choice and an integration: research).
- **K + dev** Accounting to replace QuickBooks (Kelvin and Travis want Sage-level): phase it. 1) job costing and supplier bills (AP) with receipt capture, 2) bank feeds and reconciliation, general ledger and financial statements, 3) payroll through a Canadian payroll provider integration (Wagepoint/Payworks) rather than computing CRA source deductions ourselves, with a CPA advising on the ledger design.
- **dev** Canvas tool polish (precision, selection, eraser, lasso, undo) after the pen-dropout fix.

- **dev** Module switches / T&M / material requests follow-ups: email the material list through the company's own email integration (today the platform outbox); pick up a changed send time immediately (the worker re-reads it hourly); a "turned off" note in Help search results; seed `settings` (modules, province) server-side when a company is created; per-employee bill rates in Employees (`billRateCents` is read but has no field yet); T&M progress invoices for change orders.
- **K** Material requests: who in the office gets the bell (owner, admin, office today), and whether foremen should too.

## GPS time tracking (2026-10-20)

- **K** Email NRCan (geo@nrcan-rncan.gc.ca) for a written OK to use the Geolocator in a commercial SaaS; until then "Find address" is VERIFY (the pin drop needs nothing).
- **K** App Privacy answers in App Store Connect: precise location, linked to the user, app functionality, before the next TestFlight build.
- **legal** Counsel to confirm the consent model by province (may an employer require location on the clock?) and the notice wording.
- **dev** Try the geofence plugin on an iPhone: permission prompts, background relaunch, force-quit, reboot, battery over a day.
- **dev** Wagepoint: check "Fill my Wagepoint template" against a real downloaded template (income-code header names).
- **dev** QuickBooks Online (Canada) has no hours import: approved time goes through the API as TimeActivity with the QuickBooks sync (contract 4.11); VERIFY that Canadian payroll reads it (contract 11.4 item 7).
- **dev** Overtime cases not automated: SK holiday weeks (32 h) and 10-hour-day schedules, NS construction (110 h per 2 weeks) and apprentices, Ontario averaging.
- **dev** A shift past midnight counts on the day it started; split it if a province or agreement needs that.
- **dev** Flag implausible fixes (accuracy exactly 0 m, impossible speed) as possible spoofing (TM-LOC-04).

## QuickBooks Online (2026-10-20)

Contract: [docs/integrations/quickbooks.md](integrations/quickbooks.md). Support: [runbooks/quickbooks-support.md](runbooks/quickbooks-support.md).

- **K** The checklist in contract section 1.3: Intuit developer account and the **Fishtape** app (accounting scope only), a Canadian sandbox company (Plus), development redirect URI and webhook on staging, the four `QBO_*` values on staging with `set-env.sh`, TG Electrical's QuickBooks settings (custom transaction numbers on, the GST/PST MB code at 5% + 7%, Projects, Payroll, Time), and later the production app details and the App Assessment Questionnaire.
- **K** The open questions in contract section 13. The code uses the stated defaults until they are answered (for example: two-step sign-in for every QuickBooks change, sub-customers for jobs, Stripe through a "Stripe" clearing account, a practice week in shadow mode, the assistant may read synced records with disclosure).
- **K** Hosting region of staging (DreamHost, probably US) and of production before production Intuit keys go anywhere; record it in [vendor-management.md](compliance/vendor-management.md#intuit-quickbooks-online).
- **K** Intuit's annual security review and a vulnerability scan within 2 weeks when Intuit asks: add both to the compliance calendar once the app is approved.
- **K** Whether to buy Intuit's Silver tier when HQ warns at 70% of the 500,000 monthly reads (free Builder tier until then; about CA$425 a month, VERIFY).
- **legal** TG's accountant: Manitoba RST on supplier bills not recoverable (default), the tax code for Stripe fees (default none), the QuickBooks codes for each "no tax" reason, the Stripe clearing account and the Stripe cutover date, payroll hours from Fishtape or QuickBooks Time, the pay-period lock.
- **legal** Terms and privacy policy (`site/terms.html`, `site/privacy.html`): name Intuit QuickBooks as a service the customer connects, disclose that Fishtape's assistant reads records that sync with QuickBooks, carry "QuickBooks and Intuit are trademarks of Intuit Inc.", and be on a public URL (Intuit needs both URLs).
- **dev** Run the sandbox VERIFY list (contract 11.4) and record the answers in the contract before go-live.
- **dev** Client portal rule (contract 1.2, TM-QBO-07): before any portal route serves records, it must hide documents in `needs_review` and documents created by the QuickBooks pull until an office user releases them.
- **dev** Companies already connected to Stripe that connect QuickBooks must add the read permissions (PaymentIntents, Charges, Balance, Payouts) to their restricted key and the `payout.*` events to their webhook (`electrical-app/guides/stripe.md`), or fees and payouts never reach QuickBooks. Stripe is read for the books only for a company on QuickBooks; a refused read turns its Stripe card to "error", and the hourly `integrations_housekeeping` asks again (each payment or payout at most every 6 hours, for 90 days) once the key is fixed. A softer warning on the card instead of "error" would be kinder.
- **dev** Stripe refunds and disputes are not booked: a payout that holds one goes to review and the bookkeeper enters it by hand (contract 4.9).
- **dev** `stripe_payouts` has no purge before the tenant is deleted (kept 7 years like payments); add one when payments get a retention rule.
- **dev** Full reconcile (`server/src/qbo/pull.js` `fullReconcileRun`): a list that reaches the 50,000 cap still counts as finished, so the cursor moves and the rest is never pulled; the paging has no ORDERBY (STARTPOSITION pages can skip or repeat rows) and no resume point (a reconcile that runs out of time starts again from the first page). Page forward by `LastUpdatedTime` instead, and return false at the cap. The query literal is on the VERIFY list (contract 11.4 item 24).
- **dev** Decision for the contract (5.2 step 3): a stale device write stores the fields it changed over the server copy without comparing edit times per field, so an older offline edit can overwrite a newer office edit of the same (non-money) field. Compare per-field times, or accept it.
- **dev** `settle()` counts only `pending` payment links on the Fishtape side: a Fishtape payment still waiting in the outbox with no link is not counted, so a settlement can show briefly until it is pushed.
- **dev** `server/src/qbo/lookup.js` renumber reads every `INV-%` DocNumber (up to 50 CorePlus pages) to find the next free number. Ordering by DocNumber is a string sort, so it needs another approach (a numeric range query, or a cached high-water mark).
- **dev** The record view's `?live=1` read goes through the per-user look-up limit but not the 60-second look-up cache (contract 7.8).
- **dev** Wizard baseline for payments (W2 `baseline.js`): a differing date, method or reference is aliased instead of going to `needs_review/wizard_differs`, so a date mismatch stays silent. Decide in the contract (6.4) whether to send it to review.
- **dev** Line pairing (`meta.lineIds`, `meta.lossyLines`) is by position; pair on the canonical line content before falling back to the index. A bill line on a linked client while the Fishtape line has no job still compares unequal (L null, R client).
- **dev** Tests still missing (W3 reviewers): the sweep-busy re-queue, the plan gate on `qbo_cdc`/`qbo_check`, the reference refresh skip under an HQ pause, the `live=1` look-up limit, a TimeActivity delete or merge confirmed by a read, a poison inbox row after 5 tries, a write refused because a module is off, the look-up cache and budget, a foreman's approved time pushed end to end, and removing `writeMode` while in shadow (goes live) or `jobsAsSubCustomers` (checked against the lock).
- **dev** Shadow mode (practice week): unprocessed `qbo_inbox` rows (TimeActivity, merges) are never marked processed in shadow, so the dispatcher queues a pass for that tenant every minute until it goes live. Outbox rows and the pull are paced (contract 5.8); the inbox needs the same treatment (for example a `not_before` on inbox rows looked at in shadow).
- **dev** At release: `tools/site/features.mjs` (integrations notes, the `quickbooks` plan entry), `tools/site/pages.mjs` (the "Coming." note on switching-from-quickbooks) with `electrical-app/tests/site-pages.test.mjs`, then `node tools/site/build.mjs`. Until Intuit approves, `site/pricing.html` lists "QuickBooks Online sync" as a Pro feature: add a "coming" filter in `tools/site/build.mjs`, or Kelvin approves showing it.
- **K** Open question 13.11 as built: the assistant cannot read vendors, bills or purchase orders (`server/src/ai/data.js` `ASSISTANT_COLLECTIONS` leaves them out), although the default says synced records stay readable. Decide whether to add them. The same answer covers `part_prices` and `job_parts` (`server/src/ai/tools/parts.js`), which connected apps and API keys have and the in-app assistant does not.
- **K** Parts & prices ([module](modules/parts.md)): set its price and plan. Until then `parts` and `integrations.ai` are on every plan, and with them suppliers, bills and price-book items.
- **K** Real invoices (PDF and Excel) from EECOL, Anixter, Westburne and Cobbe's to prove the reader on; it has only seen made-up ones.
- **dev** After deploy: read one scan each with a real Claude, ChatGPT and Gemini key, and compare the metered cost with the provider's bill.
- **K** Intuit's official "Connect to QuickBooks" button: download it with its licence into `electrical-app/img/intuit/` (the README says how) and set `CONNECT_BUTTON_ASSET`; until then a plain button is shown.

## Process

- Cloud agents push straight to the deploy branch. Agents should work on their own branches and open pull requests; the deploy branch should only move by merge.
