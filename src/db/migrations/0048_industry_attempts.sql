-- Every attempt at an industry's content, whatever came of it. The weekly runner asks this table,
-- not the content table, so a code that has no match or keeps failing is not tried again every
-- hour: it waits a week, or a day after an error. It holds no vendor text.
CREATE TABLE industry_attempts (
  naics TEXT PRIMARY KEY CHECK (naics GLOB '[0-9][0-9]*' AND length(naics) <= 6),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'no_match', 'error', 'rate_limited')),
  attempted_at TEXT NOT NULL
);
