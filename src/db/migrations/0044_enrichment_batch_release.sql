-- The retention sweep deletes the import batch of an enrichment lookup once no source record is
-- left in it. The finished lookup's log row may then let go of its batch, and of nothing else:
-- every other column of a finished row still cannot change.
DROP TRIGGER enrichment_lookups_finished_stays;
CREATE TRIGGER enrichment_lookups_finished_stays BEFORE UPDATE ON enrichment_lookups
WHEN OLD.outcome <> 'pending' AND NOT (
  OLD.batch_id IS NOT NULL AND NEW.batch_id IS NULL
  AND NEW.id = OLD.id AND NEW.provider = OLD.provider AND NEW.company_id = OLD.company_id
  AND NEW.started_by = OLD.started_by AND NEW.started_at = OLD.started_at
  AND NEW.finished_at IS OLD.finished_at AND NEW.sent_json = OLD.sent_json
  AND NEW.outcome = OLD.outcome AND NEW.message = OLD.message
  AND NEW.error_code IS OLD.error_code AND NEW.units = OLD.units
  AND NEW.units_reserved = OLD.units_reserved AND NEW.retry_after_at IS OLD.retry_after_at
)
BEGIN
  SELECT RAISE(ABORT, 'a finished lookup cannot change');
END;
