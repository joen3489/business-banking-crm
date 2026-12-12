-- Saved views: a name for the filters and sort of a list page (deals, companies, contacts, loans
-- or tasks), kept per person. `query` is the list's query string, checked against that list's
-- filter and sort whitelist when saved and again when used. An admin or manager may share a view
-- with a team: everyone whose home team is that team or sits under it sees it as a tab.
CREATE TABLE saved_views (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users (id),
  list_name TEXT NOT NULL CHECK (list_name IN ('deals', 'companies', 'contacts', 'loans', 'tasks')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  query TEXT NOT NULL DEFAULT '' CHECK (length(query) <= 1000),
  shared_unit_id TEXT REFERENCES units (id),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX saved_views_name ON saved_views (owner_id, list_name, lower(name))
  WHERE archived_at IS NULL;
CREATE INDEX saved_views_shared ON saved_views (shared_unit_id) WHERE shared_unit_id IS NOT NULL;
