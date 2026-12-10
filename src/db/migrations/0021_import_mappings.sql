-- Admin-kept translations for imports: a source value (a HubSpot lost reason or product, or an
-- owner id, name or email) and what it becomes in the CRM. The target is a lost reason or product
-- key, or a user id. Source values are stored trimmed and lower-case.
CREATE TABLE import_mappings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('lost_reason', 'product', 'owner')),
  source_value TEXT NOT NULL CHECK (length(source_value) > 0),
  target TEXT NOT NULL CHECK (length(target) > 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, source_value)
);
