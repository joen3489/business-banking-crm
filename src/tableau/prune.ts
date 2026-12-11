import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { tableauActor } from '../commands/tableau-rm.ts';

export const DEFAULT_STALE_DAYS = 30;
/** Runs kept per feed; older ones are deleted by housekeeping. */
export const KEEP_RUNS = 200;

/** `CRM_TABLEAU_STALE_DAYS`: days a stale row stays before housekeeping deletes it (default 30). */
export function staleDays(env: NodeJS.ProcessEnv = process.env): number {
  const days = Number(env.CRM_TABLEAU_STALE_DAYS);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : DEFAULT_STALE_DAYS;
}

function somethingToPrune(db: DatabaseSync, days: number): boolean {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const stale = db.prepare('SELECT 1 FROM tableau_rows WHERE stale_at < ? LIMIT 1').get(cutoff);
  const crowded = db
    .prepare('SELECT 1 FROM tableau_runs GROUP BY feed_id HAVING count(*) > ? LIMIT 1')
    .get(KEEP_RUNS);
  return stale !== undefined || crowded !== undefined;
}

/** Housekeeping: deletes stale rows and their facts after the grace period, and trims old runs. */
export function pruneTableau(db: DatabaseSync, env: NodeJS.ProcessEnv = process.env): void {
  const days = staleDays(env);
  if (!somethingToPrune(db, days)) {
    return;
  }
  const request = {
    command: 'tableau.prune',
    idempotencyKey: randomUUID(),
    input: { staleDays: days, keepRuns: KEEP_RUNS },
  };
  runCommand(db, tableauActor('', ''), request);
}
