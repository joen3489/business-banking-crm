-- Imported notes, calls, meetings, emails and tasks can be undone with their batch. An undone row
-- is archived, never deleted: `visibleSql` hides archived activities and tasks everywhere, as it
-- already does for deals and loans.
ALTER TABLE activities ADD COLUMN archived_at TEXT;
ALTER TABLE tasks ADD COLUMN archived_at TEXT;
