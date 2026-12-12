-- Manual merge of two companies or two contacts. The loser is archived with `merged_into_id`; its links
-- move to the survivor, and `merges` lists exactly which rows moved so an admin can undo within 7 days.
ALTER TABLE companies ADD COLUMN merged_into_id TEXT REFERENCES companies (id);
ALTER TABLE contacts ADD COLUMN merged_into_id TEXT REFERENCES contacts (id);

CREATE INDEX companies_merged_into ON companies (merged_into_id) WHERE merged_into_id IS NOT NULL;
CREATE INDEX contacts_merged_into ON contacts (merged_into_id) WHERE merged_into_id IS NOT NULL;

CREATE TABLE merges (
  id TEXT PRIMARY KEY,
  record_type TEXT NOT NULL CHECK (record_type IN ('company', 'contact')),
  survivor_id TEXT NOT NULL,
  loser_id TEXT NOT NULL,
  merged_by TEXT NOT NULL,
  merged_at TEXT NOT NULL,
  -- Survivor field values replaced by the loser's, as they were before the merge.
  restore_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(restore_json)),
  -- Per table and column, the keys of the rows that moved from the loser to the survivor.
  moved_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(moved_json)),
  -- Rows linked to the survivor when the merge finished; undo is refused when they have changed.
  survivor_counts_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(survivor_counts_json)),
  survivor_version INTEGER NOT NULL DEFAULT 0,
  undone_at TEXT,
  undone_by TEXT,
  CHECK (survivor_id <> loser_id)
);

CREATE UNIQUE INDEX merges_open_loser ON merges (record_type, loser_id) WHERE undone_at IS NULL;
CREATE INDEX merges_survivor ON merges (record_type, survivor_id);

DROP TRIGGER source_records_no_update;

-- As before, plus: a merge may point a source record at the survivor (and undo, back at the loser).
CREATE TRIGGER source_records_no_update BEFORE UPDATE ON source_records
WHEN NOT (
  NEW.id = OLD.id AND NEW.batch_id = OLD.batch_id
  AND NEW.source_system = OLD.source_system AND NEW.source_file = OLD.source_file
  AND NEW.source_locator = OLD.source_locator AND NEW.source_key = OLD.source_key
  AND NEW.raw_sha256 = OLD.raw_sha256
  AND NEW.record_type = OLD.record_type AND NEW.created_at = OLD.created_at
  AND (
    (OLD.record_id = '' AND NEW.record_id <> '' AND NEW.payload = OLD.payload)
    OR (
      OLD.record_id <> '' AND NEW.record_id = OLD.record_id
      AND EXISTS (
        SELECT 1 FROM audit_redactions r
        WHERE r.applied = 0 AND r.record_type = OLD.record_type AND r.record_id = OLD.record_id
      )
    )
    OR (
      OLD.record_id <> '' AND NEW.record_id <> OLD.record_id AND NEW.payload = OLD.payload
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
