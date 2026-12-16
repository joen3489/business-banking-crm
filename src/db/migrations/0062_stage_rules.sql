-- Stage rules. A stage can require fields before a deal enters it (built-in keys such as
-- `expected_close`, or `custom:<custom field id>`), optionally only for some products (product
-- keys, comma separated, as `custom_fields.products`; null means every product). A stage can also
-- say after how many quiet days or days in the stage a deal there is stuck, and carry a line of
-- guidance for the banker.
CREATE TABLE stage_requirements (
  id TEXT PRIMARY KEY,
  stage_id TEXT NOT NULL REFERENCES pipeline_stages (id),
  field TEXT NOT NULL CHECK (length(field) > 0),
  products TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (stage_id, field)
);

ALTER TABLE pipeline_stages ADD COLUMN stuck_after_days INTEGER
  CHECK (stuck_after_days IS NULL OR stuck_after_days BETWEEN 1 AND 365);
ALTER TABLE pipeline_stages ADD COLUMN guidance TEXT
  CHECK (guidance IS NULL OR length(guidance) <= 500);
