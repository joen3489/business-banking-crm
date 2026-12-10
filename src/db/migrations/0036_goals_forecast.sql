-- Goals, the forecast category on a deal, and weekly snapshots of open deals.

-- A target for a banker or a team over a month or quarter. `unit_id` is the owner's team, stamped
-- when the goal is set: the user's home team, or the team itself.
CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units (id),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'unit')),
  owner_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('month', 'quarter')),
  period_start TEXT NOT NULL CHECK (period_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-01'),
  metric TEXT NOT NULL CHECK (metric IN
    ('booked_amount', 'deals_won', 'calls', 'meetings', 'new_pipeline_amount')),
  product TEXT,
  -- Integer cents for the amount metrics, a count for the others.
  target INTEGER NOT NULL CHECK (target >= 0),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX goals_one_target
  ON goals (owner_type, owner_id, period, period_start, metric, COALESCE(product, ''));
CREATE INDEX goals_unit ON goals (unit_id, period_start);

-- pipeline | best_case | commit | omitted. A won deal counts as closed whatever its category.
ALTER TABLE deals ADD COLUMN forecast_category TEXT NOT NULL DEFAULT 'pipeline'
  CHECK (forecast_category IN ('pipeline', 'best_case', 'commit', 'omitted'));

-- One row per open deal per week (`week_of` is the Monday). `unit_id` is the deal's team then.
CREATE TABLE deal_snapshots (
  week_of TEXT NOT NULL,
  deal_id TEXT NOT NULL REFERENCES deals (id),
  unit_id TEXT NOT NULL REFERENCES units (id),
  owner_id TEXT REFERENCES users (id),
  stage_id TEXT NOT NULL REFERENCES pipeline_stages (id),
  amount_cents INTEGER,
  probability_bps INTEGER NOT NULL,
  forecast_category TEXT NOT NULL,
  expected_close_on TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (week_of, deal_id)
);
