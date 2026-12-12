import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';

type UserRow = { id: string; display_name: string; role: string; status: string };

/**
 * The active admin an import runs as, found by user id, Entra object id or email address. The error
 * says which part failed: no such user, a user who is not active, or a user who is not an admin.
 */
export function findAdmin(db: DatabaseSync, reference: string) {
  const user = db
    .prepare(
      `SELECT id, display_name, role, status FROM users
       WHERE id = ?1 OR entra_oid = ?1 OR email = lower(trim(?1))`,
    )
    .get(reference) as UserRow | undefined;
  if (!user) {
    throw new AppError(
      403,
      `No user matches "${reference}". Use a user id, an Entra object id or an email address.`,
    );
  }
  if (user.status !== 'active') {
    throw new AppError(403, `${user.display_name} is not an active user (status: ${user.status})`);
  }
  if (user.role !== 'admin') {
    throw new AppError(
      403,
      `${user.display_name} is a ${user.role}, not an admin; the import actor must be an active admin`,
    );
  }
  return user;
}
