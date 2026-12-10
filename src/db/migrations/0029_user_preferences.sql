-- One row per person who has saved a preference. The theme follows the account to any browser;
-- the crm_theme cookie stays as the fallback for the sign-in page and for accounts with no row.
CREATE TABLE user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  theme TEXT NOT NULL CHECK (theme IN ('light', 'dark', 'system')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
