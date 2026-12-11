-- Business enrichment: what was sent to Apollo, RelPro and Vertical IQ, the latest value each
-- provider gave for a company, and the units used each month. Provider keys are never stored.
ALTER TABLE companies ADD COLUMN website_domain TEXT;
ALTER TABLE companies ADD COLUMN founded_year INTEGER
  CHECK (founded_year IS NULL OR founded_year BETWEEN 1600 AND 2200);

-- One row per outbound lookup. `sent_json` holds the field names and values that left the credit
-- union (business identifiers only). A row is written `pending` before the call and finished after.
CREATE TABLE enrichment_lookups (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('apollo', 'relpro', 'viq')),
  company_id TEXT NOT NULL REFERENCES companies (id),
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
  batch_id TEXT REFERENCES import_batches (id)
);

CREATE INDEX enrichment_lookups_company ON enrichment_lookups (company_id, started_at);
CREATE INDEX enrichment_lookups_recent ON enrichment_lookups (started_at);

-- The log is a record of what left the building: only a pending row may change, and none is deleted.
CREATE TRIGGER enrichment_lookups_finished_stays BEFORE UPDATE ON enrichment_lookups
WHEN OLD.outcome <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'a finished lookup cannot change');
END;

CREATE TRIGGER enrichment_lookups_no_delete BEFORE DELETE ON enrichment_lookups
BEGIN
  SELECT RAISE(ABORT, 'enrichment_lookups is append-only');
END;

-- The latest value per company, provider and field. An earlier value lives on in its source record.
CREATE TABLE company_profile_facts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies (id),
  provider TEXT NOT NULL CHECK (provider IN ('apollo', 'relpro', 'viq')),
  field TEXT NOT NULL CHECK (length(field) > 0),
  value_text TEXT,
  value_cents INTEGER,
  value_int INTEGER,
  fetched_at TEXT NOT NULL,
  source_record_id TEXT NOT NULL REFERENCES source_records (id),
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (company_id, provider, field),
  CHECK ((value_text IS NOT NULL) + (value_cents IS NOT NULL) + (value_int IS NOT NULL) = 1)
);

CREATE INDEX company_profile_facts_fetched ON company_profile_facts (provider, fetched_at);

CREATE TABLE enrichment_usage (
  provider TEXT NOT NULL CHECK (provider IN ('apollo', 'relpro', 'viq')),
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  units INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
  PRIMARY KEY (provider, month)
);

-- Provider data is licensed for a limited time, so the retention sweep may delete the source
-- records of an enrichment lookup (and only those). Every other source record stays append-only.
DROP TRIGGER source_records_no_delete;
CREATE TRIGGER source_records_no_delete BEFORE DELETE ON source_records
WHEN OLD.source_system NOT IN ('enrichment:apollo', 'enrichment:relpro', 'enrichment:viq')
BEGIN
  SELECT RAISE(ABORT, 'source_records is append-only');
END;
