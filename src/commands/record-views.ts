import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, ALL_STAFF } from './shared.ts';

/** A repeat view by the same person of the same record inside this window is not logged again. */
export const VIEW_WINDOW_MINUTES = 10;

export const VIEWED_TYPES = [
  'company',
  'contact',
  'deal',
  'loan',
  'membership',
  'activity',
] as const;

export const RECORD_VIEW_ACTOR: Actor = {
  id: 'system:record-views',
  name: 'Record view housekeeping',
  role: 'admin',
};

/**
 * One page view: who, which record and when, never what the page showed. The server runs it after
 * a record page was answered, so the page's own visibility check has already passed. It writes no
 * audit row and no receipt (see `isHeartbeat` in the gateway); the table is the log.
 */
export const recordViewLog = defineCommand({
  schema: z.strictObject({ type: z.enum(VIEWED_TYPES), id: z.string().min(1).max(100) }),
  roles: ALL_STAFF,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    const since = new Date(Date.parse(now) - VIEW_WINDOW_MINUTES * 60_000).toISOString();
    const repeat = db
      .prepare(
        `SELECT 1 FROM record_views
         WHERE user_id = ? AND record_type = ? AND record_id = ? AND viewed_at > ? LIMIT 1`,
      )
      .get(actor.id, input.type, input.id, since);
    if (!repeat) {
      db.prepare(
        'INSERT INTO record_views (user_id, record_type, record_id, viewed_at) VALUES (?, ?, ?, ?)',
      ).run(actor.id, input.type, input.id, now);
    }
    return {
      recordType: 'record_view',
      recordId: input.id,
      before: null,
      after: null,
      result: { id: input.id, version: 1, logged: !repeat },
      skipAudit: true,
    };
  },
});

/** Daily housekeeping: deletes views older than the kept days in the access settings. */
export const recordViewPrune = defineCommand({
  schema: z.strictObject({ keepDays: z.number().int().min(30).max(3650) }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const cutoff = new Date(Date.parse(now) - input.keepDays * 86_400_000).toISOString();
    const removed = Number(
      db.prepare('DELETE FROM record_views WHERE viewed_at < ?').run(cutoff).changes,
    );
    return {
      recordType: 'record_view',
      recordId: 'prune',
      before: null,
      after: { removed, keepDays: input.keepDays },
      result: { id: 'prune', version: 1, removed },
    };
  },
});

export const recordViewCommands: CommandRegistry = {
  'recordView.log': recordViewLog,
  'recordView.prune': recordViewPrune,
};
