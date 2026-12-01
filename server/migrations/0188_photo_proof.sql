-- 0188 Photo proof (docs/field/photo-proof.md): a job photo can count toward a photo requirement
-- (photo_requirements, migration 0187), e.g. "at least 10 of the 40 boxes before cover-up".
--
-- The photo itself stays an ordinary file in the job's Photos folder (0185). These columns say which
-- requirement it proves, what it shows, when and where it was taken and by whom, and where its review
-- stands. A foreman or the office reviews each photo: ok, or flagged with a note (the person who took
-- it is told). Flagged photos don't count toward the requirement.

ALTER TABLE files
  ADD COLUMN req_id      text CHECK (req_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  ADD COLUMN caption     text CHECK (length(caption) <= 200),
  ADD COLUMN taken_at    timestamptz,
  -- { lat, lng, acc } from the phone when the photo was taken (metres of accuracy); null when refused.
  ADD COLUMN geo         jsonb CHECK (geo IS NULL OR (jsonb_typeof(geo) = 'object'
                                       AND (geo->>'lat')::numeric BETWEEN -90 AND 90
                                       AND (geo->>'lng')::numeric BETWEEN -180 AND 180)),
  ADD COLUMN taken_by    text CHECK (taken_by ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  ADD COLUMN review      text CHECK (review IN ('pending', 'ok', 'flagged')),
  ADD COLUMN review_note text CHECK (length(review_note) <= 500),
  ADD COLUMN reviewed_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at timestamptz,
  ADD CONSTRAINT files_proof_needs_job CHECK (req_id IS NULL OR job_id IS NOT NULL),
  ADD CONSTRAINT files_review_needs_req CHECK (review IS NULL OR req_id IS NOT NULL);

-- Counting a requirement's photos (the inspection gate in services/write-guards.js, the job screen).
CREATE INDEX files_req_idx ON files (tenant_id, req_id) WHERE req_id IS NOT NULL AND deleted_at IS NULL;
