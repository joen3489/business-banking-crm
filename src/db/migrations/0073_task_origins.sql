-- Where a task came from, when a banker made it from an event or a key date: the task page then
-- says "From: <event>" or "From: <key date>". A key date is stored as its kind and day
-- ("maturity:2027-02-06"); the loan, company or contact it belongs to is already on the task.
ALTER TABLE tasks ADD COLUMN origin_event_id TEXT REFERENCES events (id);
ALTER TABLE tasks ADD COLUMN origin_key_date TEXT CHECK (
  origin_key_date IS NULL
  OR origin_key_date GLOB '[a-z_]*:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
);
CREATE INDEX tasks_origin_event ON tasks (origin_event_id) WHERE origin_event_id IS NOT NULL;
