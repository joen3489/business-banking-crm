-- Related companies: a parent, an affiliate, a common owner or another tie between two companies,
-- so a banker sees the whole household. A pair is stored once. `parent_of` has a direction (a is the
-- parent of b); the other kinds have none, and the command keeps them with the lower id first. The
-- unique index ignores order, so the reverse pair cannot be added.
CREATE TABLE company_relations (
  id TEXT PRIMARY KEY,
  company_a_id TEXT NOT NULL REFERENCES companies (id),
  company_b_id TEXT NOT NULL REFERENCES companies (id),
  kind TEXT NOT NULL CHECK (kind IN ('parent_of', 'affiliate', 'common_owner', 'other')),
  note TEXT CHECK (note IS NULL OR length(note) <= 300),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (company_a_id <> company_b_id)
);

CREATE UNIQUE INDEX company_relations_pair
  ON company_relations (min(company_a_id, company_b_id), max(company_a_id, company_b_id));
CREATE INDEX company_relations_a ON company_relations (company_a_id);
CREATE INDEX company_relations_b ON company_relations (company_b_id);
