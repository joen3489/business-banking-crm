-- Relationship view, part two.
--
-- A product deal may name the relationship it was added from. A company can hold several open
-- relationships, and the link says which one a product deal belongs to.
ALTER TABLE deals ADD COLUMN relationship_deal_id TEXT REFERENCES deals (id);
CREATE INDEX deals_relationship ON deals (relationship_deal_id) WHERE relationship_deal_id IS NOT NULL;

-- Relationship tiers: a company's tier (a value of the admin list `relationship_tier`, or none) and
-- how often a company of each tier should hear from its banker. A call, meeting or email counts as a
-- touch; a note does not (src/domain/last-contact.ts).
ALTER TABLE companies ADD COLUMN tier TEXT;
CREATE INDEX companies_tier ON companies (tier) WHERE tier IS NOT NULL;

CREATE TABLE relationship_tier_cadences (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL UNIQUE,
  cadence_days INTEGER NOT NULL CHECK (cadence_days BETWEEN 1 AND 3650),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('01880caf-20c2-4be9-a5e8-90eef7fe5fdf', 'relationship_tier', 'a', 'A', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('1edbaea8-dc18-4e87-80bf-5659c80a153d', 'relationship_tier', 'b', 'B', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('2acf8c3a-5ed0-4c83-8ef3-ce3b1e6299c2', 'relationship_tier', 'c', 'C', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z');

INSERT INTO relationship_tier_cadences (id, tier, cadence_days, created_at, updated_at) VALUES
  ('d6739750-bb4e-4210-9555-8827a5592ad7', 'a', 30, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('00f2f650-b9a9-4107-8d45-0d0b837436c8', 'b', 90, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('086fc6b9-30f7-4c3d-a032-a400170cd277', 'c', 180, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z');

-- The relationship team: people who serve a company beside its relationship manager, each in a role
-- from the admin list `team_role`. Companies are one shared directory, so a team row is directory
-- data: it grants no sight into any team's deals or loans.
CREATE TABLE company_team (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL,
  since_on TEXT,
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (company_id, user_id, role)
);

CREATE INDEX company_team_user ON company_team (user_id);

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('aa0db07b-d38d-4186-a271-5eb746614d31', 'team_role', 'secondary_banker', 'Secondary banker', 0, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('b1fa8b1a-5317-463e-bbb8-6ec02ab2cf02', 'team_role', 'treasury_officer', 'Treasury management officer', 1, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('d1ad19d3-034d-44e5-b382-a5ae0f3bf341', 'team_role', 'credit_analyst', 'Credit analyst', 2, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'),
  ('b8bb83b9-3a43-4c22-b2b4-5919e0b970a6', 'team_role', 'branch_contact', 'Branch contact', 3, 0, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z');

-- Product holdings: an admin maps a kept Tableau column to a product family. A company holds the
-- family when a mapped column has a value other than empty or zero, or when it has a booked loan
-- whose product is in the family. Keyed by feed and column key, which survive a feed's re-save
-- (its `tableau_columns` rows are rebuilt); a mapping whose column is no longer kept changes nothing.
CREATE TABLE holding_columns (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES tableau_feeds (id),
  column_key TEXT NOT NULL,
  family TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (feed_id, column_key)
);
