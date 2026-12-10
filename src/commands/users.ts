import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ROLES, SIGN_IN_ACTOR } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { branchArchiveCommands } from './branches.ts';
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
import type { AuditEntry } from './gateway.ts';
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
    try {
      return writeSignIn(db, existing, input.entraOid, values, now);
    } catch (error) {
      if (error instanceof AppError && error.status === 409) {
        throw new AppError(409, EMAIL_LINKED_MESSAGE, 'email_in_use');
      }
      throw error;
    }
  },
});

export const EMAIL_LINKED_MESSAGE =
  'This email is already linked to another Microsoft account; ask an admin.';

function writeSignIn(
  db: DatabaseSync,
  existing: UserRow | undefined,
  entraOid: string,
  values: Record<string, string>,
  now: string,
) {
  if (!existing) {
    const id = insertRow(db, 'users', now, { ...values, entra_oid: entraOid, status: 'active' });
    return reload(db, 'users', 'user', id, null);
  }
  const bind: Record<string, string> = existing.entra_oid ? {} : { entra_oid: entraOid };
  updateRow(db, 'users', existing.id, now, { ...values, ...bind });
  return reload(db, 'users', 'user', existing.id, existing);
}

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

/** A disabled user's mailbox stops syncing: the connection is paused and its secrets are deleted. */
function pauseMailFor(db: DatabaseSync, userId: string, now: string): AuditEntry[] {
  const before = db.prepare('SELECT * FROM mail_connections WHERE user_id = ?').get(userId) as
    Row | undefined;
  if (!before) {
    return [];
  }
  const connectionId = before.id;
  db.prepare('DELETE FROM mail_tokens WHERE connection_id = ?').run(connectionId);
  db.prepare('DELETE FROM mail_cursors WHERE connection_id = ?').run(connectionId);
  if ((before as Row & { status: string }).status === 'disconnected') {
    return [];
  }
  updateRow(db, 'mail_connections', connectionId, now, {
    status: 'paused',
    paused_reason: 'User disabled',
    lease_until: null,
  });
  const {
    before: was,
    after,
    recordType,
    recordId,
  } = reload(db, 'mail_connections', 'mail_connection', connectionId, before);
  return [{ recordType, recordId, before: was, after }];
}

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
    const related = pauseMailFor(db, input.id, now);
    return { ...reload(db, 'users', 'user', input.id, before), related };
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
  ...branchArchiveCommands,
  'user.signIn': userSignIn,
  'user.setBranch': userSetBranch,
  'user.disable': userDisable,
  'user.enable': userEnable,
};
