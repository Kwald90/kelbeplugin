-- 0189 Fishtape Books: the general ledger (docs/releases/accounting-gl.md).
--
-- gl_accounts   the chart of accounts. `key` ties an account to the posting rules
--               (electrical-app/js/lib/ledger.js: 'ar', 'sales.labour', 'tax.gst'...).
-- gl_entries    journal entries: business records post automatically (source 'invoice:<id>',
--               'payment:<id>', 'bill:<id>', 'billpay:<id>'), people post 'manual' and 'opening' entries.
--               A changed record posts a reversal (reverses = the entry it undoes) and a new entry.
-- gl_lines      the lines: one signed amount each (debit positive, credit negative).
-- gl_settings   whether posting is on and from which date.
-- gl_problems   records that could not post (a missing account...), shown on the Accounting screen.
--
-- Entries and lines are append-only (no UPDATE or DELETE, for anyone but the owner role); every entry
-- must balance when its transaction commits (a deferred constraint trigger). Company scoped under RLS.

CREATE TABLE gl_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  number      text CHECK (number ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  type        text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'cogs', 'expense')),
  key         text CHECK (key ~ '^[a-z][a-z0-9.]{0,39}$'),
  active      boolean NOT NULL DEFAULT true,
  description text CHECK (length(description) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_accounts_key_idx ON gl_accounts (tenant_id, key) WHERE key IS NOT NULL;
CREATE UNIQUE INDEX gl_accounts_number_idx ON gl_accounts (tenant_id, number) WHERE number IS NOT NULL;

CREATE TABLE gl_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  date        date NOT NULL,
  memo        text NOT NULL DEFAULT '' CHECK (length(memo) <= 500),
  source      text NOT NULL CHECK (source ~ '^(manual|opening|yearend|(invoice|payment|bill|billpay):[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$'),
  reverses    uuid REFERENCES gl_entries (id) ON DELETE CASCADE,
  posted_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  actor       text NOT NULL DEFAULT 'system',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gl_entries_date_idx ON gl_entries (tenant_id, date, seq);
CREATE INDEX gl_entries_source_idx ON gl_entries (tenant_id, source, seq);
-- An entry is reversed at most once.
CREATE UNIQUE INDEX gl_entries_reverses_idx ON gl_entries (reverses) WHERE reverses IS NOT NULL;

CREATE TABLE gl_lines (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  entry_id    uuid NOT NULL REFERENCES gl_entries (id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES gl_accounts (id) ON DELETE CASCADE,
  cents       bigint NOT NULL CHECK (cents <> 0),
  job_id      text CHECK (job_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  client_id   text CHECK (client_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  vendor_id   text CHECK (vendor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  memo        text CHECK (length(memo) <= 300)
);
CREATE INDEX gl_lines_entry_idx ON gl_lines (entry_id);
CREATE INDEX gl_lines_account_idx ON gl_lines (tenant_id, account_id);
CREATE INDEX gl_lines_job_idx ON gl_lines (tenant_id, job_id) WHERE job_id IS NOT NULL;

CREATE TABLE gl_settings (
  tenant_id          uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  enabled            boolean NOT NULL DEFAULT false,
  start_date         date,
  fiscal_year_start  text NOT NULL DEFAULT '01-01' CHECK (fiscal_year_start ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid REFERENCES users (id) ON DELETE SET NULL
);

CREATE TABLE gl_problems (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  source      text NOT NULL,
  message     text NOT NULL CHECK (length(message) <= 500),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, source)
);

-- Every entry balances (sum of its lines = 0) and has at least two lines, checked at commit so the
-- lines can be inserted one by one inside the transaction.
CREATE FUNCTION gl_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s bigint; n int;
BEGIN
  SELECT coalesce(sum(cents), 0), count(*) INTO s, n FROM gl_lines WHERE entry_id = NEW.entry_id;
  IF s <> 0 THEN RAISE EXCEPTION 'journal entry % does not balance (off by % cents)', NEW.entry_id, s USING ERRCODE = 'check_violation'; END IF;
  IF n < 2 THEN RAISE EXCEPTION 'journal entry % needs at least two lines', NEW.entry_id USING ERRCODE = 'check_violation'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER gl_lines_balanced AFTER INSERT ON gl_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_entry_balanced();

-- A line belongs to the same company as its entry and account.
CREATE FUNCTION gl_line_same_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM gl_entries e WHERE e.id = NEW.entry_id AND e.tenant_id = NEW.tenant_id)
     OR NOT EXISTS (SELECT 1 FROM gl_accounts a WHERE a.id = NEW.account_id AND a.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'ledger line crosses companies' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gl_lines_tenant BEFORE INSERT ON gl_lines FOR EACH ROW EXECUTE FUNCTION gl_line_same_tenant();

-- Posted is posted: no edits, no deletes (corrections are reversing entries). The one exception is a
-- cascade from deleting the company itself (the foreign keys' own triggers run first: depth > 1).
CREATE FUNCTION gl_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'the ledger is append-only: post a reversing entry instead' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER gl_entries_append_only BEFORE UPDATE OR DELETE ON gl_entries FOR EACH ROW EXECUTE FUNCTION gl_append_only();
CREATE TRIGGER gl_lines_append_only BEFORE UPDATE OR DELETE ON gl_lines FOR EACH ROW EXECUTE FUNCTION gl_append_only();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gl_accounts', 'gl_entries', 'gl_lines', 'gl_settings', 'gl_problems'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- Company staff only; the client portal never sees the books.
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL) WITH CHECK (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL)', t || '_tenant', t);
    EXECUTE format('GRANT SELECT ON %I TO fishtape_hq', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON gl_accounts TO fishtape_app;
GRANT SELECT, INSERT ON gl_entries, gl_lines TO fishtape_app;
GRANT SELECT, INSERT, UPDATE ON gl_settings TO fishtape_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON gl_problems TO fishtape_app;
