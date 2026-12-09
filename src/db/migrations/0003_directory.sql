-- Companies, contacts, how to reach them, a contact's roles at companies, and memberships.
-- Vocabularies (entity type, roles, kinds) are checked in zod (src/domain/vocab.ts), not here,
-- so adding a value needs no table rebuild. CHECKs cover structure only.
CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  legal_name TEXT NOT NULL CHECK (length(legal_name) > 0),
  dba_name TEXT,
  name_normalized TEXT NOT NULL,
  entity_type TEXT,
  naics_code TEXT,
  industry TEXT,
  annual_revenue_cents INTEGER CHECK (annual_revenue_cents IS NULL OR annual_revenue_cents >= 0),
  employee_count INTEGER CHECK (employee_count IS NULL OR employee_count >= 0),
  website TEXT,
  phone TEXT,
  street TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  owner_id TEXT REFERENCES users (id),
  branch_id TEXT REFERENCES branches (id),
  -- Written only by membership commands; equals the derivation from memberships.
  lifecycle TEXT NOT NULL DEFAULT 'prospect'
    CHECK (lifecycle IN ('prospect', 'member', 'former_member')),
  first_referral_source_id TEXT REFERENCES referral_sources (id),
  notes TEXT,
  archived_at TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX companies_name ON companies (name_normalized);
CREATE INDEX companies_owner ON companies (owner_id);
CREATE INDEX companies_lifecycle ON companies (lifecycle);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL CHECK (length(display_name) > 0),
  name_normalized TEXT NOT NULL,
  title TEXT,
  owner_id TEXT REFERENCES users (id),
  lifecycle TEXT NOT NULL DEFAULT 'prospect'
    CHECK (lifecycle IN ('prospect', 'member', 'former_member')),
  notes TEXT,
  archived_at TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX contacts_name ON contacts (name_normalized);
CREATE INDEX contacts_owner ON contacts (owner_id);

-- Emails and phones. value_normalized is the lowercased email or the phone's digits; an email may
-- be on several contacts, and such an address never links automatically.
CREATE TABLE contact_methods (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts (id),
  kind TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  label TEXT,
  value TEXT NOT NULL CHECK (length(value) > 0),
  value_normalized TEXT NOT NULL CHECK (length(value_normalized) > 0),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (contact_id, kind, value_normalized)
);

CREATE INDEX contact_methods_value ON contact_methods (kind, value_normalized);
CREATE UNIQUE INDEX contact_methods_one_primary ON contact_methods (contact_id, kind)
  WHERE is_primary = 1;

CREATE TABLE company_contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies (id),
  contact_id TEXT NOT NULL REFERENCES contacts (id),
  role TEXT NOT NULL,
  ownership_bps INTEGER CHECK (ownership_bps IS NULL OR ownership_bps BETWEEN 0 AND 10000),
  started_on TEXT,
  ended_on TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (ended_on IS NULL OR started_on IS NULL OR ended_on >= started_on)
);

CREATE UNIQUE INDEX company_contacts_current ON company_contacts (company_id, contact_id, role)
  WHERE ended_on IS NULL;
CREATE INDEX company_contacts_contact ON company_contacts (contact_id);

-- A credit union membership of exactly one company or one person. Member numbers are text:
-- leading zeros matter.
CREATE TABLE memberships (
  id TEXT PRIMARY KEY,
  member_number TEXT NOT NULL UNIQUE CHECK (length(member_number) > 0),
  company_id TEXT REFERENCES companies (id),
  contact_id TEXT REFERENCES contacts (id),
  opened_on TEXT NOT NULL,
  closed_on TEXT,
  branch_id TEXT REFERENCES branches (id),
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((company_id IS NOT NULL) + (contact_id IS NOT NULL) = 1),
  CHECK (closed_on IS NULL OR closed_on >= opened_on)
);

CREATE UNIQUE INDEX memberships_open_company ON memberships (company_id)
  WHERE closed_on IS NULL AND company_id IS NOT NULL;
CREATE UNIQUE INDEX memberships_open_contact ON memberships (contact_id)
  WHERE closed_on IS NULL AND contact_id IS NOT NULL;
