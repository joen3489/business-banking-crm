-- The client address that started each sign-in in flight, so one client's open logins can be
-- bounded without touching anyone else's.
ALTER TABLE oidc_logins ADD COLUMN client_key TEXT NOT NULL DEFAULT '';
CREATE INDEX oidc_logins_client ON oidc_logins (client_key, created_at);

-- Record views also cover member pages (`membership`) and stored mail messages (`activity`); a
-- company's meeting prep sheet is logged as a view of the company.
CREATE TABLE record_views_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  record_type TEXT NOT NULL
    CHECK (record_type IN ('company', 'contact', 'deal', 'loan', 'membership', 'activity')),
  record_id TEXT NOT NULL,
  viewed_at TEXT NOT NULL
);
INSERT INTO record_views_next (id, user_id, record_type, record_id, viewed_at)
  SELECT id, user_id, record_type, record_id, viewed_at FROM record_views;
DROP TABLE record_views;
ALTER TABLE record_views_next RENAME TO record_views;
CREATE INDEX record_views_record ON record_views (record_type, record_id, viewed_at);
CREATE INDEX record_views_person ON record_views (user_id, record_type, record_id, viewed_at);
CREATE INDEX record_views_at ON record_views (viewed_at);
