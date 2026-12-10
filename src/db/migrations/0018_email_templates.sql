-- Email templates for sending from the CRM (P7). A shared template (scope 'shared', no owner) is
-- managed by admins and managers and offered to everyone who sends; a personal template belongs to
-- one banker and is offered to nobody else. Subject and body may hold merge fields such as
-- {{contact.first_name}}, replaced when a banker applies the template on the compose page.
CREATE TABLE email_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL CHECK (scope IN ('shared', 'personal')),
  owner_user_id TEXT REFERENCES users (id),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((scope = 'personal') = (owner_user_id IS NOT NULL))
);

CREATE INDEX email_templates_owner ON email_templates (owner_user_id);
