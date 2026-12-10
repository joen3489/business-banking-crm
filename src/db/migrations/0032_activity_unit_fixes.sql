-- Where an activity lands.
-- An email keeps the unit it was stamped with (the mailbox owner's home unit) when it is linked to
-- a deal or loan. Notes, calls and meetings still follow their first deal or loan link.
-- A deal or loan handed to another unit takes only the activities whose first deal or loan link is
-- that record, and never an email.
DROP TRIGGER activity_links_follow_parent;
DROP TRIGGER deals_move_file;
DROP TRIGGER loans_move_file;

CREATE TRIGGER activity_links_follow_parent AFTER INSERT ON activity_links
WHEN (NEW.deal_id IS NOT NULL OR NEW.loan_id IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM activity_links other
    WHERE other.activity_id = NEW.activity_id AND other.id <> NEW.id
      AND (other.deal_id IS NOT NULL OR other.loan_id IS NOT NULL))
  AND (SELECT kind FROM activities WHERE id = NEW.activity_id) <> 'email'
BEGIN
  UPDATE activities SET unit_id = COALESCE(
    (SELECT unit_id FROM deals WHERE id = NEW.deal_id),
    (SELECT unit_id FROM loans WHERE id = NEW.loan_id),
    unit_id)
  WHERE id = NEW.activity_id;
END;

-- A deal's file shares its unit: tasks, activities first linked to it, enrollments and the deal folder follow.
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
