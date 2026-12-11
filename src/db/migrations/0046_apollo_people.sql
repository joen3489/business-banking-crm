-- Apollo people and bulk enrichment. A manager's lookup creates contacts for the people Apollo
-- finds, marked "Found by Apollo, not yet met". Such a contact cannot be put in a sequence until a
-- banker marks them met or records a business purpose for contacting them.
ALTER TABLE contacts ADD COLUMN found_by TEXT CHECK (found_by IS NULL OR found_by = 'apollo');
ALTER TABLE contacts ADD COLUMN found_by_user TEXT;
ALTER TABLE contacts ADD COLUMN found_lookup_id TEXT;
ALTER TABLE contacts ADD COLUMN apollo_person_id TEXT;
ALTER TABLE contacts ADD COLUMN linkedin_url TEXT;
ALTER TABLE contacts ADD COLUMN city TEXT;
ALTER TABLE contacts ADD COLUMN state TEXT;
ALTER TABLE contacts ADD COLUMN met_at TEXT;
ALTER TABLE contacts ADD COLUMN met_by TEXT;
ALTER TABLE contacts ADD COLUMN business_purpose TEXT
  CHECK (business_purpose IS NULL OR length(business_purpose) BETWEEN 10 AND 500);
ALTER TABLE contacts ADD COLUMN purpose_by TEXT;
ALTER TABLE contacts ADD COLUMN purpose_at TEXT;

CREATE INDEX contacts_apollo_person ON contacts (apollo_person_id) WHERE apollo_person_id IS NOT NULL;
CREATE INDEX contacts_found_by ON contacts (found_by) WHERE found_by IS NOT NULL;

-- A person Apollo found who is already in the CRM (the same work email or Apollo person id). Nothing
-- is created or merged; this note is for a banker to look at. It is provider data, so retention
-- removes it with the rest.
CREATE TABLE contact_possible_matches (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts (id),
  lookup_id TEXT NOT NULL REFERENCES enrichment_lookups (id),
  company_id TEXT NOT NULL REFERENCES companies (id),
  apollo_person_id TEXT NOT NULL,
  found_name TEXT NOT NULL DEFAULT '',
  found_title TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL CHECK (reason IN ('email', 'apollo_id')),
  created_at TEXT NOT NULL,
  UNIQUE (contact_id, lookup_id, apollo_person_id)
);

CREATE INDEX contact_possible_matches_contact ON contact_possible_matches (contact_id);

-- A bulk run: up to 50 companies looked up one after another in the background. The run's lookups
-- are the ordinary log rows, grouped by `run_id`.
CREATE TABLE enrichment_runs (
  id TEXT PRIMARY KEY,
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'finished', 'stopped')),
  providers TEXT NOT NULL CHECK (json_valid(providers)),
  people INTEGER NOT NULL DEFAULT 0 CHECK (people IN (0, 1)),
  company_ids TEXT NOT NULL CHECK (json_valid(company_ids)),
  message TEXT NOT NULL DEFAULT ''
);

-- The log gains the run it belongs to and whether it is an Apollo people lookup. The trigger is
-- recreated so a finished row still cannot change them.
ALTER TABLE enrichment_lookups ADD COLUMN run_id TEXT REFERENCES enrichment_runs (id);
ALTER TABLE enrichment_lookups ADD COLUMN people INTEGER NOT NULL DEFAULT 0 CHECK (people IN (0, 1));
CREATE INDEX enrichment_lookups_run ON enrichment_lookups (run_id) WHERE run_id IS NOT NULL;

DROP TRIGGER enrichment_lookups_finished_stays;
CREATE TRIGGER enrichment_lookups_finished_stays BEFORE UPDATE ON enrichment_lookups
WHEN OLD.outcome <> 'pending' AND NOT (
  OLD.batch_id IS NOT NULL AND NEW.batch_id IS NULL
  AND NEW.id = OLD.id AND NEW.provider = OLD.provider AND NEW.company_id IS OLD.company_id
  AND NEW.started_by = OLD.started_by AND NEW.started_at = OLD.started_at
  AND NEW.finished_at IS OLD.finished_at AND NEW.sent_json = OLD.sent_json
  AND NEW.outcome = OLD.outcome AND NEW.message = OLD.message
  AND NEW.error_code IS OLD.error_code AND NEW.units = OLD.units
  AND NEW.units_reserved = OLD.units_reserved AND NEW.retry_after_at IS OLD.retry_after_at
  AND NEW.run_id IS OLD.run_id AND NEW.people = OLD.people
)
BEGIN
  SELECT RAISE(ABORT, 'a finished lookup cannot change');
END;
