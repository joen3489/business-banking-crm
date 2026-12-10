-- Indexes only, for the queries that scan today: contact-to-deal lookups on timelines, the name
-- ordering of the company and contact lists, the Created and Done task tabs, the activity report's
-- deals-created count and the daily receipt prune.
CREATE INDEX deals_primary_contact ON deals (primary_contact_id) WHERE primary_contact_id IS NOT NULL;
CREATE INDEX companies_list_order ON companies (legal_name COLLATE NOCASE, id);
CREATE INDEX contacts_list_order ON contacts (display_name COLLATE NOCASE, id);
CREATE INDEX tasks_creator ON tasks (created_by, status);
CREATE INDEX tasks_completed ON tasks (status, completed_at);
CREATE INDEX deals_creator ON deals (created_by, created_at);
CREATE INDEX receipts_created ON receipts (created_at);
