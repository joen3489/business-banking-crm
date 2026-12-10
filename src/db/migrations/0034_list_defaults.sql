-- Each person's last owner choice on the deals, boards, loans and key dates lists, kept beside the
-- theme in user_preferences. A person who has only saved a list choice has no theme yet, so the
-- theme column may now be empty (the sign-in cookie keeps deciding until they pick one).
-- SQLite's table rebuild: create the new table, copy rows, drop the old one, rename.
CREATE TABLE user_preferences_new (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  theme TEXT CHECK (theme IS NULL OR theme IN ('light', 'dark', 'system')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  list_owners TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(list_owners))
);

INSERT INTO user_preferences_new (user_id, theme, created_at, updated_at, version)
SELECT user_id, theme, created_at, updated_at, version FROM user_preferences;

DROP TABLE user_preferences;
ALTER TABLE user_preferences_new RENAME TO user_preferences;
