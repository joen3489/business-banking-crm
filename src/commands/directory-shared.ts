import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { findRow, MANAGERS } from './shared.ts';

/** An optional input that reads as null when absent, so forms and API calls agree. */
export function nullable<Schema extends z.ZodType>(schema: Schema) {
  return schema.nullish().transform((value) => value ?? null);
}

/** Refuses with 400 when a record a command links to does not exist. */
export function assertExists(
  db: DatabaseSync,
  table: string,
  id: string | null,
  label: string,
): void {
  if (id !== null && !findRow(db, table, id)) {
    throw new AppError(400, `Choose a ${label} that exists`);
  }
}

/** Managers assign anyone; a banker may only take a record that has no owner for themselves. */
export function assertMayAssign(actor: Actor, current: string | null, ownerId: string | null) {
  const isManager = (MANAGERS as readonly string[]).includes(actor.role);
  if (!isManager && !(current === null && ownerId === actor.id)) {
    throw new AppError(
      403,
      'Only a manager can reassign an owner. You can take a record that has no owner.',
    );
  }
}

export function assertActiveUser(db: DatabaseSync, id: string | null): void {
  const user = id === null ? null : findRow<{ status: string }>(db, 'users', id);
  if (id !== null && (!user || user.status === 'disabled')) {
    throw new AppError(400, 'Choose an owner who has an active account');
  }
}
