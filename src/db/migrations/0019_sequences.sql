-- Email sequences (P8): a banker's or the team's list of steps, each an email template sent a
-- number of business days after the one before, from the enrolling banker's own mailbox.
-- A shared sequence (scope 'shared', no owner) is managed by admins and managers and may use only
-- shared templates; a personal one belongs to one banker.
CREATE TABLE sequences (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  scope TEXT NOT NULL CHECK (scope IN ('shared', 'personal')),
  owner_user_id TEXT REFERENCES users (id),
  archived_at TEXT,
  daily_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_limit BETWEEN 1 AND 500),
  send_window_start TEXT NOT NULL DEFAULT '08:00'
    CHECK (send_window_start GLOB '[0-2][0-9]:[0-5][0-9]'),
  send_window_end TEXT NOT NULL DEFAULT '17:00'
    CHECK (send_window_end GLOB '[0-2][0-9]:[0-5][0-9]' AND send_window_end > send_window_start),
  business_days_only INTEGER NOT NULL DEFAULT 1 CHECK (business_days_only IN (0, 1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((scope = 'personal') = (owner_user_id IS NOT NULL))
);

CREATE INDEX sequences_owner ON sequences (owner_user_id);

-- Steps run in position order. Only the first may send on the day of enrollment (delay 0).
CREATE TABLE sequence_steps (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences (id),
  position INTEGER NOT NULL,
  delay_business_days INTEGER NOT NULL DEFAULT 0 CHECK (delay_business_days BETWEEN 0 AND 60),
  template_id TEXT NOT NULL REFERENCES email_templates (id),
  stop_on_reply INTEGER NOT NULL DEFAULT 1 CHECK (stop_on_reply IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX sequence_steps_order ON sequence_steps (sequence_id, position);

-- One contact in one sequence, sending from the enrolling banker's mailbox. `current_step` is the
-- position of the next step to send. A paused enrollment waits for a person (`pause_reason`).
CREATE TABLE sequence_enrollments (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences (id),
  contact_id TEXT NOT NULL REFERENCES contacts (id),
  email TEXT NOT NULL CHECK (email = lower(email)),
  enrolled_by TEXT NOT NULL REFERENCES users (id),
  deal_id TEXT REFERENCES deals (id),
  company_id TEXT REFERENCES companies (id),
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'stopped', 'paused')),
  stop_reason TEXT CHECK (
    stop_reason IS NULL OR stop_reason IN
      ('replied', 'bounced', 'meeting', 'unenrolled', 'sensitive', 'contact_archived', 'no_email', 'send_failed')
  ),
  pause_reason TEXT CHECK (
    pause_reason IS NULL OR pause_reason IN ('manual', 'review_send', 'merge_field', 'sender_unavailable')
  ),
  current_step INTEGER NOT NULL DEFAULT 1,
  next_send_at TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((status = 'stopped') = (stop_reason IS NOT NULL)),
  CHECK ((status IN ('completed', 'stopped')) = (ended_at IS NOT NULL)),
  CHECK ((status = 'paused') = (pause_reason IS NOT NULL))
);

-- A contact is in a sequence once at a time; a paused enrollment still holds the place.
CREATE UNIQUE INDEX sequence_enrollments_one_open
  ON sequence_enrollments (sequence_id, contact_id) WHERE status IN ('active', 'paused');
CREATE INDEX sequence_enrollments_due ON sequence_enrollments (status, next_send_at);
CREATE INDEX sequence_enrollments_contact ON sequence_enrollments (contact_id);
CREATE INDEX sequence_enrollments_sender ON sequence_enrollments (enrolled_by, status);

-- The record of intent to send one step to one enrollment, written and committed before the
-- message goes to Microsoft. The key (enrollment, step) is unique, so a step is claimed once; a
-- row still at 'intent' later means the outcome is unknown and a person decides.
CREATE TABLE sequence_sends (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT NOT NULL REFERENCES sequence_enrollments (id),
  step_id TEXT NOT NULL REFERENCES sequence_steps (id),
  state TEXT NOT NULL CHECK (state IN ('intent', 'sent')),
  intent_at TEXT NOT NULL,
  internet_message_id TEXT,
  sent_at TEXT,
  activity_id TEXT REFERENCES activities (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (enrollment_id, step_id),
  CHECK ((state = 'sent') = (sent_at IS NOT NULL AND internet_message_id IS NOT NULL))
);

CREATE INDEX sequence_sends_day ON sequence_sends (intent_at);

-- Reply detection looks up inbound mail by the contact's address.
CREATE INDEX mail_messages_from ON mail_messages (from_address, sent_at);
