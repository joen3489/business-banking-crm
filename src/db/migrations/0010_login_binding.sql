-- SHA-256 of the random cookie value that ties a login in flight to the browser that started it.
ALTER TABLE oidc_logins ADD COLUMN browser_hash TEXT;
