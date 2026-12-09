-- Sync run state: a lease token so only the run that took the lease releases it, a count of
-- consecutive failures for backoff, and the Graph next link a backfill resumes from.
ALTER TABLE mail_connections ADD COLUMN lease_token TEXT;
ALTER TABLE mail_connections ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_cursors ADD COLUMN next_link TEXT;
