-- Who may read the audit report and download CSV: one row, set by an admin. Admins always may do
-- both, so only the other roles have columns. Defaults match how the app behaved before the row existed.
CREATE TABLE access_settings (
  id TEXT PRIMARY KEY CHECK (id = 'main'),
  analysts_read_audit INTEGER NOT NULL DEFAULT 0 CHECK (analysts_read_audit IN (0, 1)),
  csv_manager INTEGER NOT NULL DEFAULT 1 CHECK (csv_manager IN (0, 1)),
  csv_banker INTEGER NOT NULL DEFAULT 1 CHECK (csv_banker IN (0, 1)),
  csv_analyst INTEGER NOT NULL DEFAULT 1 CHECK (csv_analyst IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO access_settings (id, created_at, updated_at)
VALUES ('main', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE INDEX audit_log_at ON audit_log (at);
CREATE INDEX audit_log_command ON audit_log (command);
