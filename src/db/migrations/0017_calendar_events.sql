-- Calendar sync, one connection per banker (the same connection as mail). A row exists only for
-- an event that became a meeting activity: skipped events (private, no contact, internal) are
-- counted in mail_skip_counts and never stored. The Graph event id is kept as a hash, and no
-- body or online-meeting link is stored anywhere.
CREATE TABLE calendar_events (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mail_connections (id),
  -- The event's iCalUId; one occurrence of a series is `<iCalUId>#<original start>`.
  ical_uid TEXT NOT NULL,
  graph_event_id TEXT NOT NULL,
  activity_id TEXT REFERENCES activities (id),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  last_modified TEXT NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (connection_id, ical_uid)
);

CREATE INDEX calendar_events_activity ON calendar_events (activity_id);
CREATE INDEX calendar_events_upcoming ON calendar_events (connection_id, start_at);
CREATE INDEX calendar_events_uid ON calendar_events (ical_uid);

-- Calendar state of a connection: when the last full window read finished, when Microsoft
-- refused the calendar permission (the page asks to reconnect while this is after the
-- connection time) and the last calendar error.
ALTER TABLE mail_connections ADD COLUMN calendar_synced_at TEXT;
ALTER TABLE mail_connections ADD COLUMN calendar_denied_at TEXT;
ALTER TABLE mail_connections ADD COLUMN calendar_error TEXT;
