# Email (`email`)

Fishtape's own outgoing email, company email through each company's own key, inbound mail for HQ and supplier invoices, and HQ Mail.

## Purpose
There are three mail paths. Platform email (password resets, invites, HQ alerts, support confirmations, HQ Mail replies) queues in `email_outbox` and leaves through Fishtape's own SendGrid or Resend account. Company email and texts (sequences, invoices) leave through each company's own SendGrid, Resend or Twilio key from the `outbox` collection. Inbound mail arrives through a signed SendGrid Inbound Parse webhook: mail to a company's `bills-<token>@` address becomes a supplier invoice for that company only, and everything else is filed into HQ Mail. HQ staff read and answer mail in the HQ console.

## Screens
- HQ `#/mail` : Outlook-style inbox for HQ staff (`hq/js/pages/mail.js`, `hq/js/mail/compose.js`, `reader.js`); see [hq](hq.md)
- PWA `#/purchasing` : "From email" list of supplier invoices waiting to be filed (`electrical-app/js/modules/purchasing.js`, `electrical-app/js/lib/supplier-mail-ui.js`)
- PWA Settings shows the company's supplier-invoice address (`electrical-app/js/modules/settings.js`)
- In-app support form posts to `/api/v1/support/requests`

## Server routes/API
- `POST /api/v1/webhooks/sendgrid/events` : SendGrid Signed Event Webhook, delivery state into `email_outbox` (mail-webhooks.js:60)
- `POST /api/v1/webhooks/sendgrid/inbound/:token` : Inbound Parse, raw MIME, into `mail_inbound` or `supplier_emails` (mail-webhooks.js:74)
- `POST /api/v1/support/requests` : signed-in support request, 10 per minute route limit plus a per-user hourly and daily limit (mail-webhooks.js:166)
- `/api/hq/mail/*` : HQ Mail overview, list, messages, images, raw, attachments, drafts, send, uploads, forward, mailboxes, settings (hq-mail.js:90-590)
- `/api/v1/supplier-mail*` : address, new address, list, one email, files, file as bill, dismiss (`server/src/routes/v1/supplier-mail.js:55-121`)
- `GET /api/hq/settings/email` : system email set-up and outbox check (`server/src/routes/hq-settings.js:91`)

### How the inbound webhooks verify signatures
Read from `server/src/routes/mail-webhooks.js` and `server/src/email/events.js`:
- Both webhook routes take the raw body as a Buffer, because the signature covers the exact bytes (mail-webhooks.js:52-58).
- `verifySignedRequest()` (events.js:27-41) checks SendGrid's ECDSA P-256 signature in `X-Twilio-Email-Event-Webhook-Signature` over SHA-256 of the `X-Twilio-Email-Event-Webhook-Timestamp` value plus the raw body. It refuses a timestamp more than `SENDGRID_EVENT_MAX_AGE_S` (default 300 s) old or ahead (events.js:30-31). If no public key is configured it returns `not_configured` (events.js:28).
- Events webhook: any failed check is a 403 `invalid_signature` before the body is parsed (mail-webhooks.js:62-66). With no `SENDGRID_EVENT_PUBLIC_KEY` every request is refused, so it fails closed. Each event applies once (`sg_event_id` unique, events.js:11).
- Inbound webhook: first the URL token is compared in constant time with `SENDGRID_INBOUND_TOKEN` in an `onRequest` hook, before the body is read; a wrong or unset token gives 404 (`tokenMatches()` mail-webhooks.js:28-31, hook at :79-81). Then, with no `SENDGRID_INBOUND_PUBLIC_KEY`, every post gets 503 `inbound_signing_not_configured` so SendGrid retries instead of dropping mail (mail-webhooks.js:83-89). A bad or missing signature gives 403 (mail-webhooks.js:92-93). So it fails closed on both the token and the key.
- Webhook routes log at warn level only, and bodies, addresses and the token are not logged (mail-webhooks.js:7-8).

## Code
- `server/src/email/config.js` : `mailSettings()` reads env (keys, token, `MAIL_DIR`, `SUPPLIER_MAIL_DOMAIN`); `readPublicKey()` at config.js:30 accepts base64 SPKI or PEM
- `server/src/email/events.js`, `multipart.js`, `mime.js` (postal-mime pinned), `storage.js` (files in `MAIL_DIR`, outside the web root, mode 600), `inbox.js` (`syncMail()` at inbox.js:150 files the drop box into mailboxes and applies retention), `compose.js` (`saveMessage()` at compose.js:49), `sanitize.js` (allow-list HTML), `image-proxy.js` (SSRF-guarded image fetch), `pdf-text.js`, `support.js`
- `server/src/services/platform-email.js` : `drainPlatformEmail()` at :74 claims, sends and records each row once; re-reads platform keys per batch at :126
- `server/src/integrations/sendgrid.js` (`sendMail()` at :127, `sendEmail()` at :144), `resend.js`, `outbox.js` (`dispatchTenant()` at :80 sends a company's queued email and texts with its own keys)
- `server/src/services/supplier-mail.js` : `ingestSupplierMail()` at :123, `importSupplierEmail()` at :340, `fileSupplierEmail()` at :388; parsing in `electrical-app/js/lib/supplier-mail.js`

## Data
- `0001_platform.sql`: `email_outbox` (platform queue). `0070_mail.sql`: `mail_inbound` drop box, HQ mailboxes, threads, messages, attachments, delivery events. `0186_supplier_mail.sql`: `supplier_emails` and per-company tokens.
- Company messages are records in the `outbox` collection (see [sync](sync.md)). `body` is the plain text; `view` (optional) is the same message laid out.

## How a customer email looks
- `server/src/email/customer-email.js` : `customerEmailHtml()` sets a message in the company's page: logo, what it is, the number that matters, details in tables, contact details. Tables and inline styles, because Outlook has no flex or grid. Without a `view` the text goes in the same page.
- `server/src/email/customer-views.js` : what each one says: ticket copy, written notice, statement (the latest 120 lines, older ones as one balance; Gmail cuts a message off at about 100 KB), invoice, estimate.
- The logo from Settings travels inside the message (`cid:company-logo`, SendGrid and Resend both), never from a web address. PNG, JPEG or GIF only.
- An office sign-in can write outbox records, so `view` is never trusted: every value is escaped and cut to length, and only https links become links.
- Sales follow-ups (sequences) stay plain on purpose: they read as a note from a person.
- The app role can only INSERT into the drop boxes; `hq-api` files the mail (mail-webhooks.js:6).

## Permissions
- Webhooks: `auth: 'public', csrf: false`, protected by token and signature as above.
- HQ Mail: `auth: 'hq'`; mailbox and settings changes need `hq_admin` (hq-mail.js:80, 556, 568).
- Supplier mail: a signed-in session with the `invoices` perm; API keys refused (`routes/v1/supplier-mail.js:28`); a new address needs owner or admin (:63).
- Support requests: `auth: 'tenant'`, no API keys.

## Tests
- Unit: `electrical-app/tests/supplier-mail.test.mjs`.
- E2E: None found.
- Server: `customer-emails.test.js` (the layout, and the emails the office sends), `mail.test.js`, `mail-unit.test.js`, `mail-company.test.js`, `platform-email.test.js`, `supplier-mail.test.js`.

## Related docs
- [Email README](../email/README.md), [SendGrid setup](../email/sendgrid-setup.md), [supplier invoices by email](../office/supplier-email.md), [rotate secrets](../runbooks/rotate-secrets.md)
- Sibling areas: [hq](hq.md), [auth](auth.md), [deploy](deploy.md), [purchasing](purchasing.md), [sequences](sequences.md), [integrations](integrations.md)

## Known gaps / next upgrades
- Webhook keys set in HQ Platform keys need an API restart: `mailSettings()` is read once when the routes register (mail-webhooks.js:50), and the overlay runs once at boot (`server/src/index.js:29`). Only the outbound worker re-reads per batch.
- Emailed invoices carry a summary and pay link but no PDF attachment (docs/BACKLOG.md:123).
- The material list goes through the platform outbox, not the company's own email integration (docs/BACKLOG.md:150).
- Daily email lacks server-side notifications for assigned jobs and approvals (docs/BACKLOG.md:136).
- CASL: whether "reply unsubscribe" is enough (docs/BACKLOG.md:110).
- No TODO/FIXME/VERIFY comments found in the email code.
