-- 0192 Supplier invoices from a file, a scan or a watched folder (docs/office/supplier-invoices.md).
-- They land in the same inbox as emailed ones (supplier_emails, 0186), are read by the same worker job
-- and filed the same way; `source` says how each one came in.
--
--   file_sha256   the same file dropped twice is one row
--   tables        the document's rows with their positions (lib/invoice-table.js packRows), so a person can
--                 name the columns once and the reading runs again without opening the file
--   draft         the reading to file instead of the automatic one: corrected by a person or read by the
--                 company's own AI account. read_by says which.
--
-- supplier_layouts: which column is which, remembered per table heading ("signature") and company, for
--   suppliers whose headings the reader does not know.
-- supplier_folder_keys: a key for the folder helper on an office computer. Only the SHA-256 of the key is
--   stored. A key can add invoices to its company's inbox and nothing else: it reads nothing back.

ALTER TABLE supplier_emails
  ADD COLUMN source         text NOT NULL DEFAULT 'email' CHECK (source IN ('email', 'upload', 'scan', 'folder')),
  ADD COLUMN uploaded_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN folder_key_id  uuid,
  ADD COLUMN file_sha256    text CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN tables         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tables) = 'array'),
  ADD COLUMN draft          jsonb CHECK (draft IS NULL OR jsonb_typeof(draft) = 'object'),
  ADD COLUMN read_by        text CHECK (read_by IN ('text', 'table', 'ai', 'person')),
  -- An AI reading in progress (so two taps don't pay twice), and why the last one failed.
  ADD COLUMN ai_started_at  timestamptz;
CREATE UNIQUE INDEX supplier_emails_file_idx ON supplier_emails (tenant_id, file_sha256) WHERE file_sha256 IS NOT NULL AND status <> 'dismissed';

CREATE TABLE supplier_layouts (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  signature   text NOT NULL CHECK (length(signature) BETWEEN 1 AND 600),
  -- { heading: role }
  columns     jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'object'),
  vendor_id   text CHECK (vendor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, signature)
);

CREATE TABLE supplier_folder_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  key_hash     text NOT NULL UNIQUE CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  hint         text NOT NULL CHECK (length(hint) <= 12),
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  files        integer NOT NULL DEFAULT 0,
  revoked_at   timestamptz
);
CREATE INDEX supplier_folder_keys_tenant_idx ON supplier_folder_keys (tenant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_layouts', 'supplier_folder_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    -- Forced for layouts. Not for the keys: the resolver below runs as the table owner and must see every
    -- row; fishtape_app is not the owner, so the policy binds it either way (as in 0186).
    IF t <> 'supplier_folder_keys' THEN EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t); END IF;
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL) WITH CHECK (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL)', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO fishtape_app', t);
    EXECUTE format('GRANT SELECT ON %I TO fishtape_hq', t);
  END LOOP;
END $$;
GRANT DELETE ON supplier_layouts TO fishtape_app;

-- The folder helper's only way from its key to a company: the key's row for a live key, or nothing.
CREATE FUNCTION supplier_folder_key(p_hash text) RETURNS TABLE (id uuid, tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT k.id, k.tenant_id FROM supplier_folder_keys k JOIN tenants t ON t.id = k.tenant_id
     WHERE p_hash ~ '^[a-f0-9]{64}$' AND k.key_hash = p_hash AND k.revoked_at IS NULL AND t.status = 'active'
  $$;
REVOKE ALL ON FUNCTION supplier_folder_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supplier_folder_key(text) TO fishtape_app;

-- Reading an invoice with the company's own AI key is metered with the assistant's usage and monthly cap.
ALTER TABLE ai_usage DROP CONSTRAINT IF EXISTS ai_usage_feature_check;
ALTER TABLE ai_usage ADD CONSTRAINT ai_usage_feature_check
  CHECK (feature IN ('assistant', 'cec', 'background', 'mcp', 'files', 'invoices'));

-- A company's own OpenAI and Gemini accounts, beside Anthropic (docs/office/supplier-invoices.md).
ALTER TABLE integration_settings DROP CONSTRAINT integration_settings_provider_check;
ALTER TABLE integration_settings ADD CONSTRAINT integration_settings_provider_check
  CHECK (provider IN ('stripe', 'resend', 'sendgrid', 'twilio', 'facebook', 'anthropic', 'openai', 'gemini'));
