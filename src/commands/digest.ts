import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { WRITERS, findRow, reload, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

/** The server's own actor for the digest runner's bookkeeping. */
export const DIGEST_ACTOR: Actor = { id: 'system:digests', name: 'Digests', role: 'admin' };

export const SEND_HOURS = [6, 7, 8] as const;

type PreferenceRow = Row & { enabled: number; send_hour: number; monday_summary: number };

/**
 * Saves the signed-in person's own digest choice. `id` is their own user id and any other is a 404,
 * so nobody changes another person's setting. Only managers and admins may turn the Monday summary on.
 */
export const digestSetPreference = defineCommand({
  schema: z.strictObject({
    id: z.string().min(1).max(100),
    enabled: z.boolean(),
    sendHour: z.union([z.literal(6), z.literal(7), z.literal(8)]),
    mondaySummary: z.boolean().default(false),
  }),
  roles: WRITERS,
  currentVersion: versionOf('digest_preferences'),
  createsWhenMissing: true,
  handler: ({ db, actor, input, now }) => {
    if (input.id !== actor.id) {
      throw new AppError(404, 'Digest setting not found');
    }
    if (input.mondaySummary && actor.role === 'banker') {
      throw new AppError(403, 'The Monday summary is for managers and admins');
    }
    const before = findRow<PreferenceRow>(db, 'digest_preferences', actor.id) ?? null;
    const values = [input.enabled ? 1 : 0, input.sendHour, input.mondaySummary ? 1 : 0];
    if (before) {
      db.prepare(
        `UPDATE digest_preferences SET enabled = ?, send_hour = ?, monday_summary = ?,
           version = version + 1, updated_at = ? WHERE id = ?`,
      ).run(...values, now, actor.id);
    } else {
      db.prepare(
        `INSERT INTO digest_preferences (enabled, send_hour, monday_summary, created_at, updated_at, id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(...values, now, now, actor.id);
    }
    return reload(db, 'digest_preferences', 'digest_preference', actor.id, before);
  },
});

const sendKey = {
  userId: z.string().min(1).max(100),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['daily', 'monday']),
};

/**
 * The runner takes one person's digest for one day before sending anything. The second claim of
 * the same day finds the row and answers `taken`, so nothing is sent twice. Counts only.
 */
export const digestClaimSend = defineCommand({
  schema: z.strictObject({ ...sendKey, itemCount: z.number().int().min(0).max(100_000) }),
  roles: ['admin'],
  internal: true,
  handler: ({ db, input, now }) => {
    const taken = db
      .prepare('SELECT 1 FROM digest_sends WHERE user_id = ? AND day = ? AND kind = ?')
      .get(input.userId, input.day, input.kind);
    if (taken) {
      return {
        recordType: 'digest_send',
        recordId: input.userId,
        before: null,
        after: null,
        result: { id: input.userId, version: 1, outcome: 'taken' },
        skipAudit: true,
      };
    }
    db.prepare(
      `INSERT INTO digest_sends (user_id, day, kind, state, item_count, claimed_at)
       VALUES (?, ?, ?, 'sending', ?, ?)`,
    ).run(input.userId, input.day, input.kind, input.itemCount, now);
    const after = db
      .prepare('SELECT * FROM digest_sends WHERE user_id = ? AND day = ? AND kind = ?')
      .get(input.userId, input.day, input.kind) as Row;
    return {
      recordType: 'digest_send',
      recordId: input.userId,
      before: null,
      after,
      result: { id: input.userId, version: 1, outcome: 'claimed' },
    };
  },
});

/** After the send: the claimed row becomes `sent`, `failed` or `skipped` (nothing to say). */
export const digestSettleSend = defineCommand({
  schema: z.strictObject({ ...sendKey, state: z.enum(['sent', 'failed', 'skipped']) }),
  roles: ['admin'],
  internal: true,
  handler: ({ db, input, now }) => {
    const find = 'SELECT * FROM digest_sends WHERE user_id = ? AND day = ? AND kind = ?';
    const before = db.prepare(find).get(input.userId, input.day, input.kind) as Row | undefined;
    if (!before) {
      throw new AppError(404, 'Digest send not found');
    }
    db.prepare(
      `UPDATE digest_sends SET state = ?, settled_at = ? WHERE user_id = ? AND day = ? AND kind = ?`,
    ).run(input.state, now, input.userId, input.day, input.kind);
    const after = db.prepare(find).get(input.userId, input.day, input.kind) as Row;
    return {
      recordType: 'digest_send',
      recordId: input.userId,
      before,
      after,
      result: { id: input.userId, version: 1, state: input.state },
    };
  },
});

export const digestCommands: CommandRegistry = {
  'digest.setPreference': digestSetPreference,
  'digest.claimSend': digestClaimSend,
  'digest.settleSend': digestSettleSend,
};
