-- Ticklers: dated reporting requirements on a loan that a banker collects or confirms (financial
-- statements, insurance certificates). They record that a document was requested and received,
-- never whether a covenant was met. A tickler takes its loan's team through loan_id.
CREATE TABLE loan_ticklers (
  id TEXT PRIMARY KEY,
  loan_id TEXT NOT NULL REFERENCES loans (id),
  kind TEXT NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('once', 'monthly', 'quarterly', 'annual')),
  -- NULL once a one-time tickler has been received.
  next_due_on TEXT,
  last_received_on TEXT,
  note TEXT,
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (next_due_on IS NOT NULL OR last_received_on IS NOT NULL)
);

CREATE INDEX loan_ticklers_loan ON loan_ticklers (loan_id);
CREATE INDEX loan_ticklers_due ON loan_ticklers (next_due_on) WHERE next_due_on IS NOT NULL;

INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a01', 'tickler_kind', 'annual_financials', 'Annual financial statements', 0, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a02', 'tickler_kind', 'interim_financials', 'Interim financial statements', 1, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a03', 'tickler_kind', 'tax_returns', 'Tax returns', 2, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a04', 'tickler_kind', 'insurance', 'Insurance certificate', 3, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a05', 'tickler_kind', 'rent_roll', 'Rent roll', 4, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a06', 'tickler_kind', 'borrowing_base', 'Borrowing base certificate', 5, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a07', 'tickler_kind', 'ucc_continuation', 'UCC continuation', 6, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a08', 'tickler_kind', 'site_visit', 'Site visit', 7, 0, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'),
  ('5d0c55a2-7b0e-4c1e-9a51-2f7c1d6e0a09', 'tickler_kind', 'other', 'Other', 8, 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');

-- The loan a renewal deal renews; set by "Start renewal deal". New money has none.
ALTER TABLE deals ADD COLUMN renews_loan_id TEXT REFERENCES loans (id);

CREATE INDEX deals_renews_loan ON deals (renews_loan_id) WHERE renews_loan_id IS NOT NULL;

-- Renewal deals started before this column existed carry the name "Renewal: Loan <number>" on the
-- loan's own borrower; link those now so maturity lists are right from the first day.
UPDATE deals SET renews_loan_id = (
  SELECT l.id FROM loans l
  WHERE l.borrower_company_id = deals.company_id AND 'Renewal: Loan ' || l.loan_number = deals.name
)
WHERE name LIKE 'Renewal: Loan %';

-- What became of a loan when it was closed out: renewed, paid off, moved to another lender, other.
ALTER TABLE loans ADD COLUMN renewal_outcome TEXT
  CHECK (renewal_outcome IS NULL OR renewal_outcome IN ('renewed', 'paid_off', 'other_lender', 'other'));

-- Loan settings, one row: how far ahead Today warns about maturities with no renewal started.
CREATE TABLE loan_settings (
  id TEXT PRIMARY KEY CHECK (id = 'main'),
  renewal_lookahead_days INTEGER NOT NULL DEFAULT 120
    CHECK (renewal_lookahead_days BETWEEN 30 AND 365),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO loan_settings (id, created_at, updated_at)
VALUES ('main', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
