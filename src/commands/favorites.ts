import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { loadDashboard } from '../domain/dashboards.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ALL_STAFF, idField, requireRow } from './shared.ts';

export const FAVORITE_TYPES = ['company', 'contact', 'deal', 'loan', 'dashboard'] as const;
export type FavoriteType = (typeof FAVORITE_TYPES)[number];

const TABLES: Record<FavoriteType, { table: string; label: string }> = {
  company: { table: 'companies', label: 'Company' },
  contact: { table: 'contacts', label: 'Contact' },
  deal: { table: 'deals', label: 'Deal' },
  loan: { table: 'loans', label: 'Loan' },
  dashboard: { table: 'dashboards', label: 'Dashboard' },
};

type FavoriteRow = {
  id: string;
  user_id: string;
  record_type: string;
  record_id: string;
  created_at: string;
};

const schema = z.strictObject({ recordType: z.enum(FAVORITE_TYPES), recordId: idField });

function ownFavorite(db: DatabaseSync, userId: string, type: string, recordId: string) {
  return db
    .prepare('SELECT * FROM favorites WHERE user_id = ? AND record_type = ? AND record_id = ?')
    .get(userId, type, recordId) as FavoriteRow | undefined;
}

/**
 * The record must exist and be in the actor's sight: a hidden deal or loan, or a dashboard not
 * shared with them, is "not found".
 */
function requireRecord(db: DatabaseSync, actor: Actor, type: FavoriteType, recordId: string) {
  if (type === 'dashboard') {
    loadDashboard(db, actor, recordId);
    return;
  }
  const { table, label } = TABLES[type];
  requireRow(db, table, recordId, label);
}

/** Stars a record for the signed-in person only. Starring a starred record changes nothing. */
const add = defineCommand({
  schema,
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now }) => {
    requireRecord(db, actor, input.recordType, input.recordId);
    const existing = ownFavorite(db, actor.id, input.recordType, input.recordId);
    if (!existing) {
      db.prepare(
        `INSERT INTO favorites (id, user_id, record_type, record_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(randomUUID(), actor.id, input.recordType, input.recordId, now);
    }
    const after = ownFavorite(db, actor.id, input.recordType, input.recordId)!;
    return {
      recordType: 'favorite',
      recordId: after.id,
      before: existing ?? null,
      after,
      result: { id: after.id, version: 1, starred: true },
    };
  },
});

/** Takes the star off. Only the person's own star can be removed; there is no one else's to name. */
const remove = defineCommand({
  schema,
  roles: ALL_STAFF,
  handler: ({ db, actor, input }) => {
    const before = ownFavorite(db, actor.id, input.recordType, input.recordId);
    if (!before) {
      throw new AppError(404, 'That record is not starred');
    }
    db.prepare('DELETE FROM favorites WHERE id = ?').run(before.id);
    return {
      recordType: 'favorite',
      recordId: before.id,
      before,
      after: null,
      result: { id: before.id, version: 1, starred: false },
    };
  },
});

export const favoriteCommands: CommandRegistry = {
  'favorite.add': add,
  'favorite.remove': remove,
};
