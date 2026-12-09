-- One timeline. Calls, meetings, notes, logged email and the concept's maintained note are all
-- activities, tied to records through activity_links (typed foreign keys, exactly one per row).
CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'call', 'meeting', 'note')),
  occurred_at TEXT NOT NULL,
  subject TEXT,
  body TEXT,
  direction TEXT CHECK (direction IS NULL OR direction IN ('inbound', 'outbound')),
  call_outcome TEXT,
  duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes >= 0),
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'outlook', 'concept', 'import')),
  -- Set for email activities: the stored message (one activity per message).
  mail_message_id TEXT UNIQUE REFERENCES mail_messages (id),
  -- Set for the concept's maintained note: one per deal.
  concept_deal_id TEXT UNIQUE REFERENCES deals (id),
  hidden_at TEXT,
  hidden_by TEXT,
  hidden_reason TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (mail_message_id IS NULL OR kind = 'email'),
  CHECK ((hidden_at IS NULL) = (hidden_by IS NULL))
);

CREATE INDEX activities_occurred ON activities (occurred_at);
CREATE INDEX activities_creator ON activities (created_by, occurred_at);

CREATE TABLE activity_links (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities (id),
  company_id TEXT REFERENCES companies (id),
  contact_id TEXT REFERENCES contacts (id),
  deal_id TEXT REFERENCES deals (id),
  loan_id TEXT REFERENCES loans (id),
  link_source TEXT NOT NULL CHECK (link_source IN ('manual', 'participant', 'concept', 'system')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (
    (company_id IS NOT NULL) + (contact_id IS NOT NULL) + (deal_id IS NOT NULL)
      + (loan_id IS NOT NULL) = 1
  )
);

CREATE INDEX activity_links_activity ON activity_links (activity_id);
CREATE UNIQUE INDEX activity_links_company ON activity_links (company_id, activity_id)
  WHERE company_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_contact ON activity_links (contact_id, activity_id)
  WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_deal ON activity_links (deal_id, activity_id)
  WHERE deal_id IS NOT NULL;
CREATE UNIQUE INDEX activity_links_loan ON activity_links (loan_id, activity_id)
  WHERE loan_id IS NOT NULL;

-- One queue for every banker. A task may point at one record of each kind.
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) > 0),
  type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  owner_id TEXT NOT NULL REFERENCES users (id),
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
  CHECK ((status = 'open') = (completed_at IS NULL))
);

CREATE INDEX tasks_queue ON tasks (owner_id, status, due_on);
CREATE INDEX tasks_deal ON tasks (deal_id);
CREATE INDEX tasks_company ON tasks (company_id);
CREATE INDEX tasks_contact ON tasks (contact_id);
CREATE INDEX tasks_loan ON tasks (loan_id);
