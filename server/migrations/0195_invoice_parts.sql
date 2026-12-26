-- 0195 One file, several invoices (docs/office/supplier-invoices.md): a month of invoices saved as one PDF,
-- or a workbook with a sheet for each. The row the file came in on becomes the parent (status 'split', on no
-- list) and keeps the file's hash, so the same file dropped again is still recognised. Each invoice in it is a
-- row of its own, pointing at the parent, read and filed like any other.
ALTER TABLE supplier_emails DROP CONSTRAINT IF EXISTS supplier_emails_status_check;
ALTER TABLE supplier_emails ADD CONSTRAINT supplier_emails_status_check
  CHECK (status IN ('received', 'filed', 'needs_job', 'duplicate', 'unreadable', 'junk', 'dismissed', 'split'));
ALTER TABLE supplier_emails
  ADD COLUMN part_of uuid REFERENCES supplier_emails (id) ON DELETE CASCADE,
  ADD COLUMN part_no integer CHECK (part_no > 0),
  ADD CONSTRAINT supplier_emails_part_check CHECK ((part_of IS NULL) = (part_no IS NULL));
CREATE UNIQUE INDEX supplier_emails_part_idx ON supplier_emails (tenant_id, part_of, part_no) WHERE part_of IS NOT NULL;
