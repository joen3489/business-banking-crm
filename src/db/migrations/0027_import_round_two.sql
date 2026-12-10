-- Import round two: mappings may also turn HubSpot association labels into deal contact roles.
-- SQLite cannot change a CHECK, so the table is rebuilt with the wider list.
CREATE TABLE import_mappings_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('lost_reason', 'product', 'owner', 'contact_role')),
  source_value TEXT NOT NULL CHECK (length(source_value) > 0),
  target TEXT NOT NULL CHECK (length(target) > 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, source_value)
);

INSERT INTO import_mappings_new SELECT * FROM import_mappings;
DROP TABLE import_mappings;
ALTER TABLE import_mappings_new RENAME TO import_mappings;
