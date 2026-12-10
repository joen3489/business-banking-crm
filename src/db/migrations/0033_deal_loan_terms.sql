-- Loan terms and the next step on a deal, so a banker can leave the spreadsheet. Rates in basis
-- points (0 to 30 percent), terms in months, the next step's date as an ISO date. The columns are
-- part of the deal row and its version.
ALTER TABLE deals ADD COLUMN rate_bps INTEGER CHECK (rate_bps IS NULL OR rate_bps BETWEEN 0 AND 3000);
ALTER TABLE deals ADD COLUMN term_months INTEGER CHECK (term_months IS NULL OR term_months BETWEEN 1 AND 480);
ALTER TABLE deals ADD COLUMN amortization_months INTEGER CHECK (amortization_months IS NULL OR amortization_months BETWEEN 1 AND 480);
ALTER TABLE deals ADD COLUMN purpose TEXT;
ALTER TABLE deals ADD COLUMN collateral TEXT;
ALTER TABLE deals ADD COLUMN property_address TEXT;
ALTER TABLE deals ADD COLUMN next_step TEXT;
ALTER TABLE deals ADD COLUMN next_step_on TEXT;

-- A custom field may apply to some products only: comma-separated product keys, null for all.
-- Values of a field that does not apply to a deal's product are kept and hidden.
ALTER TABLE custom_fields ADD COLUMN products TEXT;
