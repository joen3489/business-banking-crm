-- Sequences that behave: a holiday calendar for business days, a bounce flag on an email address,
-- and a mark on stored mail that is an automatic reply (out of office), so it never counts as a reply.
CREATE TABLE holidays (
  id TEXT PRIMARY KEY,
  on_date TEXT NOT NULL UNIQUE CHECK (on_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  name TEXT NOT NULL CHECK (length(name) > 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE contact_methods ADD COLUMN bounced_at TEXT;

ALTER TABLE mail_messages ADD COLUMN auto_reply INTEGER NOT NULL DEFAULT 0 CHECK (auto_reply IN (0, 1));
