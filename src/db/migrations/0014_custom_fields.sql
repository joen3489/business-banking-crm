-- Admin-defined fields on contacts, companies, deals and loans. A field is never deleted:
-- archiving hides it from record pages while its values stay in the table, in reports and in history.
-- `key` is the stable slug made once from the label. A choice field's options live in
-- `choice_values` under the list named in `choice_list` ("custom:<object>:<key>").
CREATE TABLE custom_fields (
  id TEXT PRIMARY KEY,
  object TEXT NOT NULL CHECK (object IN ('contact', 'company', 'deal', 'loan')),
  key TEXT NOT NULL CHECK (length(key) > 0),
  label TEXT NOT NULL CHECK (length(label) > 0),
  kind TEXT NOT NULL CHECK (
    kind IN ('text', 'long_text', 'number', 'money', 'date', 'choice', 'yes_no', 'user')
  ),
  choice_list TEXT,
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
  position INTEGER NOT NULL,
  archived_at TEXT,
  help_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (object, key),
  CHECK ((kind = 'choice') = (choice_list IS NOT NULL))
);

-- One row per filled value, stored as text in canonical form: cents as integer text, ISO dates,
-- '1' or '0' for yes/no, user ids, choice value keys. Clearing a value deletes its row.
CREATE TABLE custom_values (
  object TEXT NOT NULL,
  record_id TEXT NOT NULL,
  field_id TEXT NOT NULL REFERENCES custom_fields (id),
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (field_id, record_id)
);

CREATE INDEX custom_values_record ON custom_values (object, record_id);
