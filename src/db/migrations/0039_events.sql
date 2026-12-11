-- Events: where a banker met someone (a breakfast, a mixer). One shared directory, like companies:
-- no unit_id. The work that records a meeting carries the event; it is an activity and follows team
-- visibility, so the event page shows each viewer only the meetings they may see.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  held_on TEXT NOT NULL CHECK (held_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  location TEXT,
  created_by TEXT NOT NULL,
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX events_held_on ON events (held_on);

-- "Met at <event>" is an activity, so the event is a column on it (no second link table).
ALTER TABLE activities ADD COLUMN event_id TEXT REFERENCES events (id);
CREATE INDEX activities_event ON activities (event_id) WHERE event_id IS NOT NULL;
