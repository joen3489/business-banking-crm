-- rebuilds-referenced-table
-- Stage task templates. A stage can list tasks that open on a deal when it enters the stage:
-- a title, a task type, a due date counted in business days (weekends and the holiday calendar
-- skipped), and who gets it (`deal_owner`, or one user's id). `products` limits a template to some
-- products (product keys, comma separated, as `stage_requirements.products`; null means every
-- deal). Each opened task carries `system_key = 'stage:<deal id>:<template id>'`, so a template
-- opens once per deal however often the deal moves back and forward.
CREATE TABLE stage_task_templates (
  id TEXT PRIMARY KEY,
  stage_id TEXT NOT NULL REFERENCES pipeline_stages (id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  task_type TEXT NOT NULL CHECK (length(task_type) > 0),
  due_business_days INTEGER NOT NULL CHECK (due_business_days BETWEEN 0 AND 90),
  assignee TEXT NOT NULL CHECK (length(assignee) > 0),
  products TEXT,
  position INTEGER NOT NULL,
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX stage_task_templates_stage ON stage_task_templates (stage_id, position);

-- A task opened for an unassigned deal has no owner yet: it waits in the deal's team until the
-- deal gets an owner (who takes it over) or someone takes it. SQLite cannot drop NOT NULL in
-- place, so tasks is rebuilt with the same columns, indexes and triggers. The deal and loan
-- triggers that write tasks are dropped while it is rebuilt.
DROP TRIGGER deals_move_file;
DROP TRIGGER loans_move_file;

CREATE TABLE tasks_new (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) > 0),
  type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  owner_id TEXT REFERENCES users (id),
  due_on TEXT,
  completed_at TEXT,
  notes TEXT,
  company_id TEXT REFERENCES companies (id),
  contact_id TEXT REFERENCES contacts (id),
  deal_id TEXT REFERENCES deals (id),
  loan_id TEXT REFERENCES loans (id),
  -- Set when the system opened the task (e.g. `referral_thanks:<deal id>`), so it opens once.
  system_key TEXT UNIQUE,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  unit_id TEXT REFERENCES units (id),
  archived_at TEXT,
  referral_source_id TEXT REFERENCES referral_sources (id),
  CHECK ((status = 'open') = (completed_at IS NULL))
);

INSERT INTO tasks_new
  (id, title, type, priority, status, owner_id, due_on, completed_at, notes, company_id,
   contact_id, deal_id, loan_id, system_key, source_record_id, created_by, version, created_at,
   updated_at, unit_id, archived_at, referral_source_id)
SELECT id, title, type, priority, status, owner_id, due_on, completed_at, notes, company_id,
   contact_id, deal_id, loan_id, system_key, source_record_id, created_by, version, created_at,
   updated_at, unit_id, archived_at, referral_source_id
FROM tasks ORDER BY rowid;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

CREATE INDEX tasks_queue ON tasks (owner_id, status, due_on);
CREATE INDEX tasks_deal ON tasks (deal_id);
CREATE INDEX tasks_company ON tasks (company_id);
CREATE INDEX tasks_contact ON tasks (contact_id);
CREATE INDEX tasks_loan ON tasks (loan_id);
CREATE INDEX tasks_creator ON tasks (created_by, status);
CREATE INDEX tasks_completed ON tasks (status, completed_at);
CREATE INDEX tasks_unit ON tasks (unit_id, status, due_on);
CREATE INDEX tasks_referral_source ON tasks (referral_source_id) WHERE referral_source_id IS NOT NULL;

CREATE TRIGGER tasks_stamp_unit AFTER INSERT ON tasks WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE tasks SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM loans WHERE id = NEW.loan_id),
    (SELECT unit_id FROM users WHERE id = NEW.owner_id),
    (SELECT unit_id FROM users WHERE id = NEW.created_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER tasks_keep_unit BEFORE UPDATE OF unit_id ON tasks WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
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
