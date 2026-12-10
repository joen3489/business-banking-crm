import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';

/** The active admin an import runs as, found by user id or Entra object id. */
export function findAdmin(db: DatabaseSync, reference: string) {
  const user = db
    .prepare(
      `SELECT id, display_name FROM users
       WHERE (id = ? OR entra_oid = ?) AND role = 'admin' AND status = 'active'`,
    )
    .get(reference, reference) as { id: string; display_name: string } | undefined;
  if (!user) {
    throw new AppError(403, 'The import actor must be an active admin');
  }
  return user;
}
