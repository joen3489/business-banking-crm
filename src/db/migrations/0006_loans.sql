-- Booked loans, as the loan system knows them. Credit decisions stay in the loan system.
-- A deal may book several loans (a term loan and a line).
CREATE TABLE loans (
  id TEXT PRIMARY KEY,
  borrower_company_id TEXT NOT NULL REFERENCES companies (id),
  deal_id TEXT REFERENCES deals (id),
  loan_number TEXT UNIQUE,
  product TEXT NOT NULL,
  original_amount_cents INTEGER NOT NULL CHECK (original_amount_cents >= 0),
  current_balance_cents INTEGER CHECK (current_balance_cents IS NULL OR current_balance_cents >= 0),
  balance_as_of TEXT,
  rate_bps INTEGER CHECK (rate_bps IS NULL OR rate_bps BETWEEN 0 AND 100000),
  rate_type TEXT CHECK (rate_type IS NULL OR rate_type IN ('fixed', 'variable')),
  rate_index TEXT,
  margin_bps INTEGER,
  originated_on TEXT,
  maturity_on TEXT,
  payment_frequency TEXT,
  collateral TEXT,
  sba_guaranty_bps INTEGER CHECK (sba_guaranty_bps IS NULL OR sba_guaranty_bps BETWEEN 0 AND 10000),
  status TEXT NOT NULL CHECK (status IN ('pending', 'booked', 'paid_off', 'charged_off')),
  closed_on TEXT,
  officer_id TEXT REFERENCES users (id),
  next_review_on TEXT,
  notes TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status IN ('paid_off', 'charged_off')) = (closed_on IS NOT NULL)),
  CHECK (maturity_on IS NULL OR originated_on IS NULL OR maturity_on >= originated_on)
);

CREATE INDEX loans_borrower ON loans (borrower_company_id);
CREATE INDEX loans_deal ON loans (deal_id);
CREATE INDEX loans_maturity ON loans (maturity_on) WHERE closed_on IS NULL;
CREATE INDEX loans_review ON loans (next_review_on) WHERE closed_on IS NULL;
CREATE INDEX loans_officer ON loans (officer_id);

CREATE TABLE loan_guarantors (
  id TEXT PRIMARY KEY,
  loan_id TEXT NOT NULL REFERENCES loans (id),
  contact_id TEXT REFERENCES contacts (id),
  company_id TEXT REFERENCES companies (id),
  guarantee TEXT NOT NULL CHECK (guarantee IN ('unlimited', 'limited')),
  limit_cents INTEGER CHECK (limit_cents IS NULL OR limit_cents >= 0),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((contact_id IS NOT NULL) + (company_id IS NOT NULL) = 1),
  CHECK ((guarantee = 'limited') = (limit_cents IS NOT NULL))
);

CREATE UNIQUE INDEX loan_guarantors_contact ON loan_guarantors (loan_id, contact_id)
  WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX loan_guarantors_company ON loan_guarantors (loan_id, company_id)
  WHERE company_id IS NOT NULL;
