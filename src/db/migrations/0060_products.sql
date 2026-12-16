-- The product catalog: each product belongs to a family and to the pipeline its deals live in.
-- `key` is what deals, loans and goals store; it is made once and never changed. The old
-- `product` choice list moves here: every key it had stays, as does every key a deal, loan or goal
-- holds, so no record loses its product. Families are the choice list `product_family`.
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE CHECK (length(key) > 0),
  label TEXT NOT NULL CHECK (length(label) > 0),
  family TEXT NOT NULL,
  pipeline_id TEXT NOT NULL REFERENCES pipelines (id),
  amount_meaning TEXT NOT NULL
    CHECK (amount_meaning IN ('loan_amount', 'expected_balance', 'annual_volume', 'annual_fees')),
  -- Lending products show loan terms on the deal and offer "Add the booked loan" after a win.
  is_lending INTEGER NOT NULL CHECK (is_lending IN (0, 1)),
  position INTEGER NOT NULL,
  -- Concept intake names these keys, so they can be edited but not archived or moved to another pipeline.
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX products_pipeline ON products (pipeline_id, position);

-- A home for cards and merchant services.
INSERT INTO pipelines (id, key, name, position, created_at, updated_at)
SELECT '9e621624-9aee-4db9-80da-1f493f3843e3', 'cards', 'Cards and merchant services',
  (SELECT coalesce(max(position), -1) + 1 FROM pipelines), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM pipelines WHERE key = 'cards');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT '4c4460af-ab92-4620-81c5-e19bfe061ba1', id, 'lead', 'Lead', 0, 'open', 1000, 'new', 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id);
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT 'c325d85a-bda5-4463-b37b-15299196f236', id, 'discovery', 'Discovery', 1, 'open', 2500, 'meeting_booked', 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'discovery');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT '7795f38b-f2bb-42fa-adc3-1d53efec1803', id, 'proposal', 'Proposal', 2, 'open', 5000, NULL, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'proposal');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT '4c0352e6-5d58-41c1-becb-a97465523f6a', id, 'onboarding', 'Onboarding', 3, 'open', 8000, NULL, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'onboarding');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT 'd1db842a-adf7-4096-b0ef-5dd062717c35', id, 'active', 'Active', 4, 'won', 10000, NULL, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'active');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
SELECT '63b7cc9e-3fca-42fb-8503-3848dc6d7bef', id, 'lost', 'Lost', 5, 'lost', 0, NULL, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'cards' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'lost');

-- Product families, managed on Settings, Choice lists.
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('0822f43e-55ce-47e1-938e-72c68fdf61fa', 'product_family', 'sba_lending', 'SBA lending', 0, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('0e89df5a-bd63-4b6c-8672-878979489a5a', 'product_family', 'conventional_lending', 'Conventional lending', 1, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9cec5f3a-7234-4db8-97bb-cfa99c6ec98f', 'product_family', 'commercial_real_estate', 'Commercial real estate', 2, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('62ebe98e-bf77-4c83-9aee-902c0babf7d7', 'product_family', 'deposits', 'Deposits', 3, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e34f62d7-10d1-477a-9caf-378e48c6c4a8', 'product_family', 'treasury', 'Treasury and cash management', 4, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('1e95f4b5-4214-4088-b004-449e0446f75a', 'product_family', 'cards', 'Cards', 5, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('8888545b-17a8-45b5-b684-07392dfdeacc', 'product_family', 'merchant_services', 'Merchant services', 6, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('7f17c16b-b83a-42a9-bf5b-28537b2670ab', 'product_family', 'other', 'Other', 7, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');

-- The seeded catalog. A key the old list had keeps its archived state.
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'c938169a-77f3-4652-b0d8-330b064d1122', 'sba_7a', 'SBA 7(a)', 'sba_lending', id, 'loan_amount', 1, 0, 1,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'sba_7a'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'sba';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'b02fcaa9-04ae-4d34-aad8-3ff86cfa21b2', 'sba_504', 'SBA 504', 'sba_lending', id, 'loan_amount', 1, 1, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'sba_504'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'sba';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '68802d4c-bf8c-4c0b-8da9-a5e53f0f288e', 'sba_express', 'SBA Express', 'sba_lending', id, 'loan_amount', 1, 2, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'sba_express'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'sba';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '081a80c4-c6fc-407d-97ca-a8297da2eb0b', 'commercial_real_estate', 'Owner-occupied commercial real estate', 'commercial_real_estate', id, 'loan_amount', 1, 3, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'commercial_real_estate'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '901f463e-330c-42cf-a4d9-9e736f18d27f', 'investment_real_estate', 'Investment real estate', 'commercial_real_estate', id, 'loan_amount', 1, 4, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'investment_real_estate'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'a2b30c08-927d-4752-b5d7-9392a03685f3', 'construction', 'Construction', 'commercial_real_estate', id, 'loan_amount', 1, 5, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'construction'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '9323a25b-dd34-4bb0-ad64-3da81c399da5', 'line_of_credit', 'Conventional line of credit', 'conventional_lending', id, 'loan_amount', 1, 6, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'line_of_credit'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'ae726d5a-90af-40b6-a257-9c4d87176a5b', 'working_capital', 'Working capital loan', 'conventional_lending', id, 'loan_amount', 1, 7, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'working_capital'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '5604095e-f320-4b31-8de3-ba14b2b23918', 'equipment', 'Equipment loan', 'conventional_lending', id, 'loan_amount', 1, 8, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'equipment'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'e2b41f46-0289-4fe0-9fbe-c065a0177693', 'term_loan', 'Term loan', 'conventional_lending', id, 'loan_amount', 1, 9, 1,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'term_loan'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '6006195e-c033-4cb5-bd02-9f8f728a73d1', 'vehicle_fleet', 'Vehicle or fleet loan', 'conventional_lending', id, 'loan_amount', 1, 10, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'vehicle_fleet'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '268ad08d-a725-4810-bf69-4ddcdaecbb68', 'business_credit_card', 'Business credit card', 'cards', id, 'annual_volume', 0, 11, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'business_credit_card'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'cards';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '4a61d487-2e1f-4c17-97e1-74a42f58e315', 'merchant_processing', 'Merchant processing', 'merchant_services', id, 'annual_volume', 0, 12, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'merchant_processing'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'cards';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '05fc9e23-8f4c-48db-a759-41bfec6b50d9', 'deposits', 'Operating deposits', 'deposits', id, 'expected_balance', 0, 13, 1,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'deposits'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '557af209-480c-4112-bcc0-e692f79bfa85', 'savings_money_market', 'Savings or money market', 'deposits', id, 'expected_balance', 0, 14, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'savings_money_market'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '312d42df-bc27-4ec9-84e6-a0bbd2c0154f', 'certificates_of_deposit', 'Certificates of deposit', 'deposits', id, 'expected_balance', 0, 15, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'certificates_of_deposit'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'bc8cd451-19be-4657-8ac7-c70d13fd5bdd', 'treasury_management', 'Cash management services (ACH, wires, remote deposit, positive pay)', 'treasury', id, 'annual_fees', 0, 16, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'treasury_management'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '59918ad6-a63b-4c3d-b50f-acf0940b7e1b', 'payroll_services', 'Payroll services', 'treasury', id, 'annual_fees', 0, 17, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'payroll_services'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT 'ed6afe92-7b61-41aa-ad70-e5177b9c312d', 'other', 'Other lending', 'other', id, 'loan_amount', 1, 18, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'other'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'commercial';
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT '14db7ffa-ce03-4b35-b148-75b47a4fcb7c', 'other_service', 'Other service', 'other', id, 'annual_fees', 0, 19, 0,
  (SELECT archived_at FROM choice_values WHERE list = 'product' AND value = 'other_service'), '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM pipelines WHERE key = 'deposits';

-- Products admins added to the old list, then any key a record still holds: kept as Other lending
-- in Commercial lending, archived when the old value was (or when no list had it).
INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2)
  || '-a' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
  c.value, c.label, 'other',
  (SELECT id FROM pipelines WHERE key = 'commercial'), 'loan_amount', 1,
  20 + c.position, 0, c.archived_at, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM choice_values c
WHERE c.list = 'product' AND c.value NOT IN (SELECT key FROM products);

INSERT INTO products (id, key, label, family, pipeline_id, amount_meaning, is_lending, position, locked, archived_at, created_at, updated_at)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2)
  || '-a' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
  held.product, held.product, 'other',
  (SELECT id FROM pipelines WHERE key = 'commercial'), 'loan_amount', 1,
  (SELECT max(position) FROM products) + 1, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
FROM (
  SELECT product FROM deals UNION SELECT product FROM loans
  UNION SELECT product FROM goals WHERE product IS NOT NULL
) held
WHERE held.product <> '' AND held.product NOT IN (SELECT key FROM products);

DELETE FROM choice_values WHERE list = 'product';
