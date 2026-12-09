-- Sign-ins in flight: one row per visit to Microsoft, deleted when the callback uses it. Only the
-- hash of `state` is stored, so a database read cannot be replayed against the callback.
CREATE TABLE oidc_logins (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX oidc_logins_expires ON oidc_logins (expires_at);

ALTER TABLE users ADD COLUMN last_sign_in_at TEXT;
