-- Who sends business: a CPA, attorney, broker, existing member, employee, partner lender, the
-- website (Business Banking Concept), an event or a campaign. Optionally tied to a contact,
-- company or user.
CREATE TABLE referral_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  contact_id TEXT REFERENCES contacts (id),
  company_id TEXT REFERENCES companies (id),
  user_id TEXT REFERENCES users (id),
  owner_id TEXT REFERENCES users (id),
  -- Set on sources the system relies on, such as the concept website; unique when set.
  system_key TEXT UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  notes TEXT,
  source_record_id TEXT UNIQUE REFERENCES source_records (id),
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((contact_id IS NOT NULL) + (company_id IS NOT NULL) + (user_id IS NOT NULL) <= 1)
);

CREATE INDEX referral_sources_kind ON referral_sources (kind, active);

INSERT INTO referral_sources (id, kind, name, system_key, created_by, created_at, updated_at)
VALUES ('88028c49-d570-4181-976b-da5790f35e50', 'website', 'Business Banking Concept website',
  'concept_website', 'system:migration', '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
