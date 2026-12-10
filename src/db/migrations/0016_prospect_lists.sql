-- Prospecting lists (P4): a banker's named list of contacts and companies to reach, each entry with a
-- status from the 'prospect_status' choice list, a next follow-up date and the one task that
-- reminds the list owner. An entry names exactly one contact or one company, once per list.
CREATE TABLE prospect_lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  description TEXT,
  owner_user_id TEXT NOT NULL REFERENCES users (id),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX prospect_lists_owner ON prospect_lists (owner_user_id);

CREATE TABLE prospect_entries (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES prospect_lists (id),
  contact_id TEXT REFERENCES contacts (id),
  company_id TEXT REFERENCES companies (id),
  status TEXT NOT NULL DEFAULT 'new',
  next_follow_up TEXT CHECK (next_follow_up IS NULL OR next_follow_up GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- The one follow-up task made for this entry; moving the date updates it.
  follow_up_task_id TEXT REFERENCES tasks (id),
  note TEXT,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((contact_id IS NULL) <> (company_id IS NULL)),
  UNIQUE (list_id, contact_id),
  UNIQUE (list_id, company_id)
);

CREATE INDEX prospect_entries_contact ON prospect_entries (contact_id);
CREATE INDEX prospect_entries_company ON prospect_entries (company_id);

-- Prospect statuses. Not now and Converted are named by the code, so they cannot be archived.
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('faed68a7-6ddd-4a92-8e98-abfef7443c9e', 'prospect_status', 'new', 'New', 0, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('a077b522-cfe1-43d1-a999-1bf6d08cd0c1', 'prospect_status', 'researching', 'Researching', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e18f7446-e683-49c2-9478-3751b3e01dbb', 'prospect_status', 'contacted', 'Contacted', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('b76a5884-0e56-45b8-94cc-92c9c47e86ee', 'prospect_status', 'responded', 'Responded', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('86b403c3-73bd-4bb5-8baf-211bf8b515a6', 'prospect_status', 'meeting_set', 'Meeting set', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('08f18231-cac3-438e-897c-4f4c0602aa15', 'prospect_status', 'not_now', 'Not now', 5, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('f24e342c-1c7c-470d-a718-8384bc6c5872', 'prospect_status', 'converted', 'Converted', 6, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
