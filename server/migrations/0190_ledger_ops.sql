-- 0190 Fishtape Books phases 2 and 3 (docs/releases/accounting-gl.md): paying bills, the bank, sales tax
-- returns, the year-end close. Posting stays in gl_entries/gl_lines (0189); these tables hold what the
-- postings came from.
--
-- gl_payments     bill payments made in a payment run (Accounting → Pay bills): one cheque or EFT per
--                 supplier, the bills it paid, the entry it posted ('cheque:<id>'), void.
-- gl_bank_lines   bank and card statement lines imported for reconciling (CSV, OFX/QFX).
-- gl_recs         reconciliations: an account, the statement date and ending balance, open or done.
-- gl_cleared      ledger lines ticked as on a statement (a line clears once), and the statement line it
--                 matched.
-- gl_tax_returns  GST/HST, PST and QST returns filed: period, figures, the filing entry
--                 ('taxreturn:<id>') and the payment entry ('taxpay:<id>').
--
-- New entry sources: cheque, bankline (an entry recorded from a statement line), taxreturn, taxpay.

ALTER TABLE gl_entries DROP CONSTRAINT gl_entries_source_check;
ALTER TABLE gl_entries ADD CONSTRAINT gl_entries_source_check
  CHECK (source ~ '^(manual|opening|yearend|(invoice|payment|bill|billpay|cheque|bankline|taxreturn|taxpay):[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$');

CREATE TABLE gl_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  run_id        uuid NOT NULL,
  method        text NOT NULL CHECK (method IN ('cheque', 'eft')),
  number        integer CHECK (number IS NULL OR number BETWEEN 1 AND 99999999),
  date          date NOT NULL,
  account_id    uuid NOT NULL REFERENCES gl_accounts (id) ON DELETE CASCADE,
  vendor_id     text NOT NULL CHECK (vendor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  payee         text NOT NULL CHECK (length(payee) BETWEEN 1 AND 200),
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  bills         jsonb NOT NULL CHECK (jsonb_typeof(bills) = 'array'),
  memo          text CHECK (length(memo) <= 300),
  entry_id      uuid,
  status        text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  void_reason   text CHECK (length(void_reason) <= 500),
  void_entry_id uuid,
  voided_at     timestamptz,
  voided_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((method = 'cheque') = (number IS NOT NULL))
);
-- A cheque number is used once per account, voided or not.
CREATE UNIQUE INDEX gl_payments_cheque_idx ON gl_payments (tenant_id, account_id, number) WHERE number IS NOT NULL;
CREATE INDEX gl_payments_date_idx ON gl_payments (tenant_id, date DESC, created_at DESC);

CREATE TABLE gl_bank_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  account_id   uuid NOT NULL REFERENCES gl_accounts (id) ON DELETE CASCADE,
  date         date NOT NULL,
  cents        bigint NOT NULL CHECK (cents <> 0),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  ref          text CHECK (length(ref) <= 64),
  dedupe       text NOT NULL CHECK (length(dedupe) BETWEEN 1 AND 200),
  entry_id     uuid,
  ignored      boolean NOT NULL DEFAULT false,
  imported_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_bank_lines_dedupe_idx ON gl_bank_lines (tenant_id, account_id, dedupe);
CREATE INDEX gl_bank_lines_date_idx ON gl_bank_lines (tenant_id, account_id, date);

CREATE TABLE gl_recs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  account_id       uuid NOT NULL REFERENCES gl_accounts (id) ON DELETE CASCADE,
  statement_date   date NOT NULL,
  statement_cents  bigint NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  cleared_cents    bigint,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  done_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  done_at          timestamptz
);
-- One reconciliation in progress per account.
CREATE UNIQUE INDEX gl_recs_open_idx ON gl_recs (tenant_id, account_id) WHERE status = 'open';
CREATE INDEX gl_recs_account_idx ON gl_recs (tenant_id, account_id, statement_date DESC);

CREATE TABLE gl_cleared (
  line_id       bigint PRIMARY KEY REFERENCES gl_lines (id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  rec_id        uuid NOT NULL REFERENCES gl_recs (id) ON DELETE CASCADE,
  bank_line_id  uuid REFERENCES gl_bank_lines (id) ON DELETE SET NULL
);
CREATE INDEX gl_cleared_rec_idx ON gl_cleared (rec_id);
CREATE UNIQUE INDEX gl_cleared_bank_idx ON gl_cleared (bank_line_id) WHERE bank_line_id IS NOT NULL;

CREATE TABLE gl_tax_returns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('gst', 'pst', 'qst')),
  period_from     date NOT NULL,
  period_to       date NOT NULL CHECK (period_to >= period_from),
  figures         jsonb NOT NULL CHECK (jsonb_typeof(figures) = 'object'),
  net_cents       bigint NOT NULL,
  filed_on        date NOT NULL,
  reference       text CHECK (length(reference) <= 100),
  entry_id        uuid,
  paid_on         date,
  pay_account_id  uuid REFERENCES gl_accounts (id) ON DELETE SET NULL,
  pay_entry_id    uuid,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_tax_returns_period_idx ON gl_tax_returns (tenant_id, kind, period_from);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gl_payments', 'gl_bank_lines', 'gl_recs', 'gl_cleared', 'gl_tax_returns'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL) WITH CHECK (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL)', t || '_tenant', t);
    EXECUTE format('GRANT SELECT ON %I TO fishtape_hq', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO fishtape_app', t);
  END LOOP;
END $$;
