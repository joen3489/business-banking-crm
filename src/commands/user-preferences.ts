import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import { ALL_STAFF, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type PreferenceRow = {
  user_id: string;
  theme: string | null;
  list_owners: string;
  version: number;
};

/** Saves the signed-in person's own theme. Anyone signed in may; it only ever changes their row. */
export const userSetTheme = defineCommand({
  schema: z.strictObject({ theme: z.enum(['light', 'dark', 'system']) }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'users', actor.id, 'User');
    const before = db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').get(actor.id) as
      PreferenceRow | undefined;
    if (before) {
      db.prepare(
        'UPDATE user_preferences SET theme = ?, version = version + 1, updated_at = ? WHERE user_id = ?',
      ).run(input.theme, now, actor.id);
    } else {
      db.prepare(
        'INSERT INTO user_preferences (user_id, theme, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run(actor.id, input.theme, now, now);
    }
    const after = db
      .prepare('SELECT * FROM user_preferences WHERE user_id = ?')
      .get(actor.id) as PreferenceRow;
    return {
      recordType: 'user_preference',
      recordId: actor.id,
      before: before ?? null,
      after,
      result: { theme: after.theme, version: after.version },
    };
  },
});

export const LIST_NAMES = ['deals', 'boards', 'loans', 'key-dates', 'today'] as const;

/** The person's saved owner choice per list: "mine", a user id, "unassigned", or "" for everyone. */
export function savedListOwners(db: DatabaseSync, userId: string): Record<string, string> {
  const row = db
    .prepare('SELECT list_owners FROM user_preferences WHERE user_id = ?')
    .get(userId) as Pick<PreferenceRow, 'list_owners'> | undefined;
  return row ? (JSON.parse(row.list_owners) as Record<string, string>) : {};
}

/** Remembers which owner the signed-in person last chose on one list. It only changes their row. */
export const userSetListOwner = defineCommand({
  schema: z.strictObject({ list: z.enum(LIST_NAMES), owner: z.string().max(64) }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'users', actor.id, 'User');
    const before = db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').get(actor.id) as
      PreferenceRow | undefined;
    const owners = JSON.stringify({ ...savedListOwners(db, actor.id), [input.list]: input.owner });
    if (before) {
      db.prepare(
        'UPDATE user_preferences SET list_owners = ?, version = version + 1, updated_at = ? WHERE user_id = ?',
      ).run(owners, now, actor.id);
    } else {
      db.prepare(
        'INSERT INTO user_preferences (user_id, list_owners, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run(actor.id, owners, now, now);
    }
    const after = db
      .prepare('SELECT * FROM user_preferences WHERE user_id = ?')
      .get(actor.id) as PreferenceRow;
    return {
      recordType: 'user_preference',
      recordId: actor.id,
      before: before ?? null,
      after,
      result: { id: actor.id, version: after.version },
    };
  },
});

export const userPreferenceCommands = {
  'user.setTheme': userSetTheme,
  'user.setListOwner': userSetListOwner,
};
