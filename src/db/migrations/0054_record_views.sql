-- Who opened which company, contact, deal or loan page, and when. Nothing about the page's
-- content is kept. A repeat by the same person on the same record within 10 minutes is one row.
-- Append-only, so it has no version; the daily housekeeping deletes rows past the retention
-- in access_settings.record_view_keep_days (default 2 years).
CREATE TABLE record_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  record_type TEXT NOT NULL CHECK (record_type IN ('company', 'contact', 'deal', 'loan')),
  record_id TEXT NOT NULL,
  viewed_at TEXT NOT NULL
);

CREATE INDEX record_views_record ON record_views (record_type, record_id, viewed_at);
CREATE INDEX record_views_person ON record_views (user_id, record_type, record_id, viewed_at);
CREATE INDEX record_views_at ON record_views (viewed_at);

ALTER TABLE access_settings
  ADD COLUMN record_view_keep_days INTEGER NOT NULL DEFAULT 730
  CHECK (record_view_keep_days BETWEEN 30 AND 3650);
