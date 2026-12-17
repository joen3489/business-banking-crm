import { logError } from '../ops/log-error.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { RECORD_VIEW_ACTOR, VIEWED_TYPES } from '../commands/record-views.ts';
import { runCommand } from '../commands/index.ts';
import { loadAccessSettings } from './access-settings.ts';
import { loadRetention } from './retention.ts';

/**
 * The pages that show member data and whose opening is logged, by route pattern. A meeting prep
 * sheet, a relationship summary and a relationship review are views of their company; a stored mail message is a view of its activity.
 */
const VIEWED_PAGES: Record<string, (typeof VIEWED_TYPES)[number]> = {
  '/companies/:id': 'company',
  '/companies/:id/prep': 'company',
  '/companies/:id/review': 'company',
  '/contacts/:id': 'contact',
  '/deals/:id': 'deal',
  '/loans/:id': 'loan',
  '/members/:id': 'membership',
  '/activities/:id/message': 'activity',
};

/**
 * Logs that this person opened a record page. A failure to log never stops the page, but it is
 * reported on the server log so a broken log is noticed.
 */
export function logRecordView(db: DatabaseSync, actor: Actor, pattern: string, id: string): void {
  const type = VIEWED_PAGES[pattern];
  if (!type || !id) {
    return;
  }
  try {
    runCommand(db, actor, {
      command: 'recordView.log',
      idempotencyKey: randomUUID(),
      input: { type, id },
    });
  } catch (error) {
    logError('Could not log a record view', error);
  }
}

/**
 * Housekeeping: deletes record views past the kept days in the access settings, unless the retention
 * schedule keeps them until IT deletes them.
 */
export function pruneRecordViews(db: DatabaseSync): void {
  if (loadRetention(db).recordViewsUntilIt) {
    return;
  }
  const keepDays = loadAccessSettings(db).recordViewKeepDays;
  const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();
  if (!db.prepare('SELECT 1 FROM record_views WHERE viewed_at < ? LIMIT 1').get(cutoff)) {
    return;
  }
  runCommand(db, RECORD_VIEW_ACTOR, {
    command: 'recordView.prune',
    idempotencyKey: randomUUID(),
    input: { keepDays },
  });
}
