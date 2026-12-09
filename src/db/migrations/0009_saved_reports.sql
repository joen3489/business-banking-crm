-- Reports a user saved from the builder; shared reports are visible to every staff user.
CREATE TABLE saved_reports (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  owner_id TEXT NOT NULL REFERENCES users (id),
  shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  definition TEXT NOT NULL CHECK (json_valid(definition)),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX saved_reports_owner ON saved_reports (owner_id);
