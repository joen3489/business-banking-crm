-- Outlook auto-logging through Microsoft Graph, one connection per banker. Secrets (the sealed
-- refresh token) live in mail_tokens, written outside command outcomes, so the audited
-- mail_connections row never carries them.
CREATE TABLE mail_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users (id),
  mailbox TEXT NOT NULL,
  entra_oid TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'disconnected')),
  paused_reason TEXT,
  connected_at TEXT NOT NULL,
  backfill_done_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  next_attempt_at TEXT,
  lease_until TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_tokens (
  connection_id TEXT PRIMARY KEY REFERENCES mail_connections (id),
  sealed_refresh_token TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Delta links per folder (`inbox`, `sentitems`); not secret, but not audited either.
CREATE TABLE mail_cursors (
  connection_id TEXT NOT NULL REFERENCES mail_connections (id),
  folder TEXT NOT NULL CHECK (folder IN ('inbox', 'sentitems')),
  delta_link TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, folder)
);

-- A stored message, once, however many bankers' mailboxes it was seen in. Only messages that
-- match exactly one contact are stored.
CREATE TABLE mail_messages (
  id TEXT PRIMARY KEY,
  internet_message_id TEXT UNIQUE,
  conversation_id TEXT,
  sent_at TEXT NOT NULL,
  from_address TEXT NOT NULL,
  from_name TEXT,
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TRIGGER mail_messages_no_update BEFORE UPDATE ON mail_messages
BEGIN
  SELECT RAISE(ABORT, 'mail_messages is append-only');
END;

CREATE TABLE mail_recipients (
  message_id TEXT NOT NULL REFERENCES mail_messages (id),
  address TEXT NOT NULL,
  name TEXT,
  role TEXT NOT NULL CHECK (role IN ('to', 'cc')),
  PRIMARY KEY (message_id, address, role)
);

CREATE TABLE mail_sightings (
  connection_id TEXT NOT NULL REFERENCES mail_connections (id),
  graph_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES mail_messages (id),
  seen_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, graph_id)
);

CREATE INDEX mail_sightings_message ON mail_sightings (message_id);

-- Addresses or domains one banker never logs.
CREATE TABLE mail_exclusions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL CHECK (kind IN ('address', 'domain')),
  value TEXT NOT NULL CHECK (value = lower(value) AND length(value) > 0),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, kind, value)
);

-- What sync left out, as counts only: no subject, sender or body is kept for skipped mail.
CREATE TABLE mail_skip_counts (
  connection_id TEXT NOT NULL REFERENCES mail_connections (id),
  day TEXT NOT NULL,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  PRIMARY KEY (connection_id, day, reason)
);
