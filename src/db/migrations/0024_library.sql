-- The team's shared SharePoint library: one row, set by an admin. The CRM keeps the reference
-- (site, drive, root folder, name, address) and never a listing or file contents.
CREATE TABLE library_settings (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL DEFAULT '',
  drive_id TEXT NOT NULL CHECK (length(drive_id) > 0),
  item_id TEXT NOT NULL CHECK (length(item_id) > 0),
  name TEXT NOT NULL CHECK (length(name) > 0),
  web_url TEXT NOT NULL CHECK (web_url LIKE 'https://%'),
  configured_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

-- A folder copy the new owner of a deal asked Microsoft for. The monitor address is polled when
-- the deal page loads; when the copy is done the deal's folder link moves and this row goes.
CREATE TABLE folder_copies (
  id TEXT PRIMARY KEY,
  record_folder_id TEXT NOT NULL UNIQUE REFERENCES record_folders (id),
  monitor_url TEXT NOT NULL CHECK (monitor_url LIKE 'https://%'),
  requested_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
