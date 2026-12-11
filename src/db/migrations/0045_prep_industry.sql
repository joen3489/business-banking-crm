-- Meeting prep: the Tableau column an admin marks as "deposits", Vertical IQ's industry content per
-- NAICS code, and a lookup log that may name no company (an industry lookup sends a NAICS code only).
ALTER TABLE tableau_columns ADD COLUMN is_deposits INTEGER NOT NULL DEFAULT 0
  CHECK (is_deposits IN (0, 1));

CREATE UNIQUE INDEX tableau_columns_deposits ON tableau_columns (feed_id) WHERE is_deposits = 1;

-- What Vertical IQ says about one industry. It holds no client data, so it is not per company.
-- The earlier version lives on in its source record until retention removes it.
CREATE TABLE industry_profiles (
  naics TEXT PRIMARY KEY CHECK (naics GLOB '[0-9][0-9]*' AND length(naics) <= 6),
  provider TEXT NOT NULL DEFAULT 'viq' CHECK (provider = 'viq'),
  outlook TEXT CHECK (outlook IS NULL OR outlook IN ('growing', 'stable', 'declining')),
  title TEXT NOT NULL DEFAULT '',
  profile_ref TEXT NOT NULL DEFAULT '',
  talking_points TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(talking_points)),
  fetched_at TEXT NOT NULL,
  source_record_id TEXT NOT NULL REFERENCES source_records (id),
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX industry_profiles_fetched ON industry_profiles (fetched_at);

-- enrichment_lookups again, with the company optional for an industry lookup. SQLite cannot drop a
-- NOT NULL in place: copy the rows, drop the old table, rename, recreate the index and triggers.
CREATE TABLE enrichment_lookups_new (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('apollo', 'relpro', 'viq')),
  company_id TEXT REFERENCES companies (id),
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  sent_json TEXT NOT NULL CHECK (json_valid(sent_json)),
  outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'ok', 'no_match', 'error', 'rate_limited', 'skipped')),
  message TEXT NOT NULL DEFAULT '',
  error_code TEXT,
  units INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
  units_reserved INTEGER NOT NULL DEFAULT 0 CHECK (units_reserved >= 0),
  retry_after_at TEXT,
  batch_id TEXT REFERENCES import_batches (id),
  CHECK (company_id IS NOT NULL OR provider = 'viq')
);

INSERT INTO enrichment_lookups_new
SELECT id, provider, company_id, started_by, started_at, finished_at, sent_json, outcome, message,
  error_code, units, units_reserved, retry_after_at, batch_id
FROM enrichment_lookups;

DROP TABLE enrichment_lookups;
ALTER TABLE enrichment_lookups_new RENAME TO enrichment_lookups;

CREATE INDEX enrichment_lookups_company ON enrichment_lookups (company_id, started_at);
CREATE INDEX enrichment_lookups_recent ON enrichment_lookups (started_at);

-- As in 0044: a finished row may let go of its import batch, and of nothing else.
CREATE TRIGGER enrichment_lookups_finished_stays BEFORE UPDATE ON enrichment_lookups
WHEN OLD.outcome <> 'pending' AND NOT (
  OLD.batch_id IS NOT NULL AND NEW.batch_id IS NULL
  AND NEW.id = OLD.id AND NEW.provider = OLD.provider AND NEW.company_id IS OLD.company_id
  AND NEW.started_by = OLD.started_by AND NEW.started_at = OLD.started_at
  AND NEW.finished_at IS OLD.finished_at AND NEW.sent_json = OLD.sent_json
  AND NEW.outcome = OLD.outcome AND NEW.message = OLD.message
  AND NEW.error_code IS OLD.error_code AND NEW.units = OLD.units
  AND NEW.units_reserved = OLD.units_reserved AND NEW.retry_after_at IS OLD.retry_after_at
)
BEGIN
  SELECT RAISE(ABORT, 'a finished lookup cannot change');
END;

CREATE TRIGGER enrichment_lookups_no_delete BEFORE DELETE ON enrichment_lookups
BEGIN
  SELECT RAISE(ABORT, 'enrichment_lookups is append-only');
END;
