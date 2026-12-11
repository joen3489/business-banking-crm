-- rebuilds-referenced-table
-- A Tableau run that stopped after some of its rows were committed is `partial`, with the counts
-- of what was applied. SQLite cannot change a CHECK in place: create the new table, copy rows,
-- drop the old one, rename, recreate the index. tableau_rows and company_rm_source point at runs;
-- foreign keys are off around this file and checked before it commits.
CREATE TABLE tableau_runs_new (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  batch_id TEXT NOT NULL REFERENCES import_batches (id),
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed')),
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

INSERT INTO tableau_runs_new
SELECT id, feed_id, batch_id, trigger, status, started_at, finished_at, rows_read, matched, changed,
  unchanged, unmatched, rm_unknown, rm_changed, errors, message, version
FROM tableau_runs;

DROP TABLE tableau_runs;
ALTER TABLE tableau_runs_new RENAME TO tableau_runs;

CREATE INDEX tableau_runs_feed ON tableau_runs (feed_id, started_at);
