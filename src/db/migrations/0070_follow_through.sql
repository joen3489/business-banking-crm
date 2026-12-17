-- Follow-through workflows: starred records, notices to a colleague, document requests on a deal,
-- referrals out to other departments and the relationship promised on a lending deal.

-- Starred records. Private to the person: only their own rows are ever read, and a record that
-- has left their sight (a deal or loan behind a wall, an archived company or contact) is skipped
-- when the list is drawn. The record id is not a foreign key because the record type varies.
CREATE TABLE favorites (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  record_type TEXT NOT NULL CHECK (record_type IN ('company', 'contact', 'deal', 'loan')),
  record_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, record_type, record_id)
);
CREATE INDEX favorites_record ON favorites (record_type, record_id);

-- "Notify a colleague" on a note, call or meeting: one row per person told. Work derived from the
-- activity, so it follows the activity's team. `seen_at` is set when the person opens the activity
-- or a record it is linked to.
CREATE TABLE activity_notices (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  sent_by TEXT NOT NULL,
  seen_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (activity_id, user_id)
);
CREATE INDEX activity_notices_user ON activity_notices (user_id, seen_at);

-- Documents a banker needs from the member for one deal. A request is outstanding while its status
-- is `requested`; received ones carry the day they arrived. Files themselves stay in OneDrive.
CREATE TABLE deal_requests (
  id TEXT PRIMARY KEY,
  deal_id TEXT NOT NULL REFERENCES deals (id),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  requested_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'received', 'waived')),
  received_on TEXT,
  position INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status = 'received') = (received_on IS NOT NULL))
);
CREATE INDEX deal_requests_deal ON deal_requests (deal_id, status);

-- Starter items per lending family, managed on Settings, Choice lists beside the deal folder
-- subfolders.
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('b751f01a-6976-4575-a979-24e1a0eb2e76', 'request_starters_sba', 'business_tax_returns', 'Business tax returns, last 3 years', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('5603ce72-1446-4526-8534-1132d95a01d5', 'request_starters_sba', 'personal_tax_returns', 'Personal tax returns, each guarantor', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('a1acc602-ee1b-45d6-872b-b7f2b2d86bc0', 'request_starters_sba', 'personal_financial_statement', 'Personal financial statement (SBA 413)', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('1f462efd-e135-4c97-bc16-ff0ceec4017c', 'request_starters_sba', 'interim_financials', 'Interim financial statements', 3, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('35411b1e-5cb0-4645-9fdd-372c45d68448', 'request_starters_sba', 'debt_schedule', 'Business debt schedule', 4, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('1088d407-6eb7-4b27-aa8a-1c148721ff31', 'request_starters_sba', 'sba_form_1919', 'SBA Form 1919', 5, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('a76651ba-84c6-47af-830d-dc106ed42102', 'request_starters_sba', 'projections', 'Business plan and projections', 6, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('66513c90-d4f8-4b89-b518-f27e24774ed2', 'request_starters_conventional', 'business_tax_returns', 'Business tax returns, last 3 years', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('997be964-819b-44f2-ab5f-f9089160e0b8', 'request_starters_conventional', 'year_end_financials', 'Year-end financial statements', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('71ddad91-9ac5-482c-a5bb-ab1617293833', 'request_starters_conventional', 'interim_financials', 'Interim financial statements', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('32105ecd-2be3-4836-b4ba-cc8e409359f3', 'request_starters_conventional', 'receivables_aging', 'Accounts receivable aging', 3, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('eeda5f9f-5e28-400e-86c3-02cb6ffa9f8a', 'request_starters_conventional', 'personal_financial_statement', 'Personal financial statement, each guarantor', 4, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('fb308764-8be2-43c9-8bd2-6357c468dbfd', 'request_starters_cre', 'rent_roll', 'Rent roll', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('1e8370e9-3e00-4561-ad2b-9d4b53a9616f', 'request_starters_cre', 'operating_statements', 'Property operating statements, 2 years', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('cdbf6957-7c09-4537-85c7-f3ac0109bf69', 'request_starters_cre', 'purchase_contract', 'Purchase contract', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('cda3a355-4f17-4a4f-a823-8154bf2594c9', 'request_starters_cre', 'environmental_questionnaire', 'Environmental questionnaire', 3, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('f32942e0-3759-4523-8133-82c42e0d71dd', 'request_starters_cre', 'business_tax_returns', 'Business tax returns, last 3 years', 4, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z');

-- Referrals out: a banker sends a member to another department of the credit union. The pipeline is
-- marked `referral_out`, so its deals are neither product deals nor relationships: pipeline
-- totals, forecasts, deal goals and win rates leave them out (`productDealSql`).
ALTER TABLE pipelines ADD COLUMN referral_out INTEGER NOT NULL DEFAULT 0
  CHECK (referral_out IN (0, 1));

INSERT INTO pipelines (id, key, name, position, kind, referral_out, created_at, updated_at)
SELECT 'f0b7d7eb-ea59-4979-8c70-6165864f0c93', 'referrals_out', 'Referrals out',
  (SELECT coalesce(max(position), -1) + 1 FROM pipelines), 'product', 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM pipelines WHERE key = 'referrals_out');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT '1dd779c4-aef9-4519-9bdc-d5e851c803fc', id, 'sent', 'Sent', 0, 'open', 2000, 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z' FROM pipelines
WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'sent');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'adf47041-8755-46fe-86ae-e40017223a22', id, 'accepted', 'Accepted', 1, 'open', 6000, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z' FROM pipelines
WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'accepted');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT '5b68102a-e92b-42d5-b9d1-18fc7662fb93', id, 'opened', 'Opened', 2, 'won', 10000, 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z' FROM pipelines
WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'opened');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'a59b10cd-e196-4cca-9aac-9f09d4258f5d', id, 'not_pursued', 'Not pursued', 3, 'lost', 0, 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z' FROM pipelines
WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'not_pursued');

-- The departments a referral goes to are the products of that pipeline (family Other).
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '39b605e5-5587-4fc8-8e16-7e562244c72c', 'referral_mortgage', 'Mortgage', 'other', id, 'expected_balance', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM products), 0, NULL, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
FROM pipelines WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM products WHERE key = 'referral_mortgage');
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '0bb397d3-c8f8-46f8-82a1-70e5100be213', 'referral_wealth', 'Wealth management', 'other', id, 'expected_balance', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM products), 0, NULL, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
FROM pipelines WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM products WHERE key = 'referral_wealth');
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '9eeb02f3-05c5-4cb1-867a-029cd74ef31d', 'referral_insurance', 'Insurance', 'other', id, 'expected_balance', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM products), 0, NULL, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
FROM pipelines WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM products WHERE key = 'referral_insurance');
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'dd537383-9104-4ab9-893f-064568e8ff87', 'referral_retail', 'Retail banking', 'other', id, 'expected_balance', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM products), 0, NULL, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
FROM pipelines WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM products WHERE key = 'referral_retail');
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'c1b69aa7-c2d7-4800-8b98-862d0758eb10', 'referral_cards', 'Card services', 'other', id, 'expected_balance', 0,
  (SELECT coalesce(max(position), -1) + 1 FROM products), 0, NULL, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
FROM pipelines WHERE key = 'referrals_out' AND NOT EXISTS (SELECT 1 FROM products WHERE key = 'referral_cards');

-- Who received a referral in the other department: a name, not a CRM user.
ALTER TABLE deals ADD COLUMN referred_to TEXT CHECK (referred_to IS NULL OR length(referred_to) <= 200);

-- Goals gain "Referrals sent": referrals out a banker (or team) created in the period. The metric
-- list is a CHECK, so the table is rebuilt; nothing references it.
CREATE TABLE goals_new (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units (id),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'unit')),
  owner_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('month', 'quarter')),
  period_start TEXT NOT NULL CHECK (period_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-01'),
  metric TEXT NOT NULL CHECK (metric IN
    ('booked_amount', 'deals_won', 'calls', 'meetings', 'new_pipeline_amount', 'referrals_sent')),
  product TEXT,
  -- Integer cents for the amount metrics, a count for the others.
  target INTEGER NOT NULL CHECK (target >= 0),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO goals_new SELECT id, unit_id, owner_type, owner_id, period, period_start, metric, product,
  target, created_by, version, created_at, updated_at FROM goals;
DROP TABLE goals;
ALTER TABLE goals_new RENAME TO goals;
CREATE UNIQUE INDEX goals_one_target
  ON goals (owner_type, owner_id, period, period_start, metric, COALESCE(product, ''));
CREATE INDEX goals_unit ON goals (unit_id, period_start);

-- The relationship promised on a lending deal: the deposits the member expects to bring (integer
-- cents) and the treasury products they expect to use (product keys, comma separated). Ninety days
-- after the deal's loan is booked, a system task (`system_key = 'promise:<deal id>'`) opens once for
-- the owner when Tableau's deposits for the company are below the promise.
ALTER TABLE deals ADD COLUMN expected_deposits_cents INTEGER
  CHECK (expected_deposits_cents IS NULL OR expected_deposits_cents >= 0);
ALTER TABLE deals ADD COLUMN expected_treasury TEXT
  CHECK (expected_treasury IS NULL OR length(expected_treasury) <= 1000);
