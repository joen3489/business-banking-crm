-- rebuilds-referenced-table
-- Custom fields may now be defined on referral sources. Only the CHECK on `object` changes;
-- every other column, constraint and default is kept as it was. custom_values has no CHECK on its
-- object column, so it needs no rebuild.
CREATE TABLE custom_fields_new (
  id TEXT PRIMARY KEY,
  object TEXT NOT NULL CHECK (
    object IN ('contact', 'company', 'deal', 'loan', 'referral_source')
  ),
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
  filterable INTEGER NOT NULL DEFAULT 0 CHECK (filterable IN (0, 1)),
  show_in_list INTEGER NOT NULL DEFAULT 0 CHECK (show_in_list IN (0, 1)),
  UNIQUE (object, key),
  CHECK ((kind = 'choice') = (choice_list IS NOT NULL))
);

INSERT INTO custom_fields_new (
  id, object, key, label, kind, choice_list, required, position, archived_at, help_text,
  created_at, updated_at, version, filterable, show_in_list
)
SELECT
  id, object, key, label, kind, choice_list, required, position, archived_at, help_text,
  created_at, updated_at, version, filterable, show_in_list
FROM custom_fields;

DROP TABLE custom_fields;
ALTER TABLE custom_fields_new RENAME TO custom_fields;
