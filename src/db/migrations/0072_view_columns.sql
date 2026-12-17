-- List columns and team default views. A saved view keeps the columns its list shows (`columns`,
-- comma-separated column keys from src/domain/list-columns.ts; null for the list's usual columns),
-- and a view shared with a team can be that team's default for its list: someone on the team who
-- opens the list with nothing in the address lands on it. One default per list and team.
ALTER TABLE saved_views ADD COLUMN columns TEXT CHECK (columns IS NULL OR length(columns) <= 1000);
ALTER TABLE saved_views ADD COLUMN team_default INTEGER NOT NULL DEFAULT 0
  CHECK (team_default IN (0, 1) AND (team_default = 0 OR shared_unit_id IS NOT NULL));

CREATE UNIQUE INDEX saved_views_team_default ON saved_views (list_name, shared_unit_id)
  WHERE team_default = 1 AND archived_at IS NULL;
