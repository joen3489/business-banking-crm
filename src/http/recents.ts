import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';

export const RECENT_LIMIT = 10;
const TABLES: Record<
  string,
  { table: string; column: string; scoped: boolean; archivable: boolean }
> = {
  company: { table: 'companies', column: 'legal_name', scoped: false, archivable: true },
  contact: { table: 'contacts', column: 'display_name', scoped: false, archivable: true },
  deal: { table: 'deals', column: 'name', scoped: true, archivable: false },
  loan: { table: 'loans', column: 'loan_number', scoped: true, archivable: false },
};

type Touch = { record_type: string; record_id: string };

function nameOf(db: DatabaseSync, actor: Actor, touch: Touch): string | null {
  const source = TABLES[touch.record_type];
  if (!source) {
    return null;
  }
  const sight = sightOf(db, actor);
  const live = source.archivable ? ' AND r.archived_at IS NULL' : '';
  const seen = source.scoped ? ` AND ${visibleSql(sight, source.table, 'r')}` : '';
  const row = db
    .prepare(
      `SELECT r.${source.column} AS name FROM ${source.table} r WHERE r.id = ?${live}${seen}`,
    )
    .get(touch.record_id) as { name: string } | undefined;
  return row?.name ?? null;
}

/** The names of the records this person last created or changed, newest first, that they can see. */
export function recentRecordNames(db: DatabaseSync, actor: Actor): string[] {
  const touches = db
    .prepare(
      `SELECT record_type, record_id, max(id) AS last FROM audit_log
       WHERE actor_id = ? AND record_type IN ('company', 'contact', 'deal', 'loan')
       GROUP BY record_type, record_id ORDER BY last DESC LIMIT 40`,
    )
    .all(actor.id) as Touch[];
  const names: string[] = [];
  for (const touch of touches) {
    const name = nameOf(db, actor, touch);
    if (name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names.slice(0, RECENT_LIMIT);
}
