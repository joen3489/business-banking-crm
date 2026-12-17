import type { DatabaseSync } from 'node:sqlite';
import { unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';

/**
 * A company's relationship team: people who serve it beside its relationship manager, each in a
 * role (`team_role`). It is directory data: it grants no sight of any deal or loan. A member whose
 * home team the viewer cannot see is left out, as in every people picker, so a walled team's people
 * are never named through a team.
 */
export type TeamMember = {
  id: string;
  user_id: string;
  display_name: string;
  role: string;
  since_on: string | null;
  version: number;
  unit_id: string;
};

export function teamOf(db: DatabaseSync, sight: Sight, companyId: string): TeamMember[] {
  const rows = db
    .prepare(
      `SELECT t.id, t.user_id, u.display_name, t.role, t.since_on, t.version, u.unit_id
       FROM company_team t JOIN users u ON u.id = t.user_id
       WHERE t.company_id = ?
       ORDER BY t.role, u.display_name COLLATE NOCASE, t.id`,
    )
    .all(companyId) as TeamMember[];
  return rows.filter((row) => row.user_id === sight.userId || unitVisible(sight, row.unit_id));
}

/** A condition on companies aliased `alias`: the user is on the company's relationship team. */
export function onTeamSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM company_team ct WHERE ct.company_id = ${alias}.id AND ct.user_id = ?)`;
}
