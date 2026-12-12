-- One row per "After the meeting" save: the ids and versions of what it created or changed, so
-- Undo can put each back. It holds no names, notes or addresses beyond the meeting's earlier text.
CREATE TABLE after_meeting_saves (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT
);

CREATE INDEX after_meeting_saves_actor ON after_meeting_saves (actor_id, created_at);
