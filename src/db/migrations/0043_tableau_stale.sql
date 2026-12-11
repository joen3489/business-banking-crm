-- A report row that a successful run did not see is marked stale: it stops showing on the company
-- and contact pages and in reports, and housekeeping deletes it (and its facts) after
-- CRM_TABLEAU_STALE_DAYS. A row that comes back is live again.
ALTER TABLE tableau_rows ADD COLUMN stale_at TEXT;

CREATE INDEX tableau_rows_stale ON tableau_rows (feed_id, stale_at);
