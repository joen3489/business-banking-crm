-- The credit union's written retention schedule, set by an admin beside the record-view setting.
-- One row. A NULL period means "Keep until deleted by IT": the CRM never deletes that data. The
-- audit log and activities are never deleted by the CRM whatever the period: the access page shows
-- how many rows are past it so IT can act. Logged mail bodies are blanked past their period.
CREATE TABLE retention_schedule (
  id TEXT PRIMARY KEY CHECK (id = 'main'),
  audit_log_months INTEGER CHECK (audit_log_months IS NULL OR audit_log_months BETWEEN 12 AND 600),
  activities_months INTEGER CHECK (activities_months IS NULL OR activities_months BETWEEN 1 AND 600),
  logged_mail_months INTEGER
    CHECK (logged_mail_months IS NULL OR logged_mail_months BETWEEN 1 AND 600),
  -- Record views keep their length in access_settings.record_view_keep_days; this keeps them all.
  record_views_until_it INTEGER NOT NULL DEFAULT 0 CHECK (record_views_until_it IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO retention_schedule (id, created_at, updated_at)
VALUES ('main', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- When the retention schedule blanked a stored message's body. Set once, with the body emptied.
ALTER TABLE mail_messages ADD COLUMN body_deleted_at TEXT;

CREATE INDEX mail_messages_sent ON mail_messages (sent_at);

-- As 0038, plus one more allowed change: the body emptied once, with body_deleted_at stamped.
DROP TRIGGER mail_messages_no_update;

CREATE TRIGGER mail_messages_no_update BEFORE UPDATE ON mail_messages
WHEN NOT (
  OLD.id = NEW.id AND OLD.internet_message_id IS NEW.internet_message_id
  AND OLD.conversation_id IS NEW.conversation_id AND OLD.sent_at = NEW.sent_at
  AND OLD.from_address = NEW.from_address AND OLD.from_name IS NEW.from_name
  AND OLD.created_at = NEW.created_at AND OLD.auto_reply = NEW.auto_reply
  AND (
    NEW.subject = OLD.subject
    OR (
      NEW.subject = '[redacted]'
      AND EXISTS (
        SELECT 1 FROM audit_redactions r
        WHERE r.applied = 0 AND r.record_type = 'activity' AND r.field = 'subject'
          AND r.record_id IN (SELECT a.id FROM activities a WHERE a.mail_message_id = OLD.id)
      )
    )
  )
  AND (
    (
      NEW.body_deleted_at IS OLD.body_deleted_at
      AND (
        NEW.body_text = OLD.body_text
        OR (
          NEW.body_text = '[redacted]'
          AND EXISTS (
            SELECT 1 FROM audit_redactions r
            WHERE r.applied = 0 AND r.record_type = 'activity' AND r.field = 'body'
              AND r.record_id IN (SELECT a.id FROM activities a WHERE a.mail_message_id = OLD.id)
          )
        )
      )
    )
    OR (OLD.body_deleted_at IS NULL AND NEW.body_deleted_at IS NOT NULL AND NEW.body_text = '')
  )
)
BEGIN
  SELECT RAISE(ABORT, 'mail_messages is append-only');
END;
