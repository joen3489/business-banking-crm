-- Teams: a tree of units, a home unit per user, and a unit on every row of work.
-- Companies, contacts, memberships, referral sources and vendors carry none: one shared directory.
-- Open by default: the root unit holds every user and every row, nothing is walled, all see all.
CREATE TABLE units (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES units (id),
  name TEXT NOT NULL CHECK (length(name) > 0),
  segregated INTEGER NOT NULL DEFAULT 0 CHECK (segregated IN (0, 1)),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The root is the commons and is never walled.
  CHECK (parent_id IS NOT NULL OR segregated = 0)
);

CREATE UNIQUE INDEX units_one_root ON units ((1)) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX units_sibling_name ON units (parent_id, name COLLATE NOCASE)
  WHERE archived_at IS NULL;
CREATE INDEX units_parent ON units (parent_id);

-- A symmetric rule between two units and their subtrees: `block` hides each from the other,
-- `share` reopens a wall between the two.
CREATE TABLE unit_links (
  id TEXT PRIMARY KEY,
  unit_a_id TEXT NOT NULL REFERENCES units (id),
  unit_b_id TEXT NOT NULL REFERENCES units (id),
  effect TEXT NOT NULL CHECK (effect IN ('share', 'block')),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (unit_a_id < unit_b_id),
  UNIQUE (unit_a_id, unit_b_id)
);

INSERT INTO units (id, parent_id, name, segregated, version, created_at, updated_at)
VALUES ('00000000-0000-4000-8000-000000000001', NULL, 'All teams', 0, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- The home unit.
ALTER TABLE users ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE users SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX users_unit ON users (unit_id);

CREATE TRIGGER users_stamp_unit AFTER INSERT ON users WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE users SET unit_id = '00000000-0000-4000-8000-000000000001' WHERE id = NEW.id;
END;

CREATE TRIGGER users_keep_unit BEFORE UPDATE OF unit_id ON users WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A user cannot be taken out of every team');
END;

-- deals: stamped with the first unit that matches, else the root.
ALTER TABLE deals ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE deals SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX deals_unit ON deals (unit_id, status);

CREATE TRIGGER deals_stamp_unit AFTER INSERT ON deals WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE deals SET unit_id = COALESCE(
    (SELECT unit_id FROM users WHERE id = NEW.owner_id),
    (SELECT unit_id FROM users WHERE id = NEW.created_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER deals_keep_unit BEFORE UPDATE OF unit_id ON deals WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- loans: stamped with the first unit that matches, else the root.
ALTER TABLE loans ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE loans SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX loans_unit ON loans (unit_id);

CREATE TRIGGER loans_stamp_unit AFTER INSERT ON loans WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE loans SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM users WHERE id = NEW.officer_id),
    (SELECT unit_id FROM users WHERE id = NEW.created_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER loans_keep_unit BEFORE UPDATE OF unit_id ON loans WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- activities: stamped with the first unit that matches, else the root.
ALTER TABLE activities ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE activities SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX activities_unit ON activities (unit_id, occurred_at);

CREATE TRIGGER activities_stamp_unit AFTER INSERT ON activities WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE activities SET unit_id = COALESCE(
    (SELECT unit_id FROM users WHERE id = NEW.created_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER activities_keep_unit BEFORE UPDATE OF unit_id ON activities WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- tasks: stamped with the first unit that matches, else the root.
ALTER TABLE tasks ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE tasks SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX tasks_unit ON tasks (unit_id, status, due_on);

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

-- prospect_lists: stamped with the first unit that matches, else the root.
ALTER TABLE prospect_lists ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE prospect_lists SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX prospect_lists_unit ON prospect_lists (unit_id);

CREATE TRIGGER prospect_lists_stamp_unit AFTER INSERT ON prospect_lists WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE prospect_lists SET unit_id = COALESCE(
    (SELECT unit_id FROM users WHERE id = NEW.owner_user_id),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER prospect_lists_keep_unit BEFORE UPDATE OF unit_id ON prospect_lists WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- sequences: stamped with the first unit that matches, else the root.
ALTER TABLE sequences ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE sequences SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX sequences_unit ON sequences (unit_id);

CREATE TRIGGER sequences_stamp_unit AFTER INSERT ON sequences WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE sequences SET unit_id = COALESCE(
    (SELECT unit_id FROM users WHERE id = NEW.owner_user_id),
    (SELECT unit_id FROM users WHERE id = NEW.created_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER sequences_keep_unit BEFORE UPDATE OF unit_id ON sequences WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- sequence_enrollments: stamped with the first unit that matches, else the root.
ALTER TABLE sequence_enrollments ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE sequence_enrollments SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX sequence_enrollments_unit ON sequence_enrollments (unit_id, status);

CREATE TRIGGER sequence_enrollments_stamp_unit AFTER INSERT ON sequence_enrollments WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE sequence_enrollments SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM users WHERE id = NEW.enrolled_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER sequence_enrollments_keep_unit BEFORE UPDATE OF unit_id ON sequence_enrollments WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- record_folders: stamped with the first unit that matches, else the root.
ALTER TABLE record_folders ADD COLUMN unit_id TEXT REFERENCES units (id);
UPDATE record_folders SET unit_id = '00000000-0000-4000-8000-000000000001';
CREATE INDEX record_folders_unit ON record_folders (unit_id);

CREATE TRIGGER record_folders_stamp_unit AFTER INSERT ON record_folders WHEN NEW.unit_id IS NULL
BEGIN
  UPDATE record_folders SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.record_id AND NEW.object = 'deal'),
    (SELECT unit_id FROM users WHERE id = NEW.linked_by),
    '00000000-0000-4000-8000-000000000001')
  WHERE id = NEW.id;
END;

CREATE TRIGGER record_folders_keep_unit BEFORE UPDATE OF unit_id ON record_folders WHEN NEW.unit_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A record cannot be taken out of its team');
END;

-- An activity moves to the unit of the first deal or loan it is linked to.
CREATE TRIGGER activity_links_follow_parent AFTER INSERT ON activity_links
WHEN (NEW.deal_id IS NOT NULL OR NEW.loan_id IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM activity_links other
    WHERE other.activity_id = NEW.activity_id AND other.id <> NEW.id
      AND (other.deal_id IS NOT NULL OR other.loan_id IS NOT NULL))
BEGIN
  UPDATE activities SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM loans WHERE id = NEW.loan_id),
    unit_id)
  WHERE id = NEW.activity_id;
END;

-- A deal's file shares its unit: tasks, linked activities, enrollments and the deal folder follow.
CREATE TRIGGER deals_move_file AFTER UPDATE OF unit_id ON deals
WHEN NEW.unit_id IS NOT OLD.unit_id
BEGIN
  UPDATE tasks SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE activities SET unit_id = NEW.unit_id
  WHERE id IN (SELECT activity_id FROM activity_links WHERE deal_id = NEW.id);
  UPDATE sequence_enrollments SET unit_id = NEW.unit_id WHERE deal_id = NEW.id;
  UPDATE record_folders SET unit_id = NEW.unit_id WHERE object = 'deal' AND record_id = NEW.id;
END;

CREATE TRIGGER loans_move_file AFTER UPDATE OF unit_id ON loans
WHEN NEW.unit_id IS NOT OLD.unit_id
BEGIN
  UPDATE tasks SET unit_id = NEW.unit_id WHERE loan_id = NEW.id;
  UPDATE activities SET unit_id = NEW.unit_id
  WHERE id IN (SELECT activity_id FROM activity_links WHERE loan_id = NEW.id);
END;
