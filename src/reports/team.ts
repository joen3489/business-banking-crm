import type { DatabaseSync } from 'node:sqlite';
import type { Sight } from '../auth/sight.ts';
import { unitVisible } from '../auth/sight.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The unit and every unit below it (archived ones too, since their work still counts). */
export function teamUnitIds(db: DatabaseSync, teamId: string): string[] {
  if (!UUID.test(teamId)) {
    return [];
  }
  const rows = db
    .prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT id FROM units WHERE id = ?
         UNION SELECT u.id FROM units u JOIN subtree s ON u.parent_id = s.id
       ) SELECT id FROM subtree`,
    )
    .all(teamId) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/**
 * The `team` filter as a parameter-free condition on `<alias>.unit_id`: the chosen unit and its
 * subtree. Empty when no team is chosen. It narrows what the viewer already sees and never widens it.
 */
export function teamClause(db: DatabaseSync, teamId: string | undefined, alias: string): string {
  if (!teamId) {
    return '';
  }
  const ids = teamUnitIds(db, teamId).map((id) => `'${id}'`);
  return ids.length > 0 ? `${alias}.unit_id IN (${ids.join(', ')})` : '0 = 1';
}

/** Teams the viewer can pick: only units they see, so a walled team's name is never offered. */
export function teamOptions(db: DatabaseSync, sight: Sight): Array<readonly [string, string]> {
  const rows = db
    .prepare(
      'SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE, id',
    )
    .all() as Array<{ id: string; name: string }>;
  return rows.filter((row) => unitVisible(sight, row.id)).map((row) => [row.id, row.name] as const);
}
