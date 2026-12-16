-- rebuilds-referenced-table
-- Field layouts. Custom fields gain two kinds: percent (basis points as integer text) and
-- multi_choice (choice keys, sorted and comma separated; its options live in `choice_values` like a
-- choice field's). A deal field can be limited to some pipelines (`pipelines`: pipeline ids, comma
-- separated; null means every pipeline), beside the existing product limit; a deal must match both.
-- Any field can sit in a named `section` of the record page ("SBA details"); null is the plain list.
-- Every other column, constraint and default is kept as it was.
CREATE TABLE custom_fields_new (
  id TEXT PRIMARY KEY,
  object TEXT NOT NULL CHECK (
    object IN ('contact', 'company', 'deal', 'loan', 'referral_source')
  ),
  key TEXT NOT NULL CHECK (length(key) > 0),
  label TEXT NOT NULL CHECK (length(label) > 0),
  kind TEXT NOT NULL CHECK (
    kind IN (
      'text', 'long_text', 'number', 'money', 'percent', 'date', 'choice', 'multi_choice',
      'yes_no', 'user'
    )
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
  products TEXT,
  pipelines TEXT,
  section TEXT CHECK (section IS NULL OR length(section) BETWEEN 1 AND 40),
  UNIQUE (object, key),
  CHECK ((kind IN ('choice', 'multi_choice')) = (choice_list IS NOT NULL))
);

INSERT INTO custom_fields_new (
  id, object, key, label, kind, choice_list, required, position, archived_at, help_text,
  created_at, updated_at, version, filterable, show_in_list, products
)
SELECT
  id, object, key, label, kind, choice_list, required, position, archived_at, help_text,
  created_at, updated_at, version, filterable, show_in_list, products
FROM custom_fields;

DROP TABLE custom_fields;
ALTER TABLE custom_fields_new RENAME TO custom_fields;

-- Optional built-in deal fields a pipeline hides from its deal forms and pages (keys, comma
-- separated; null hides nothing). Values stay stored, in history and in CSV.
ALTER TABLE pipelines ADD COLUMN hidden_fields TEXT;

-- The first users of the new kinds: SBA details on SBA deals and the treasury services a deposits
-- deal covers. A database that already has a deal field with the same key keeps its own.
INSERT INTO custom_fields (id, object, key, label, kind, choice_list, required, position, help_text, created_at, updated_at, filterable, show_in_list, products, pipelines, section)
SELECT '4ad0571c-d78a-4a22-96b1-71ff4634e19b', 'deal', 'sba_guaranty_percent', 'SBA guaranty percent', 'percent', NULL, 0,
  (SELECT coalesce(max(position), -1) + 1 FROM custom_fields WHERE object = 'deal'),
  'The share of the loan the SBA guarantees, such as 75.', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', 1, 0, NULL,
  (SELECT id FROM pipelines WHERE key = 'sba'), 'SBA details'
WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE object = 'deal' AND key = 'sba_guaranty_percent');
INSERT INTO custom_fields (id, object, key, label, kind, choice_list, required, position, help_text, created_at, updated_at, filterable, show_in_list, products, pipelines, section)
SELECT '9407e428-fc1d-4b40-a767-ab4fb29c2760', 'deal', 'sba_loan_number', 'SBA loan number', 'text', NULL, 0,
  (SELECT coalesce(max(position), -1) + 1 FROM custom_fields WHERE object = 'deal'),
  'The number the SBA gives the loan at approval.', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', 1, 0, NULL,
  (SELECT id FROM pipelines WHERE key = 'sba'), 'SBA details'
WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE object = 'deal' AND key = 'sba_loan_number');
INSERT INTO custom_fields (id, object, key, label, kind, choice_list, required, position, help_text, created_at, updated_at, filterable, show_in_list, products, pipelines, section)
SELECT 'b36024dc-b389-46be-acf2-283c6f77b782', 'deal', 'sop_version', 'SOP version', 'text', NULL, 0,
  (SELECT coalesce(max(position), -1) + 1 FROM custom_fields WHERE object = 'deal'),
  'The SBA SOP the loan is written under, such as 50 10 8.', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', 0, 0, NULL,
  (SELECT id FROM pipelines WHERE key = 'sba'), 'SBA details'
WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE object = 'deal' AND key = 'sop_version');
INSERT INTO custom_fields (id, object, key, label, kind, choice_list, required, position, help_text, created_at, updated_at, filterable, show_in_list, products, pipelines, section)
SELECT 'bf55e8a4-a014-4990-b884-380136241a0e', 'deal', '504_debenture_amount', '504 debenture amount', 'money', NULL, 0,
  (SELECT coalesce(max(position), -1) + 1 FROM custom_fields WHERE object = 'deal'),
  'The CDC debenture share of an SBA 504 project.', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', 0, 0, 'sba_504',
  (SELECT id FROM pipelines WHERE key = 'sba'), 'SBA details'
WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE object = 'deal' AND key = '504_debenture_amount');
INSERT INTO custom_fields (id, object, key, label, kind, choice_list, required, position, help_text, created_at, updated_at, filterable, show_in_list, products, pipelines, section)
SELECT 'a90eba12-3e39-46a9-9e6d-b4ddda1adf70', 'deal', 'treasury_services', 'Treasury services', 'multi_choice', 'custom:deal:treasury_services', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM custom_fields WHERE object = 'deal'),
  'The services this relationship will use.', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', 1, 0, NULL,
  (SELECT id FROM pipelines WHERE key = 'deposits'), 'Treasury setup'
WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE object = 'deal' AND key = 'treasury_services');

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT '583cbdc6-193c-4273-85dd-726f875a6c3f', 'custom:deal:treasury_services', 'ach_origination', 'ACH origination', 0, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM choice_values WHERE list = 'custom:deal:treasury_services');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT '22a2076b-2c61-4908-adcc-3ed5b7d38f93', 'custom:deal:treasury_services', 'positive_pay', 'Positive pay', 1, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM choice_values WHERE list = 'custom:deal:treasury_services' AND value = 'positive_pay')
  AND EXISTS (SELECT 1 FROM choice_values WHERE id = '583cbdc6-193c-4273-85dd-726f875a6c3f');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT '421d0873-b585-4369-8567-30a9818c13e4', 'custom:deal:treasury_services', 'remote_deposit_capture', 'Remote deposit capture', 2, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE EXISTS (SELECT 1 FROM choice_values WHERE id = '583cbdc6-193c-4273-85dd-726f875a6c3f');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT 'afaa9de7-238d-47be-84f0-355129812025', 'custom:deal:treasury_services', 'wire_transfers', 'Wire transfers', 3, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE EXISTS (SELECT 1 FROM choice_values WHERE id = '583cbdc6-193c-4273-85dd-726f875a6c3f');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT '6829b425-cf5b-49f4-a980-2b27ea13adaf', 'custom:deal:treasury_services', 'sweep_accounts', 'Sweep accounts', 4, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE EXISTS (SELECT 1 FROM choice_values WHERE id = '583cbdc6-193c-4273-85dd-726f875a6c3f');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at)
SELECT '0b3816b1-8d17-4f3c-bb80-68f186dcb472', 'custom:deal:treasury_services', 'lockbox', 'Lockbox', 5, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE EXISTS (SELECT 1 FROM choice_values WHERE id = '583cbdc6-193c-4273-85dd-726f875a6c3f');
