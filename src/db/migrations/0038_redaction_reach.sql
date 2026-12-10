-- A redaction reaches the copies of the text as well as the record and its audit images: the stored
-- mail message behind an email activity, and the import payload of every source record linked to
-- the redacted row. Both tables stay append-only except for exactly that, and only while an
-- unapplied redaction marker (see 0035) names the record and the field.
DROP TRIGGER mail_messages_no_update;

-- Only subject or body_text can change, only to the marker text, and only while an unapplied
-- redaction of that same field exists for the activity that logged the message.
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
BEGIN
  SELECT RAISE(ABORT, 'mail_messages is append-only');
END;

DROP TRIGGER source_records_no_update;

-- An importer writes the row first with record_id = '' and sets the real id once the command has
-- created the record. After that only the payload can change, while an unapplied redaction exists
-- for the linked record.
CREATE TRIGGER source_records_no_update BEFORE UPDATE ON source_records
WHEN NOT (
  NEW.id = OLD.id AND NEW.batch_id = OLD.batch_id
  AND NEW.source_system = OLD.source_system AND NEW.source_file = OLD.source_file
  AND NEW.source_locator = OLD.source_locator AND NEW.source_key = OLD.source_key
  AND NEW.raw_sha256 = OLD.raw_sha256
  AND NEW.record_type = OLD.record_type AND NEW.created_at = OLD.created_at
  AND (
    (OLD.record_id = '' AND NEW.record_id <> '' AND NEW.payload = OLD.payload)
    OR (
      OLD.record_id <> '' AND NEW.record_id = OLD.record_id
      AND EXISTS (
        SELECT 1 FROM audit_redactions r
        WHERE r.applied = 0 AND r.record_type = OLD.record_type AND r.record_id = OLD.record_id
      )
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'source_records is append-only');
END;
