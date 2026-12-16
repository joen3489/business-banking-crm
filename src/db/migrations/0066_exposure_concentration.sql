-- Participations: a loan the credit union sold part of to other lenders, or bought part of from a
-- lead lender. The loan's amounts stay the whole loan; total exposure and the concentration report
-- count only the credit union's share. Both columns are set together or not at all (loan.update).
ALTER TABLE loans ADD COLUMN participation TEXT
  CHECK (participation IS NULL OR participation IN ('sold', 'bought'));
ALTER TABLE loans ADD COLUMN participation_share_bps INTEGER
  CHECK (participation_share_bps IS NULL OR participation_share_bps BETWEEN 1 AND 9999);

-- What secures a loan or a lending deal, from the admin choice list "Collateral types". The free
-- text `collateral` column stays as the description.
ALTER TABLE loans ADD COLUMN collateral_type TEXT;
ALTER TABLE deals ADD COLUMN collateral_type TEXT;

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b01', 'collateral_type', 'real_estate_owner', 'Real estate, owner-occupied', 0, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b02', 'collateral_type', 'real_estate_investment', 'Real estate, investment', 1, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b03', 'collateral_type', 'equipment', 'Equipment', 2, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b04', 'collateral_type', 'receivables_inventory', 'Receivables and inventory', 3, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b05', 'collateral_type', 'vehicles', 'Vehicles', 4, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b06', 'collateral_type', 'cash_securities', 'Cash and securities', 5, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b07', 'collateral_type', 'blanket_lien', 'Blanket lien on business assets', 6, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b08', 'collateral_type', 'unsecured', 'Unsecured', 7, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('6a1f0c3e-2b7d-4e59-8c1a-0d3e5f7a9b09', 'collateral_type', 'other', 'Other', 8, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');

-- Fill the type now for records already on file, from the words of their collateral description and,
-- for real estate, from the product. A description that matches nothing stays without a type.
CREATE TEMP TABLE collateral_guess (pattern TEXT NOT NULL, type TEXT NOT NULL, rank INTEGER NOT NULL);
INSERT INTO collateral_guess (pattern, type, rank) VALUES
  ('%unsecured%', 'unsecured', 0),
  ('%blanket%', 'blanket_lien', 1),
  ('%receivable%', 'receivables_inventory', 2),
  ('%inventory%', 'receivables_inventory', 2),
  ('%equipment%', 'equipment', 3),
  ('%vehicle%', 'vehicles', 4),
  ('%truck%', 'vehicles', 4),
  ('%fleet%', 'vehicles', 4),
  ('%certificate of deposit%', 'cash_securities', 5),
  ('%cash collateral%', 'cash_securities', 5);

UPDATE loans SET collateral_type = COALESCE(
  (SELECT g.type FROM collateral_guess g WHERE lower(loans.collateral) LIKE g.pattern ORDER BY g.rank LIMIT 1),
  CASE product
    WHEN 'commercial_real_estate' THEN 'real_estate_owner'
    WHEN 'sba_504' THEN 'real_estate_owner'
    WHEN 'investment_real_estate' THEN 'real_estate_investment'
  END)
WHERE collateral_type IS NULL;

UPDATE deals SET collateral_type = COALESCE(
  (SELECT g.type FROM collateral_guess g WHERE lower(deals.collateral) LIKE g.pattern ORDER BY g.rank LIMIT 1),
  CASE product
    WHEN 'commercial_real_estate' THEN 'real_estate_owner'
    WHEN 'sba_504' THEN 'real_estate_owner'
    WHEN 'investment_real_estate' THEN 'real_estate_investment'
  END)
WHERE collateral_type IS NULL;

DROP TABLE collateral_guess;

-- Board concentration limits an admin sets per row of the concentration report: a product family, a
-- NAICS sector (two digits, "31-33" for manufacturing) or a collateral type. An empty limit is kept
-- as NULL so its history stays in the audit log.
CREATE TABLE concentration_limits (
  id TEXT PRIMARY KEY,
  dimension TEXT NOT NULL CHECK (dimension IN ('family', 'industry', 'collateral')),
  group_key TEXT NOT NULL CHECK (length(group_key) > 0),
  limit_cents INTEGER CHECK (limit_cents IS NULL OR limit_cents > 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (dimension, group_key)
);
