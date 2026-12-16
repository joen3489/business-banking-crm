-- Relationship pipelines. A pipeline is either a product pipeline (every pipeline so far: a deal
-- there names a product) or a relationship pipeline, where a company sits once while the bank
-- works out what to sell it. A relationship deal stores no product (an empty `product`) and keeps
-- its optional estimate in `relationship_size_cents`, never in `amount_cents`, so no total of deal
-- amounts can count a relationship on top of its product deals.
ALTER TABLE pipelines ADD COLUMN kind TEXT NOT NULL DEFAULT 'product'
  CHECK (kind IN ('product', 'relationship'));

ALTER TABLE deals ADD COLUMN relationship_size_cents INTEGER
  CHECK (relationship_size_cents IS NULL OR relationship_size_cents >= 0);

CREATE INDEX deals_company_pipeline ON deals (company_id, pipeline_id, status);

INSERT INTO pipelines (id, key, name, position, kind, created_at, updated_at)
SELECT '4e4aa434-ee0b-41d2-bf42-4623e6234843', 'relationships', 'Relationships',
  (SELECT coalesce(max(position), -1) + 1 FROM pipelines), 'relationship', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM pipelines WHERE key = 'relationships');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'fa9c2577-aa93-410c-ac1f-7666510e3c49', id, 'target', 'Target', 0, 'open', 1000, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'target');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT '630089b8-b460-4b53-9a41-5e93003bef86', id, 'contacted', 'Contacted', 1, 'open', 2000, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'contacted');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'b6c2fb35-c09e-4b6d-8a26-7bf37caf1733', id, 'discovery', 'Discovery', 2, 'open', 4000, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'discovery');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT '5140af84-aa89-449e-be77-698c7f7ac0b4', id, 'proposing', 'Proposing', 3, 'open', 6000, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'proposing');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'f4971137-ee73-42a9-a855-b8e2f52b3dd5', id, 'banking_with_us', 'Banking with us', 4, 'won', 10000, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'banking_with_us');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, built_in, created_at, updated_at)
SELECT 'b4c59e2a-b2ee-408c-a03e-13bcf0bb27fe', id, 'not_now', 'Not now', 5, 'lost', 0, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z' FROM pipelines
WHERE key = 'relationships' AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.pipeline_id = pipelines.id AND s.key = 'not_now');
