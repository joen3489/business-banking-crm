-- A banker's own opt-in to a morning email of what needs them, sent from their own Outlook
-- mailbox to their own address. `id` is the user's id, so one person has one row. Off by default.
CREATE TABLE digest_preferences (
  id TEXT PRIMARY KEY REFERENCES users (id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  send_hour INTEGER NOT NULL DEFAULT 7 CHECK (send_hour IN (6, 7, 8)),
  monday_summary INTEGER NOT NULL DEFAULT 0 CHECK (monday_summary IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One row per person, local day and kind. The row is claimed before anything is sent, so a
-- restart, a second server or a retry can never send the same digest twice. Counts only: no
-- subject, body or address is kept.
CREATE TABLE digest_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('daily', 'monday')),
  state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'failed', 'skipped')),
  item_count INTEGER NOT NULL DEFAULT 0,
  claimed_at TEXT NOT NULL,
  settled_at TEXT,
  UNIQUE (user_id, day, kind)
);
