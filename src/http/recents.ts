import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';

export const RECENT_LIMIT = 10;
const OWN_LIMIT = 40;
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

function ownNames(db: DatabaseSync, sql: string, actor: Actor): string[] {
  return (db.prepare(`${sql} LIMIT ${OWN_LIMIT}`).all(actor.id) as { name: string }[]).map(
    (row) => row.name,
  );
}

/**
 * What the search box offers as you type: the records you changed last, then your own companies,
 * contacts and open deals. Deals go through the viewer's sight like every other read of a deal.
 */
export function searchSuggestions(db: DatabaseSync, actor: Actor): string[] {
  const sight = sightOf(db, actor);
  const own = [
    `SELECT legal_name AS name FROM companies WHERE owner_id = ? AND archived_at IS NULL
     ORDER BY legal_name COLLATE NOCASE`,
    `SELECT display_name AS name FROM contacts WHERE owner_id = ? AND archived_at IS NULL
     ORDER BY display_name COLLATE NOCASE`,
    `SELECT d.name AS name FROM deals d
     WHERE d.owner_id = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}
     ORDER BY d.name COLLATE NOCASE`,
  ].flatMap((sql) => ownNames(db, sql, actor));
  return [...new Set([...recentRecordNames(db, actor), ...own])];
}
