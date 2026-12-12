-- A banker's private list of mail from people who are not contacts yet. Off unless the banker turns
-- it on. Only the sender, subject, received time and internet message id are kept: never a body,
-- a recipient or an attachment. Rows go after 14 days, and when the connection is disconnected.
ALTER TABLE mail_connections ADD COLUMN keep_unlogged INTEGER NOT NULL DEFAULT 0
  CHECK (keep_unlogged IN (0, 1));

CREATE TABLE mail_unlogged (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mail_connections (id),
  internet_message_id TEXT NOT NULL,
  from_address TEXT NOT NULL,
  from_name TEXT,
  subject TEXT NOT NULL,
  received_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- A dismissed row keeps only its message id (sender, name and subject are blanked), so a message
  -- Outlook delivers again does not come back to the list.
  dismissed_at TEXT,
  UNIQUE (connection_id, internet_message_id)
);

CREATE INDEX mail_unlogged_connection ON mail_unlogged (connection_id, received_at);
