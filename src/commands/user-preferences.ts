import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import { ALL_STAFF, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type PreferenceRow = { user_id: string; theme: string; version: number };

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

export const userPreferenceCommands = { 'user.setTheme': userSetTheme };
