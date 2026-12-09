-- The credit union business CRM starts on a new database; earlier Finest Address migrations are
-- in Git history only.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  command TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  proposal_id TEXT,
  via TEXT
);

CREATE INDEX audit_log_record ON audit_log (record_type, record_id);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TABLE receipts (
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(name) > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  -- The Entra ID object id (`oid`) once the user has signed in.
  entra_oid TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'banker', 'analyst')),
  branch_id TEXT REFERENCES branches (id),
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE import_batches (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  source_dir_name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('dry_run', 'committed', 'failed')),
  summary TEXT CHECK (summary IS NULL OR json_valid(summary)),
  actor_id TEXT NOT NULL
);

CREATE TABLE source_records (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES import_batches (id),
  source_system TEXT NOT NULL,
  source_file TEXT NOT NULL,
  source_locator TEXT NOT NULL,
  source_key TEXT NOT NULL,
  raw_sha256 TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- Not unique on the key alone: a later brief keeps several versions of a changed row.
  UNIQUE (source_system, source_key, raw_sha256)
);

CREATE INDEX source_records_key ON source_records (source_system, source_key);
CREATE INDEX source_records_batch ON source_records (batch_id);

-- Append-only, except that an importer writes the row first with record_id = '' and sets the
-- real id once the command has created the record. Nothing else may change.
CREATE TRIGGER source_records_no_update BEFORE UPDATE ON source_records
WHEN NOT (
  OLD.record_id = '' AND NEW.record_id <> ''
  AND NEW.id = OLD.id AND NEW.batch_id = OLD.batch_id
  AND NEW.source_system = OLD.source_system AND NEW.source_file = OLD.source_file
  AND NEW.source_locator = OLD.source_locator AND NEW.source_key = OLD.source_key
  AND NEW.raw_sha256 = OLD.raw_sha256 AND NEW.payload = OLD.payload
  AND NEW.record_type = OLD.record_type AND NEW.created_at = OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'source_records is append-only');
END;

CREATE TRIGGER source_records_no_delete BEFORE DELETE ON source_records
BEGIN
  SELECT RAISE(ABORT, 'source_records is append-only');
END;
