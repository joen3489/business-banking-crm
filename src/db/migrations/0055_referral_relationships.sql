-- rebuilds-referenced-table
-- Referral sources become records people work: an activity, a task or a prospect list entry may
-- point at one. SQLite cannot widen a CHECK in place, so activity_links and prospect_entries are
-- rebuilt with the new column; tasks only gain a column.

-- The deal and loan triggers read activity_links, so they are dropped while it is rebuilt.
DROP TRIGGER deals_move_file;
DROP TRIGGER loans_move_file;

CREATE TABLE activity_links_new (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities (id),
  company_id TEXT REFERENCES companies (id),
  contact_id TEXT REFERENCES contacts (id),
  deal_id TEXT REFERENCES deals (id),
  loan_id TEXT REFERENCES loans (id),
  link_source TEXT NOT NULL CHECK (link_source IN ('manual', 'participant', 'concept', 'system')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  referral_source_id TEXT REFERENCES referral_sources (id),
  CHECK (
    (company_id IS NOT NULL) + (contact_id IS NOT NULL) + (deal_id IS NOT NULL)
      + (loan_id IS NOT NULL) + (referral_source_id IS NOT NULL) = 1
  )
);
INSERT INTO activity_links_new
  (id, activity_id, company_id, contact_id, deal_id, loan_id, link_source, created_by, created_at)
SELECT id, activity_id, company_id, contact_id, deal_id, loan_id, link_source, created_by, created_at
FROM activity_links ORDER BY rowid;
DROP TABLE activity_links;
ALTER TABLE activity_links_new RENAME TO activity_links;

CREATE INDEX activity_links_activity ON activity_links (activity_id);
CREATE UNIQUE INDEX activity_links_company ON activity_links (company_id, activity_id)
  WHERE company_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_contact ON activity_links (contact_id, activity_id)
  WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_deal ON activity_links (deal_id, activity_id)
  WHERE deal_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_loan ON activity_links (loan_id, activity_id)
  WHERE loan_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_referral ON activity_links (referral_source_id, activity_id)
  WHERE referral_source_id IS NOT NULL;

CREATE TRIGGER activity_links_follow_parent AFTER INSERT ON activity_links
WHEN (NEW.deal_id IS NOT NULL OR NEW.loan_id IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM activity_links other
    WHERE other.activity_id = NEW.activity_id AND other.id <> NEW.id
      AND (other.deal_id IS NOT NULL OR other.loan_id IS NOT NULL))
  AND (SELECT kind FROM activities WHERE id = NEW.activity_id) <> 'email'
BEGIN
  UPDATE activities SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM loans WHERE id = NEW.loan_id),
    unit_id)
  WHERE id = NEW.activity_id;
END;

CREATE TRIGGER deals_move_file AFTER UPDATE OF unit_id ON deals
WHEN NEW.unit_id IS NOT OLD.unit_id
BEGIN
  UPDATE tasks SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE activities SET unit_id = NEW.unit_id
  WHERE kind <> 'email' AND id IN (
    SELECT link.activity_id FROM activity_links link
    WHERE link.deal_id = NEW.id
      AND link.rowid = (
        SELECT min(first.rowid) FROM activity_links first
        WHERE first.activity_id = link.activity_id
          AND (first.deal_id IS NOT NULL OR first.loan_id IS NOT NULL)));
  UPDATE sequence_enrollments SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE record_folders SET unit_id = NEW.unit_id WHERE object = 'deal' AND record_id = NEW.id;
END;

CREATE TRIGGER loans_move_file AFTER UPDATE OF unit_id ON loans
WHEN NEW.unit_id IS NOT OLD.unit_id
BEGIN
  UPDATE tasks SET unit_id = NEW.unit_id WHERE loan_id = NEW.id;
  UPDATE activities SET unit_id = NEW.unit_id
  WHERE kind <> 'email' AND id IN (
    SELECT link.activity_id FROM activity_links link
    WHERE link.loan_id = NEW.id
      AND link.rowid = (
        SELECT min(first.rowid) FROM activity_links first
        WHERE first.activity_id = link.activity_id
          AND (first.deal_id IS NOT NULL OR first.loan_id IS NOT NULL)));
END;

-- Tasks: the referral source a task is about. The thank-you tasks already opened for a deal's
-- source are linked to it.
ALTER TABLE tasks ADD COLUMN referral_source_id TEXT REFERENCES referral_sources (id);
CREATE INDEX tasks_referral_source ON tasks (referral_source_id) WHERE referral_source_id IS NOT NULL;
UPDATE tasks
SET referral_source_id = (SELECT d.referral_source_id FROM deals d WHERE d.id = tasks.deal_id)
WHERE type = 'referral_thanks' AND deal_id IS NOT NULL;

-- Prospect list entries: a contact, a company or a referral source.
CREATE TABLE prospect_entries_new (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES prospect_lists (id),
  contact_id TEXT REFERENCES contacts (id),
  company_id TEXT REFERENCES companies (id),
  status TEXT NOT NULL DEFAULT 'new',
  next_follow_up TEXT CHECK (next_follow_up IS NULL OR next_follow_up GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  follow_up_task_id TEXT REFERENCES tasks (id),
  note TEXT,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  referral_source_id TEXT REFERENCES referral_sources (id),
  CHECK ((contact_id IS NOT NULL) + (company_id IS NOT NULL) + (referral_source_id IS NOT NULL) = 1),
  UNIQUE (list_id, contact_id),
  UNIQUE (list_id, company_id),
  UNIQUE (list_id, referral_source_id)
);
INSERT INTO prospect_entries_new
  (id, list_id, contact_id, company_id, status, next_follow_up, follow_up_task_id, note, added_by,
   created_at, updated_at, version)
SELECT id, list_id, contact_id, company_id, status, next_follow_up, follow_up_task_id, note, added_by,
   created_at, updated_at, version
FROM prospect_entries ORDER BY rowid;
DROP TABLE prospect_entries;
ALTER TABLE prospect_entries_new RENAME TO prospect_entries;
CREATE INDEX prospect_entries_contact ON prospect_entries (contact_id);
CREATE INDEX prospect_entries_company ON prospect_entries (company_id);
CREATE INDEX prospect_entries_referral ON prospect_entries (referral_source_id)
  WHERE referral_source_id IS NOT NULL;
