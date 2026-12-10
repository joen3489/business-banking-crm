-- A deal's OneDrive folder shared with the deal's new owner at reassignment. The CRM keeps who it
-- was shared with and by whom, never the permission itself; OneDrive holds that.
CREATE TABLE folder_shares (
  id TEXT PRIMARY KEY,
  record_folder_id TEXT NOT NULL REFERENCES record_folders (id) ON DELETE CASCADE,
  shared_with_user_id TEXT NOT NULL REFERENCES users (id),
  shared_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (record_folder_id, shared_with_user_id)
);
