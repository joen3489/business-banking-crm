-- Annual relationship review and dashboards.
--
-- A company's next relationship review: one date for the whole relationship, beside the per-loan
-- annual review dates the loan system drives. It joins Key dates as its own kind. Existing
-- companies start on the earliest annual review of their open loans held outside a walled team,
-- so the list is filled from the first day; a walled loan's date never moves to the shared record.
ALTER TABLE companies ADD COLUMN next_review_on TEXT
  CHECK (next_review_on IS NULL OR next_review_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
CREATE INDEX companies_next_review ON companies (next_review_on) WHERE next_review_on IS NOT NULL;

WITH RECURSIVE walled(id) AS (
  SELECT id FROM units WHERE segregated = 1
  UNION SELECT u.id FROM units u JOIN walled w ON u.parent_id = w.id
)
UPDATE companies SET next_review_on = (
  SELECT MIN(l.next_review_on) FROM loans l
  WHERE l.borrower_company_id = companies.id AND l.closed_on IS NULL
    AND l.archived_at IS NULL AND l.next_review_on IS NOT NULL
    AND l.unit_id NOT IN (SELECT id FROM walled)
)
WHERE next_review_on IS NULL AND archived_at IS NULL;

-- One row per saved relationship review: the ids and versions of what it created or changed, so
-- Undo can put each back. Like after_meeting_saves, it holds no notes beyond the prior date.
CREATE TABLE relationship_review_saves (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT
);

CREATE INDEX relationship_review_saves_actor ON relationship_review_saves (actor_id, created_at);

-- Dashboards: a page of up to 12 saved reports, each drawn as a number, bars or a short table.
-- A dashboard belongs to its owner; `shared_unit_id` shows it to that team and every team below it.
-- A tile names a saved report and is run with each viewer's own sight; a report the viewer may not
-- open shows as a gap, never as figures.
CREATE TABLE dashboards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  owner_id TEXT NOT NULL REFERENCES users (id),
  shared_unit_id TEXT REFERENCES units (id),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX dashboards_owner ON dashboards (owner_id) WHERE archived_at IS NULL;
CREATE INDEX dashboards_shared ON dashboards (shared_unit_id) WHERE archived_at IS NULL;

CREATE TABLE dashboard_tiles (
  id TEXT PRIMARY KEY,
  dashboard_id TEXT NOT NULL REFERENCES dashboards (id),
  saved_report_id TEXT NOT NULL REFERENCES saved_reports (id),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 11),
  display TEXT NOT NULL CHECK (display IN ('number', 'bars', 'table')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (dashboard_id, saved_report_id, display)
);

CREATE INDEX dashboard_tiles_dashboard ON dashboard_tiles (dashboard_id, position);

-- A dashboard can be starred like a record. SQLite cannot widen a CHECK in place, so the
-- favorites table from 0070 is rebuilt with the extra record type; its rows are kept as they are.
CREATE TABLE favorites_next (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  record_type TEXT NOT NULL CHECK (
    record_type IN ('company', 'contact', 'deal', 'loan', 'dashboard')
  ),
  record_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, record_type, record_id)
);
INSERT INTO favorites_next (id, user_id, record_type, record_id, created_at)
SELECT id, user_id, record_type, record_id, created_at FROM favorites;
DROP TABLE favorites;
ALTER TABLE favorites_next RENAME TO favorites;
CREATE INDEX favorites_record ON favorites (record_type, record_id);
