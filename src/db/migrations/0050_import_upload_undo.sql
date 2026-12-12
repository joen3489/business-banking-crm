-- Imports from the Settings pages: the file an admin uploaded for a dry run (kept until it is
-- committed or 7 days old), and the undo of a committed batch.
CREATE TABLE import_uploads (
  batch_id TEXT PRIMARY KEY REFERENCES import_batches (id),
  kind TEXT NOT NULL,
  file_name TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  -- What the dry run read. A commit refuses when either has changed since.
  file_sha256 TEXT NOT NULL,
  mappings_sha256 TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  committed_batch_id TEXT REFERENCES import_batches (id),
  deleted_at TEXT
);

CREATE TABLE import_undos (
  batch_id TEXT PRIMARY KEY REFERENCES import_batches (id),
  undone_by TEXT NOT NULL,
  undone_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  archived_count INTEGER NOT NULL
);

-- Deals, loans and memberships can be archived by an undo; companies and contacts already can.
-- Every read of a deal or loan goes through `visibleSql`, which hides archived rows.
ALTER TABLE deals ADD COLUMN archived_at TEXT;
ALTER TABLE loans ADD COLUMN archived_at TEXT;
ALTER TABLE memberships ADD COLUMN archived_at TEXT;
-- An archived membership no longer holds the one open membership a company or person may have.
DROP INDEX memberships_open_company;
DROP INDEX memberships_open_contact;
CREATE UNIQUE INDEX memberships_open_company ON memberships (company_id)
  WHERE closed_on IS NULL AND company_id IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX memberships_open_contact ON memberships (contact_id)
  WHERE closed_on IS NULL AND contact_id IS NOT NULL AND archived_at IS NULL;

-- source_records stays append-only (see 0038: claiming a row, and a redaction of its payload). An
-- undo may also rename the key of the rows it archived, so the same file can be imported again.
DROP TRIGGER source_records_no_update;
CREATE TRIGGER source_records_no_update BEFORE UPDATE ON source_records
WHEN NOT (
  NEW.id = OLD.id AND NEW.batch_id = OLD.batch_id
  AND NEW.source_system = OLD.source_system AND NEW.source_file = OLD.source_file
  AND NEW.source_locator = OLD.source_locator AND NEW.raw_sha256 = OLD.raw_sha256
  AND NEW.record_type = OLD.record_type AND NEW.created_at = OLD.created_at
  AND (
    (OLD.record_id = '' AND NEW.record_id <> '' AND NEW.payload = OLD.payload
      AND NEW.source_key = OLD.source_key)
    OR (
      OLD.record_id <> '' AND NEW.record_id = OLD.record_id AND NEW.source_key = OLD.source_key
      AND EXISTS (
        SELECT 1 FROM audit_redactions r
        WHERE r.applied = 0 AND r.record_type = OLD.record_type AND r.record_id = OLD.record_id
      )
    )
    OR (
      NEW.record_id = OLD.record_id AND NEW.payload = OLD.payload
      AND NEW.source_key = 'undone:' || OLD.batch_id || ':' || OLD.source_key
    )
    OR (
      -- Kept from 0049: a merge may point a source record at the survivor (and undo, back at the loser).
      OLD.record_id <> '' AND NEW.record_id <> OLD.record_id AND NEW.payload = OLD.payload
      AND NEW.source_key = OLD.source_key
      AND EXISTS (
        SELECT 1 FROM merges m
        WHERE m.record_type = OLD.record_type
          AND ((m.loser_id = OLD.record_id AND m.survivor_id = NEW.record_id)
            OR (m.survivor_id = OLD.record_id AND m.loser_id = NEW.record_id))
      )
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'source_records is append-only');
END;
