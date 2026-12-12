import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import type { Moved } from './merge-moves.ts';

const COLUMNS = ['company_a_id', 'company_b_id'] as const;
const DROPPED = 'company_relations.dropped';

type Relation = Record<string, string | number | null> & {
  id: string;
  company_a_id: string;
  company_b_id: string;
};

/**
 * Related-company links follow a merge. A link between the two merged companies would become a
 * company related to itself, so it is dropped (and kept in the merge record for undo). A link the
 * survivor already has to the same company stays on the loser, which is hidden. The rest move.
 */
export function moveCompanyRelations(db: DatabaseSync, ids: { from: string; to: string }): Moved {
  const moved: Moved = { [DROPPED]: [] };
  for (const column of COLUMNS) {
    moved[`company_relations.${column}`] = [];
  }
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} * FROM company_relations
       WHERE company_a_id = ?1 OR company_b_id = ?1`,
    )
    .all(ids.from) as Relation[];
  for (const row of rows) {
    const other = row.company_a_id === ids.from ? row.company_b_id : row.company_a_id;
    if (other === ids.to) {
      moved[DROPPED]?.push(JSON.stringify(row));
      db.prepare(`${SIGHT_CHECKED} DELETE FROM company_relations WHERE id = ?`).run(row.id);
    } else {
      moveOne(db, row, ids, moved);
    }
  }
  return moved;
}

function moveOne(db: DatabaseSync, row: Relation, ids: { from: string; to: string }, moved: Moved) {
  const column = row.company_a_id === ids.from ? 'company_a_id' : 'company_b_id';
  const taken = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM company_relations
       WHERE min(company_a_id, company_b_id) = min(?1, ?2)
         AND max(company_a_id, company_b_id) = max(?1, ?2)`,
    )
    .get(ids.to, column === 'company_a_id' ? row.company_b_id : row.company_a_id);
  if (taken) {
    return;
  }
  db.prepare(`UPDATE ${SIGHT_CHECKED} company_relations SET ${column} = ? WHERE id = ?`).run(
    ids.to,
    row.id,
  );
  moved[`company_relations.${column}`]?.push(row.id);
}

/** Undo: the dropped links come back between the two companies. */
export function undoCompanyRelations(db: DatabaseSync, moved: Moved): void {
  for (const entry of moved[DROPPED] ?? []) {
    const row = JSON.parse(String(entry)) as Relation;
    const columns = Object.keys(row);
    const marks = columns.map(() => '?').join(', ');
    db.prepare(
      `${SIGHT_CHECKED} INSERT INTO company_relations (${columns.join(', ')}) VALUES (${marks})`,
    ).run(...Object.values(row));
  }
}
