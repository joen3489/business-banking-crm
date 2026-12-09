-- Pipelines and stages are data. A stage is open, won or lost; deals sit on a stage of their own
-- pipeline (composite foreign key). Status, closed_on and lost_reason are written only by the
-- stage command, together.
CREATE TABLE pipelines (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (length(name) > 0),
  position INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE pipeline_stages (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL REFERENCES pipelines (id),
  key TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('open', 'won', 'lost')),
  default_probability_bps INTEGER NOT NULL CHECK (default_probability_bps BETWEEN 0 AND 10000),
  -- The concept's stage this stage receives (`new`, `meeting_booked`); only concept stages move
  -- on intake.
  concept_key TEXT,
  -- The first stage and every won or lost stage are locked: they cannot be archived or change kind.
  built_in INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (pipeline_id, key),
  UNIQUE (pipeline_id, id)
);

CREATE UNIQUE INDEX pipeline_stages_concept ON pipeline_stages (pipeline_id, concept_key)
  WHERE concept_key IS NOT NULL;

CREATE TABLE deals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  company_id TEXT NOT NULL REFERENCES companies (id),
  pipeline_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
  product TEXT NOT NULL,
  requested_amount_cents INTEGER CHECK (requested_amount_cents IS NULL OR requested_amount_cents >= 0),
  -- The current expected amount; starts as the requested amount.
  amount_cents INTEGER CHECK (amount_cents IS NULL OR amount_cents >= 0),
  closed_amount_cents INTEGER CHECK (closed_amount_cents IS NULL OR closed_amount_cents >= 0),
  probability_bps INTEGER NOT NULL CHECK (probability_bps BETWEEN 0 AND 10000),
  expected_close_on TEXT,
  closed_on TEXT,
  stage_entered_at TEXT NOT NULL,
  lost_reason TEXT,
  lost_detail TEXT,
  owner_id TEXT REFERENCES users (id),
  primary_contact_id TEXT REFERENCES contacts (id),
  referral_source_id TEXT REFERENCES referral_sources (id),
  referred_on TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('manual', 'concept', 'import')),
  concept_case_id TEXT UNIQUE,
  concept_updated_at TEXT,
  concept_room_url TEXT,
  concept_memo_url TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (pipeline_id, stage_id) REFERENCES pipeline_stages (pipeline_id, id),
  CHECK ((status = 'open') = (closed_on IS NULL)),
  CHECK ((status = 'lost') = (lost_reason IS NOT NULL)),
  CHECK ((origin = 'concept') = (concept_case_id IS NOT NULL))
);

CREATE INDEX deals_stage ON deals (pipeline_id, stage_id);
CREATE INDEX deals_owner ON deals (owner_id, status);
CREATE INDEX deals_company ON deals (company_id);
CREATE INDEX deals_referral ON deals (referral_source_id);
CREATE INDEX deals_close ON deals (expected_close_on) WHERE status = 'open';
CREATE INDEX deals_closed ON deals (closed_on) WHERE status <> 'open';

-- A contact's roles in a deal; a contact may hold several. The primary contact is on the deal.
CREATE TABLE deal_contacts (
  deal_id TEXT NOT NULL REFERENCES deals (id),
  contact_id TEXT NOT NULL REFERENCES contacts (id),
  role TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (deal_id, contact_id, role)
);

CREATE INDEX deal_contacts_contact ON deal_contacts (contact_id);

-- Append-only history for velocity, owner and amount reports. Each row snapshots the deal after
-- the change. `human` is 0 for system actors (concept intake, imports).
CREATE TABLE deal_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id TEXT NOT NULL REFERENCES deals (id),
  kind TEXT NOT NULL CHECK (kind IN ('created', 'stage', 'owner', 'amount', 'reopened')),
  from_stage_id TEXT REFERENCES pipeline_stages (id),
  to_stage_id TEXT REFERENCES pipeline_stages (id),
  status TEXT NOT NULL CHECK (status IN ('open', 'won', 'lost')),
  amount_cents INTEGER,
  owner_id TEXT,
  actor_id TEXT NOT NULL,
  human INTEGER NOT NULL CHECK (human IN (0, 1)),
  at TEXT NOT NULL
);

CREATE INDEX deal_events_deal ON deal_events (deal_id, at);
CREATE INDEX deal_events_at ON deal_events (at);

CREATE TRIGGER deal_events_no_update BEFORE UPDATE ON deal_events
BEGIN
  SELECT RAISE(ABORT, 'deal_events is append-only');
END;

CREATE TRIGGER deal_events_no_delete BEFORE DELETE ON deal_events
BEGIN
  SELECT RAISE(ABORT, 'deal_events is append-only');
END;

-- Seeded pipelines. Probabilities in basis points.
INSERT INTO pipelines (id, key, name, position, created_at, updated_at) VALUES ('21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'commercial', 'Commercial lending', 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipelines (id, key, name, position, created_at, updated_at) VALUES ('e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'sba', 'SBA lending', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipelines (id, key, name, position, created_at, updated_at) VALUES ('9181af3e-bb87-4362-b36b-45fa10db2b07', 'deposits', 'Deposits and treasury', 2, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('d309150b-b844-4f1b-8aef-4aeb06da93af', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'lead', 'Lead', 0, 'open', 1000, 'new', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('a90afb34-bc98-4adc-88fb-6dd534735723', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'discovery', 'Discovery', 1, 'open', 2000, 'meeting_booked', 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('a623ae4f-8e19-46c6-aed7-4ec39c7271b7', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'application', 'Application', 2, 'open', 4000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('fc2771e2-2315-43d2-adb9-aa2bb7ffd4a3', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'underwriting', 'Underwriting', 3, 'open', 6000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('9a610ecb-98d0-43e7-8fcf-3babfad4dc09', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'approved', 'Approved', 4, 'open', 8000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('85437459-3834-42c4-a60b-e2649fa991f1', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'closing', 'Closing', 5, 'open', 9000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('ca0173e4-50a5-49a4-9466-1fabd62fef96', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'booked', 'Booked', 6, 'won', 10000, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('9902ce38-b874-4511-8e37-a6d8300ae0b1', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', 'lost', 'Lost', 7, 'lost', 0, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('2320a9c9-ae34-4ec6-b389-76179008a16d', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'lead', 'Lead', 0, 'open', 1000, 'new', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('27906265-6b68-4557-83f4-548829f4bb77', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'prequalification', 'Pre-qualification', 1, 'open', 2000, 'meeting_booked', 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('5d8d8d79-7637-4f2a-b867-524f2b1691ce', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'application', 'Application', 2, 'open', 4000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('7f4f5977-5f62-48c9-a2b8-6e4e3eafd21f', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'underwriting', 'Underwriting', 3, 'open', 6000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('bc11d3f8-6cfe-4b16-aaf7-a1eb984d712d', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'credit_approval', 'Credit approval', 4, 'open', 8000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('529b8bb2-66e5-4a8a-bc0a-83a5d2a2eef3', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'closing', 'Closing', 5, 'open', 9000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('5013918c-22c6-480c-9b11-bee1e8b85b7b', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'funded', 'Funded', 6, 'won', 10000, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('b898f1a3-9f08-4516-b054-aa24a6839240', 'e5ed9f14-cb4b-4345-bb35-4117ee68b9a4', 'lost', 'Lost', 7, 'lost', 0, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('67164655-f01f-4ced-aacb-389a8577f5f0', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'lead', 'Lead', 0, 'open', 1000, 'new', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('7984f4f0-1a05-4e13-bb03-483b19627366', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'discovery', 'Discovery', 1, 'open', 2500, 'meeting_booked', 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('ecc8318a-bc98-40a2-8796-1fecbe1a91b2', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'proposal', 'Proposal', 2, 'open', 5000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('8f726af2-d5d8-412b-9355-aa66ec049ae6', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'onboarding', 'Onboarding', 3, 'open', 8000, NULL, 0, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('bc9187c2-6173-4eff-a807-f4aa99efcec3', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'opened', 'Opened', 4, 'won', 10000, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
INSERT INTO pipeline_stages (id, pipeline_id, key, name, position, kind, default_probability_bps, concept_key, built_in, created_at, updated_at)
VALUES ('3c1c2a0e-5d1f-4c55-9b0a-6f2b8f2e9d41', '9181af3e-bb87-4362-b36b-45fa10db2b07', 'lost', 'Lost', 5, 'lost', 0, NULL, 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
