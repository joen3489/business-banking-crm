-- rebuilds-referenced-table
-- One folder per record and team: record_folders is unique on (object, record_id, unit_id), so
-- each walled team can link its own folder to a shared company or contact. A deal keeps a single
-- folder because the deal has a single unit. SQLite's table rebuild: create the new table, copy
-- rows, drop the old one, rename, recreate the index and triggers (they die with the old table).
-- Foreign keys are off around this file.
-- The deal trigger that moves a deal's folder names this table, so it is dropped and recreated.
DROP TRIGGER deals_move_file;

CREATE TABLE record_folders_new (
  id TEXT PRIMARY KEY,
  object TEXT NOT NULL CHECK (object IN ('deal', 'company', 'contact')),
  record_id TEXT NOT NULL,
  drive_id TEXT NOT NULL CHECK (length(drive_id) > 0),
  item_id TEXT NOT NULL CHECK (length(item_id) > 0),
  name TEXT NOT NULL CHECK (length(name) > 0),
  web_url TEXT NOT NULL CHECK (web_url LIKE 'https://%'),
  owner_user_id TEXT NOT NULL REFERENCES users (id),
  linked_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  unit_id TEXT REFERENCES units (id),
  UNIQUE (object, record_id, unit_id)
);

INSERT INTO record_folders_new (
  id, object, record_id, drive_id, item_id, name, web_url, owner_user_id, linked_by,
  created_at, updated_at, version, unit_id)
SELECT
  id, object, record_id, drive_id, item_id, name, web_url, owner_user_id, linked_by,
  created_at, updated_at, version, unit_id
FROM record_folders;
DROP TABLE record_folders;
ALTER TABLE record_folders_new RENAME TO record_folders;

CREATE INDEX record_folders_unit ON record_folders (unit_id);

CREATE TRIGGER record_folders_stamp_unit AFTER INSERT ON record_folders WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE record_folders SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.record_id AND NEW.object = 'deal'),
    (SELECT unit_id FROM users WHERE id = NEW.linked_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER record_folders_keep_unit BEFORE UPDATE OF unit_id ON record_folders WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

CREATE TRIGGER deals_move_file AFTER UPDATE OF unit_id ON deals
WHEN NEW.unit_id IS NOT OLD.unit_id
BEGIN
  UPDATE tasks SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE activities SET unit_id = NEW.unit_id
  WHERE id IN (SELECT activity_id FROM activity_links WHERE deal_id = NEW.id);
  UPDATE sequence_enrollments SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE record_folders SET unit_id = NEW.unit_id WHERE object = 'deal' AND record_id = NEW.id;
END;
