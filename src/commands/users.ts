import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ROLES, SIGN_IN_ACTOR } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import {
  ADMIN_ONLY,
  findRow,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';
import { versionOf } from './shared.ts';

type UserRow = Row & { status: string; entra_oid: string | null };

const signInSchema = z.strictObject({
  entraOid: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  displayName: z.string().trim().min(1).max(200),
  role: z.enum(ROLES as [string, ...string[]]),
});

/**
 * The `oid` is the identity and is never rebound. A first sign-in may claim a pre-provisioned row
 * with the same email, but only one that has no `oid` yet.
 */
function findSignInUser(db: DatabaseSync, entraOid: string, email: string): UserRow | undefined {
  const byOid = db.prepare('SELECT * FROM users WHERE entra_oid = ?').get(entraOid) as
    UserRow | undefined;
  if (byOid) {
    return byOid;
  }
  return db.prepare('SELECT * FROM users WHERE email = ? AND entra_oid IS NULL').get(email) as
    UserRow | undefined;
}

/** Creates or refreshes the user an Entra sign-in is for. Only the sign-in flow may run it. */
export const userSignIn = defineCommand({
  schema: signInSchema,
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SIGN_IN_ACTOR.id) {
      throw new AppError(403, 'Only the sign-in flow may run user.signIn');
    }
    const existing = findSignInUser(db, input.entraOid, input.email);
    if (existing?.status === 'disabled') {
      throw new AppError(403, 'Your account has been disabled', 'account_disabled');
    }
    const values = {
      email: input.email,
      display_name: input.displayName,
      role: input.role,
      last_sign_in_at: now,
    };
    if (!existing) {
      const id = insertRow(db, 'users', now, {
        ...values,
        entra_oid: input.entraOid,
        status: 'active',
      });
      return reload(db, 'users', 'user', id, null);
    }
    const bind: Record<string, string> = existing.entra_oid ? {} : { entra_oid: input.entraOid };
    updateRow(db, 'users', existing.id, now, { ...values, ...bind });
    return reload(db, 'users', 'user', existing.id, existing);
  },
});

export const userSetBranch = defineCommand({
  schema: z.strictObject({ id: idField, branchId: z.string().min(1).nullable() }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('users'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'users', input.id, 'User');
    const branch = input.branchId
      ? findRow<{ archived: number }>(db, 'branches', input.branchId)
      : null;
    if (input.branchId && (!branch || branch.archived === 1)) {
      throw new AppError(400, 'Choose a branch that exists and is not archived');
    }
    updateRow(db, 'users', input.id, now, { branch_id: input.branchId });
    return reload(db, 'users', 'user', input.id, before);
  },
});

const statusSchema = z.strictObject({ id: idField });

export const userDisable = defineCommand({
  schema: statusSchema,
  roles: ADMIN_ONLY,
  currentVersion: versionOf('users'),
  handler: ({ db, actor, input, now }) => {
    if (input.id === actor.id) {
      throw new AppError(409, 'You cannot disable your own account');
    }
    const before = requireRow<Row>(db, 'users', input.id, 'User');
    updateRow(db, 'users', input.id, now, { status: 'disabled' });
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(input.id);
    return reload(db, 'users', 'user', input.id, before);
  },
});

export const userEnable = defineCommand({
  schema: statusSchema,
  roles: ADMIN_ONLY,
  currentVersion: versionOf('users'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'users', input.id, 'User');
    updateRow(db, 'users', input.id, now, { status: 'active' });
    return reload(db, 'users', 'user', input.id, before);
  },
});

export const userCommands = {
  'user.signIn': userSignIn,
  'user.setBranch': userSetBranch,
  'user.disable': userDisable,
  'user.enable': userEnable,
};
