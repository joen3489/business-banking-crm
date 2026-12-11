-- Tableau feeds: existing reports pulled on a schedule, matched to clients on an exact key, and kept
-- as a short allow-list of columns. Tax IDs and account numbers are never stored: only a keyed hash
-- and the last four characters.
CREATE TABLE tableau_feeds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  view_id TEXT NOT NULL,
  view_name TEXT NOT NULL,
  workbook_name TEXT NOT NULL DEFAULT '',
  -- The view's address inside Tableau ("Workbook/View"), for the Open in Tableau link.
  view_path TEXT NOT NULL DEFAULT '',
  key_column TEXT NOT NULL CHECK (length(key_column) > 0),
  key_kind TEXT NOT NULL CHECK (key_kind IN ('member_number', 'loan_number', 'tax_id', 'account_number')),
  -- A non-sensitive column that also names the client (member or loan number) on a tax ID or account feed.
  link_column TEXT,
  link_kind TEXT CHECK (link_kind IS NULL OR link_kind IN ('member_number', 'loan_number')),
  rm_column TEXT,
  role TEXT NOT NULL DEFAULT 'info' CHECK (role IN ('rm_source', 'info')),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1) AND (is_primary = 0 OR role = 'rm_source')),
  filters TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(filters)),
  sync_daily INTEGER NOT NULL DEFAULT 1 CHECK (sync_daily IN (0, 1)),
  sync_time TEXT NOT NULL DEFAULT '06:15' CHECK (sync_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  skip_non_working INTEGER NOT NULL DEFAULT 0 CHECK (skip_non_working IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX tableau_feed_rm_kind ON tableau_feeds (key_kind) WHERE role = 'rm_source' AND active = 1;
CREATE UNIQUE INDEX tableau_feed_primary ON tableau_feeds (is_primary) WHERE is_primary = 1;

-- The allow-list: only these columns of a view are kept; every other column is dropped on arrival.
CREATE TABLE tableau_columns (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  source_name TEXT NOT NULL,
  column_key TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) > 0),
  kind TEXT NOT NULL CHECK (kind IN ('money', 'number', 'percent', 'text', 'date')),
  show_company INTEGER NOT NULL DEFAULT 1 CHECK (show_company IN (0, 1)),
  show_reports INTEGER NOT NULL DEFAULT 1 CHECK (show_reports IN (0, 1)),
  position INTEGER NOT NULL,
  UNIQUE (feed_id, source_name),
  UNIQUE (feed_id, column_key)
);

-- An admin-made translation from the text in a report's relationship manager column to a CRM user.
CREATE TABLE tableau_rm_map (
  id TEXT PRIMARY KEY,
  value_text TEXT NOT NULL UNIQUE CHECK (length(value_text) > 0 AND value_text = lower(trim(value_text))),
  user_id TEXT NOT NULL REFERENCES users (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tableau_runs (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  batch_id TEXT NOT NULL REFERENCES import_batches (id),
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  rows_read INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0,
  unmatched INTEGER NOT NULL DEFAULT 0,
  rm_unknown INTEGER NOT NULL DEFAULT 0,
  rm_changed INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX tableau_runs_feed ON tableau_runs (feed_id, started_at);

-- One row per report row. `key_text` is the member or loan number, or a keyed hash for a tax ID or
-- account number; `key_display` is all a page may show ("•••• 1234" for those).
CREATE TABLE tableau_rows (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  key_text TEXT NOT NULL,
  key_display TEXT NOT NULL,
  company_id TEXT REFERENCES companies (id),
  rm_value TEXT,
  rm_user_id TEXT REFERENCES users (id),
  row_sha TEXT NOT NULL,
  source_record_id TEXT NOT NULL REFERENCES source_records (id),
  last_seen_run_id TEXT NOT NULL REFERENCES tableau_runs (id),
  last_seen_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (feed_id, key_text)
);

CREATE INDEX tableau_rows_company ON tableau_rows (company_id);

-- What a person or a report taught the matcher: this key belongs to this company. For tax IDs and
-- account numbers `key_value` is the keyed hash, never the number.
CREATE TABLE tableau_key_links (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('member_number', 'loan_number', 'tax_id', 'account_number')),
  key_value TEXT NOT NULL,
  last4 TEXT NOT NULL DEFAULT '',
  company_id TEXT NOT NULL REFERENCES companies (id),
  feed_id TEXT REFERENCES tableau_feeds (id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kind, key_value)
);

CREATE INDEX tableau_key_links_company ON tableau_key_links (company_id);

-- The kept columns per client: the latest value, and the one before it with the dates seen.
CREATE TABLE client_facts (
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  company_id TEXT NOT NULL REFERENCES companies (id),
  row_key TEXT NOT NULL,
  column_key TEXT NOT NULL,
  value_text TEXT NOT NULL,
  sort_value REAL,
  as_of TEXT NOT NULL,
  previous_text TEXT,
  previous_as_of TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (feed_id, company_id, row_key, column_key)
);

CREATE INDEX client_facts_company ON client_facts (company_id);

-- Where a company's relationship manager (companies.owner_id) came from while Tableau sets it.
CREATE TABLE company_rm_source (
  company_id TEXT PRIMARY KEY REFERENCES companies (id),
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  run_id TEXT NOT NULL REFERENCES tableau_runs (id),
  previous_owner_id TEXT REFERENCES users (id),
  changed_at TEXT NOT NULL,
  managed_in_crm INTEGER NOT NULL DEFAULT 0 CHECK (managed_in_crm IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
