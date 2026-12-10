-- An administrator can redact text that should never have been stored. The audit log stays
-- append-only except for exactly that: the before and after JSON of a record's own entries, while
-- an unapplied redaction row for that record exists. The redaction row never holds the removed text.
CREATE TABLE audit_redactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  field TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1))
);

CREATE INDEX audit_redactions_record ON audit_redactions (record_type, record_id);

CREATE TRIGGER audit_redactions_no_delete BEFORE DELETE ON audit_redactions
BEGIN
  SELECT RAISE(ABORT, 'audit_redactions is append-only');
END;

CREATE TRIGGER audit_redactions_only_apply BEFORE UPDATE ON audit_redactions
WHEN NOT (
  OLD.applied = 0 AND NEW.applied = 1 AND OLD.id = NEW.id AND OLD.at = NEW.at
  AND OLD.actor_id = NEW.actor_id AND OLD.record_type = NEW.record_type
  AND OLD.record_id = NEW.record_id AND OLD.field = NEW.field AND OLD.reason = NEW.reason
)
BEGIN
  SELECT RAISE(ABORT, 'audit_redactions is append-only');
END;

DROP TRIGGER audit_log_no_update;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
WHEN NOT (
  OLD.id = NEW.id AND OLD.at = NEW.at AND OLD.actor_id = NEW.actor_id
  AND OLD.actor_role = NEW.actor_role AND OLD.command = NEW.command
  AND OLD.record_type = NEW.record_type AND OLD.record_id = NEW.record_id
  AND OLD.proposal_id IS NEW.proposal_id AND OLD.via IS NEW.via
  AND EXISTS (
    SELECT 1 FROM audit_redactions r
    WHERE r.applied = 0 AND r.record_type = OLD.record_type AND r.record_id = OLD.record_id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
