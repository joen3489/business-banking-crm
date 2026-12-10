-- A OneDrive folder linked to a deal, company or contact. The CRM keeps the reference and the
-- folder's name and address only: never file contents and never a file listing. `owner_user_id` is
-- the banker whose OneDrive holds the folder; everyone lists it with their own Microsoft token.
CREATE TABLE record_folders (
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
  UNIQUE (object, record_id)
);

-- The subfolders "Create deal folder" makes, and the checklist on a deal's Files panel.
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5d0c8f4e-3b1a-4c6e-9a52-7e1f0b2d4a01', 'deal_folder_subfolders', 'financials', 'Financials', 0, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5d0c8f4e-3b1a-4c6e-9a52-7e1f0b2d4a02', 'deal_folder_subfolders', 'tax_returns', 'Tax returns', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5d0c8f4e-3b1a-4c6e-9a52-7e1f0b2d4a03', 'deal_folder_subfolders', 'legal', 'Legal', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5d0c8f4e-3b1a-4c6e-9a52-7e1f0b2d4a04', 'deal_folder_subfolders', 'collateral', 'Collateral', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5d0c8f4e-3b1a-4c6e-9a52-7e1f0b2d4a05', 'deal_folder_subfolders', 'correspondence', 'Correspondence', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
