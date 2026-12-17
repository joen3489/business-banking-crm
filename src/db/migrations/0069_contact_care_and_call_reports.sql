-- rebuilds-referenced-table
-- Do not email, competitor on lost deals and call report templates.

-- "Do not email": a contact who asked not to be emailed. Sequences stop at the next claim and skip
-- them on enrolment, and Compose refuses to send to their addresses. Who set it, when and why are
-- kept on the row; the audit log keeps every change.
ALTER TABLE contacts ADD COLUMN do_not_email_at TEXT;
ALTER TABLE contacts ADD COLUMN do_not_email_by TEXT;
ALTER TABLE contacts ADD COLUMN do_not_email_note TEXT
  CHECK (do_not_email_note IS NULL OR length(do_not_email_note) <= 500);

-- A sequence enrollment can now stop because its contact is marked Do not email. SQLite cannot
-- change a CHECK in place, so the table is rebuilt with the same columns, indexes and triggers.
CREATE TABLE sequence_enrollments_next (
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
      ('replied', 'bounced', 'meeting', 'unenrolled', 'sensitive', 'contact_archived', 'no_email',
       'send_failed', 'do_not_email')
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
  unit_id TEXT REFERENCES units (id),
  CHECK ((status = 'stopped') = (stop_reason IS NOT NULL)),
  CHECK ((status IN ('completed', 'stopped')) = (ended_at IS NOT NULL)),
  CHECK ((status = 'paused') = (pause_reason IS NOT NULL))
);
INSERT INTO sequence_enrollments_next (
  id, sequence_id, contact_id, email, enrolled_by, deal_id, company_id, status, stop_reason,
  pause_reason, current_step, next_send_at, started_at, ended_at, created_at, updated_at, version,
  unit_id)
SELECT id, sequence_id, contact_id, email, enrolled_by, deal_id, company_id, status, stop_reason,
  pause_reason, current_step, next_send_at, started_at, ended_at, created_at, updated_at, version,
  unit_id
FROM sequence_enrollments;
DROP TABLE sequence_enrollments;
-- Legacy rename leaves the text of other tables' triggers alone (deals_move_file names the table),
-- so they point at the rebuilt table under its old name.
PRAGMA legacy_alter_table = ON;
ALTER TABLE sequence_enrollments_next RENAME TO sequence_enrollments;
PRAGMA legacy_alter_table = OFF;

CREATE UNIQUE INDEX sequence_enrollments_one_open
  ON sequence_enrollments (sequence_id, contact_id) WHERE status IN ('active', 'paused');
CREATE INDEX sequence_enrollments_due ON sequence_enrollments (status, next_send_at);
CREATE INDEX sequence_enrollments_contact ON sequence_enrollments (contact_id);
CREATE INDEX sequence_enrollments_sender ON sequence_enrollments (enrolled_by, status);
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

-- Which lender a member chose when a deal was lost with "Chose another lender": a key of the admin
-- choice list "Competing lenders". It records the member's outcome, never a credit decision.
ALTER TABLE deals ADD COLUMN lost_competitor TEXT;

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('7c2e4b10-5a3d-4f61-9b2e-1d4f6a8c0e01', 'competitor', 'another_bank', 'Another bank', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('7c2e4b10-5a3d-4f61-9b2e-1d4f6a8c0e02', 'competitor', 'another_credit_union', 'Another credit union', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('7c2e4b10-5a3d-4f61-9b2e-1d4f6a8c0e03', 'competitor', 'online_lender', 'Online lender', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('7c2e4b10-5a3d-4f61-9b2e-1d4f6a8c0e04', 'competitor', 'other', 'Other', 3, 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z');

-- Call report templates: shared outlines for call and meeting notes, managed by admins and
-- managers like shared email templates. A template may name the call type it is for.
CREATE TABLE call_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
  call_type TEXT CHECK (
    call_type IS NULL OR call_type IN ('prospect', 'existing_member', 'referral_source', 'review')
  ),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

-- What a call or meeting was for, so the activity report can split a calling program by mix.
ALTER TABLE activities ADD COLUMN call_type TEXT CHECK (
  call_type IS NULL OR call_type IN ('prospect', 'existing_member', 'referral_source', 'review')
);
CREATE INDEX activities_call_type ON activities (created_by, call_type) WHERE call_type IS NOT NULL;
