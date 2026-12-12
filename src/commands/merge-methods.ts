import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import type { Moved } from './merge-moves.ts';

const MOVED = 'contact_methods.contact_id';
const DEMOTED = 'contact_methods.demoted';

type Method = { id: string; kind: string; value_normalized: string; is_primary: number };

/**
 * Emails and phones are unioned: a value the survivor already has stays on the loser, the rest move.
 * A moved primary stops being primary when the survivor already has one of that kind.
 */
export function moveContactMethods(db: DatabaseSync, ids: { from: string; to: string }): Moved {
  const methods = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} id, kind, value_normalized, is_primary FROM contact_methods WHERE contact_id = ?`,
    )
    .all(ids.from) as Method[];
  const hasPrimary = db.prepare(
    `SELECT ${SIGHT_CHECKED} 1 FROM contact_methods WHERE contact_id = ? AND kind = ? AND is_primary = 1`,
  );
  const same = db.prepare(
    `SELECT ${SIGHT_CHECKED} 1 FROM contact_methods WHERE contact_id = ? AND kind = ? AND value_normalized = ?`,
  );
  const move = db.prepare(
    `UPDATE ${SIGHT_CHECKED} contact_methods SET contact_id = ?, is_primary = ? WHERE id = ?`,
  );
  const moved: string[] = [];
  const demoted: string[] = [];
  for (const method of methods) {
    if (same.get(ids.to, method.kind, method.value_normalized)) {
      continue;
    }
    const demote = method.is_primary === 1 && hasPrimary.get(ids.to, method.kind) !== undefined;
    move.run(ids.to, demote ? 0 : method.is_primary, method.id);
    moved.push(method.id);
    if (demote) {
      demoted.push(method.id);
    }
  }
  return { [MOVED]: moved, [DEMOTED]: demoted };
}

/** Undo: a primary that was demoted when it moved becomes primary again on the loser. */
export function undoContactMethods(db: DatabaseSync, moved: Moved): void {
  const demote = db.prepare(
    `UPDATE ${SIGHT_CHECKED} contact_methods SET is_primary = 1 WHERE id = ?`,
  );
  for (const id of moved[DEMOTED] ?? []) {
    demote.run(String(id));
  }
}
