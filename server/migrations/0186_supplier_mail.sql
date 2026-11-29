-- 0186 Supplier invoices by email (docs/office/supplier-email.md). Each company gets its own
-- inbound address, bills-<token>@<SUPPLIER_MAIL_DOMAIN>, that it gives to EECOL and other wholesalers
-- (or auto-forwards their invoices to). SendGrid Inbound Parse posts the mail to the signed webhook
-- (routes/mail-webhooks.js); the token in the address is the only thing that says which company the
-- mail is for, and mail to an address no company holds is dropped and logged, never guessed.
--
-- supplier_mail_addresses: one row per company, under RLS like any tenant table (a company sees and
--   changes only its own). The webhook has no company yet: it resolves a token through the
--   SECURITY DEFINER function supplier_mail_tenant(token), which returns only the tenant id and
--   nothing else, so the app role never reads other companies' rows.
-- supplier_emails: what arrived, what was read from it and where it went (the bill, the job, the
--   Automatic day stop). The original .eml and attachments are files in MAIL_DIR (outside the code
--   checkout and every web root; random names), referred to by storage key; they are served only
--   through the signed-in, company-scoped routes in routes/v1/supplier-mail.js.

CREATE TABLE supplier_mail_addresses (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE CHECK (token ~ '^[a-z2-9]{12}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE supplier_emails (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  message_id    text CHECK (length(message_id) <= 998),
  from_address  text CHECK (length(from_address) <= 320),
  from_name     text CHECK (length(from_name) <= 300),
  subject       text CHECK (length(subject) <= 1000),
  sent_at       timestamptz,
  received_at   timestamptz NOT NULL DEFAULT now(),
  -- The body as plain text (never HTML), for the detail screen and for reading it again.
  body_text     text CHECK (length(body_text) <= 200000),
  -- Text read from the HTML part and the attachments: [{ source, text }].
  texts         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(texts) = 'array'),
  raw_key       text CHECK (raw_key ~ '^[a-f0-9]{32}$'),
  -- [{ key, filename, contentType, size, sha256 }]: what was kept (PDF, HTML, text, images under the cap).
  attachments   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array'),
  -- Sender checks from SendGrid: { spf, dkim, spamScore }.
  auth          jsonb CHECK (auth IS NULL OR jsonb_typeof(auth) = 'object'),
  parsed        jsonb CHECK (parsed IS NULL OR jsonb_typeof(parsed) = 'object'),
  -- { jobId, confident, score, reason, candidates, vendorId, trusted }
  match         jsonb CHECK (match IS NULL OR jsonb_typeof(match) = 'object'),
  status        text NOT NULL DEFAULT 'received'
                CHECK (status IN ('received', 'filed', 'needs_job', 'duplicate', 'unreadable', 'junk', 'dismissed')),
  dedupe_key    text CHECK (length(dedupe_key) <= 200),
  bill_id       text CHECK (bill_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  job_id        text CHECK (job_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  -- The Automatic day stop billed to the job: { entryIds, employeeId, at, checkedAt }
  stop_link     jsonb CHECK (stop_link IS NULL OR jsonb_typeof(stop_link) = 'object'),
  note          text CHECK (length(note) <= 500),
  filed_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  filed_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- The same message delivered twice (SendGrid retries, a forward and the original) is kept once.
CREATE UNIQUE INDEX supplier_emails_message_idx ON supplier_emails (tenant_id, message_id) WHERE message_id IS NOT NULL;
-- The same supplier invoice is filed once, however many emails carry it.
CREATE UNIQUE INDEX supplier_emails_dedupe_idx ON supplier_emails (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('filed', 'needs_job');
CREATE INDEX supplier_emails_list_idx ON supplier_emails (tenant_id, status, received_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_mail_addresses', 'supplier_emails'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    -- Forced for supplier_emails. Not for the address table: the resolver below runs as the table
    -- owner and must see every row; fishtape_app is not the owner, so the policy binds it either way.
    IF t <> 'supplier_mail_addresses' THEN EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t); END IF;
    -- Company staff only: the client portal (app_portal_client_id) never reads or writes these.
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL) WITH CHECK (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL)', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO fishtape_app', t);
    EXECUTE format('GRANT SELECT ON %I TO fishtape_hq', t);
  END LOOP;
END $$;

-- The webhook's only way from an address to a company: the tenant id for a token, or NULL.
CREATE FUNCTION supplier_mail_tenant(p_token text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT a.tenant_id FROM supplier_mail_addresses a JOIN tenants t ON t.id = a.tenant_id
     WHERE p_token ~ '^[a-z2-9]{12}$' AND a.token = p_token AND t.status = 'active'
  $$;
REVOKE ALL ON FUNCTION supplier_mail_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supplier_mail_tenant(text) TO fishtape_app;
