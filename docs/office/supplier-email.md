# Supplier invoices by email

When an electrician buys at the EECOL counter (or Nedco, Guillevin...) they give a PO: the job
number, the customer's name or the site address. The wholesaler then emails an invoice or order
confirmation. With this feature that email goes straight into Fishtape, is read, and is filed as a
bill on the job the PO names: the material is billable on that job's T&M invoice (at cost plus
markup) and counts in its job costing, and the Automatic day stop at the supplier is billed to that
job instead of the next job driven to. QuickBooks is optional; with it connected the bill syncs like
any other.

Invoices can also be dropped in as files, scanned, or picked up from a folder, and every part's price is
kept: [Supplier invoices, parts and prices](supplier-invoices.md).

## For the company

- **Purchasing** shows a row **Supplier invoices by email**; **Settings → Connections** has the same.
  It opens the company's own address, `bills-<12 letters>@inbox.fishtapehq.com`, with **Copy**.
- Give that address to EECOL as the email for invoices and order confirmations, or have the office
  mailbox auto-forward supplier emails to it.
- At the counter, give the job number, the customer's name or the site address as the PO.
- An email Fishtape is sure about files itself. Anything else waits under **From email** on
  Purchasing: tap it, tap the suggested job (or pick another), done. **Not a supplier invoice**
  takes it off the list.
- Owners and admins can make a new address (the old one stops working at once).

## What "sure" means

A bill is filed with no one touching it only when all of these hold:

1. The sender is the wholesaler: its domain is a known wholesaler's (eecol.com, nedco.ca...), the
   supplier record's, or the company's own (a forward from the office), **and** SendGrid saw DKIM
   pass for that domain or SPF pass. Free mail domains never count.
2. The amounts add up: the lines make the subtotal (when printed) and subtotal plus taxes make the
   total, within 2 cents. It is not a credit memo.
3. The PO matches one job clearly (score at least 0.85 and nothing else within 0.15): job number
   (`J-1042`, `j1042`, `#1042`), site address (`42 maple cres` = `42 Maple Crescent`), job name, or a
   customer's name when they have one open job. Case, punctuation and a small typo don't matter.
4. It is not already filed: same Message-ID, or same wholesaler and invoice/order number (either in
   another email or on a bill already entered).

Otherwise it waits under From email with the reason and the suggested jobs.

## Reading the email

`electrical-app/js/lib/supplier-mail.js` (pure, shared with the tests) reads every text of the email:
the PDF attachments (text from the vendored pdf.js in the worker, `server/src/email/pdf-text.js`,
rebuilt row by row with cells apart), HTML (table cells kept apart) and the plain body. It finds
labelled fields (`Invoice No`, `Order #`, `Customer PO`, `Branch`, dates and times, including a label
on one line and the value on the next), item lines (line no, ordered, shipped, unit, part number,
description, unit price with `/EA`, `/C` per 100 or `/M` per 1000, extended amount), subtotal, GST,
HST, PST, QST and the total, and whether it was paid at the counter. The best reading wins and the
others fill its gaps (a PO often only in the body or subject). The header of a forwarded message
is skipped. No AI model is called, unless the company connected its own AI account and turned on
**Read scans by itself** ([Supplier invoices](supplier-invoices.md)): then a picture with no text is read on that account.

## The supplier stop (Automatic day)

The purchase time on the invoice (in the company's province time zone) is matched to a closed
Automatic day stop at any of that wholesaler's supplier records, within 2 hours of the visit. With
only a date, the one stop at that wholesaler that day. The stop and the drives straight into and out
of it get the PO's job and `poBillId` (the bill). Approved entries, entries edited by hand and the
open entry are never changed. Because the phone may still be on the way, or offline, the server
checks again 20 minutes, 2 hours, 6 hours and 24 hours later (job `supplier_mail_stops`) and puts
the job back if the phone resolved the stop to the next job meanwhile. The phone itself skips
entries with `poBillId` when it resolves waiting parts.

## Server

| Piece | Where |
| --- | --- |
| Webhook | `POST /api/v1/webhooks/sendgrid/inbound/<token>` (routes/mail-webhooks.js), the existing Inbound Parse endpoint. Mail whose envelope recipient is a `bills-…@SUPPLIER_MAIL_DOMAIN` address goes to supplier mail, never to HQ Mail. |
| Tables | `supplier_mail_addresses` (one per company), `supplier_emails` (what came in, what was read, where it went); migration 0186 |
| Service | `server/src/services/supplier-mail.js`: ingest, import (worker job `supplier_mail_import`), file by hand, stop checks |
| Routes | `server/src/routes/v1/supplier-mail.js` (below) |
| Files | the original `.eml` and kept attachments in `MAIL_DIR` |

`GET /api/v1/supplier-mail/address`, `POST /api/v1/supplier-mail/address/new` (owner, admin),
`GET /api/v1/supplier-mail?view=inbox|filed|all`, `GET /api/v1/supplier-mail/:id`,
`GET /api/v1/supplier-mail/:id/files/:n|original`, `POST /api/v1/supplier-mail/:id/file { jobId, vendorId? }`,
`POST /api/v1/supplier-mail/:id/dismiss`. Office only (the invoices permission), signed-in sessions,
no API keys.

The bill: `kind` bill (or a paid receipt when the counter took payment), status open, the supplier's
invoice number and date, due date from the supplier's terms, lines with `billable: true`,
`partNo` and `uom`, the taxes and total as printed, `source: { kind: 'email', supplierEmailId, messageId, po, branch, receivedAt }`,
and the PDF as its receipt when under 1.8 MB. A company with no supplier record for the wholesaler
gets one. `lib/tm.js` bills those lines on the job's T&M invoice (`tm.billLineIds`, so never twice);
a line that is not a whole number of cents per unit (wire at $1,189 per 1000 m) is billed as one
lot. The bill screen has a checkbox to stop billing them on.

## Security

- **Signed webhook, fail closed.** Every Inbound Parse post must carry a valid signature from the
  security policy key `SENDGRID_INBOUND_PUBLIC_KEY`, checked before the body is read. Without the
  key every post gets 503 (SendGrid retries for 3 days), with a bad or missing signature 403. The
  secret URL token is still checked first (404).
- **Tenant isolation.** The address token is the only thing that names the company. It is resolved
  through `supplier_mail_tenant(token)` (SECURITY DEFINER, returns only the id, active companies
  only); everything after runs under that company's RLS. Mail to an address no company holds is
  dropped and logged (without the address), never guessed, and never filed in HQ.
- **Untrusted content.** Plain text only: HTML is turned into text, never rendered; the email text
  is shown in a `<pre>`. Files are downloads only (`attachment`, nosniff, `default-src 'none'; sandbox`,
  inert types only). Kept attachments: PDF, HTML, text, CSV, JPEG, PNG, at most 10, each up to
  10 MB; PDFs over 8 MB are not read; pdf.js runs with `isEvalSupported` off, no fonts fetched, 8
  pages and 20 s at most, in the worker.
- **Caps.** 200 supplier emails per company per day (`SUPPLIER_MAIL_PER_DAY`); SendGrid spam score
  5 or more is kept as junk and not read.
- **Nothing is sent, and nothing of Fishtape's is spent.** An inbound email never sends email or SMS and
  never moves money. It calls an AI model only on the company's own key, only when an owner turned that
  on, and under the company's monthly cap. It only creates records in its own company.

## Setting it up (once, for the platform)

1. `SENDGRID_INBOUND_PUBLIC_KEY` on the server: create the Inbound Parse security policy and attach
   it to `inbox.fishtapehq.com` (docs/email/sendgrid-setup.md step 7.4). **Required now**: without it
   Inbound Parse posts are refused (HQ Mail too).
2. Nothing new in DNS: the supplier addresses use the existing `inbox.fishtapehq.com` MX and Inbound
   Parse host. (`SUPPLIER_MAIL_DOMAIN` can point elsewhere if that host gets its own Inbound Parse.)
3. Run migration 0186, restart the API and the worker.
4. Send a test from another mailbox to a company's address with an invoice PDF, and check it under
   Purchasing → From email.
