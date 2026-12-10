import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { FORECAST_ACTOR } from '../commands/forecast-snapshots.ts';
import { configuredToday } from '../dates.ts';
import { mondayOf } from '../domain/forecast.ts';

/**
 * The weekly forecast run: saves this week's snapshot of open deals unless the week has one.
 * Returns true when it ran the command. It runs with the daily housekeeping, so the first run
 * of each week (normally Monday) takes the snapshot.
 */
export function snapshotOpenDeals(db: DatabaseSync, today: string = configuredToday()): boolean {
  const taken = db
    .prepare('SELECT 1 FROM deal_snapshots WHERE week_of = ? LIMIT 1')
    .get(mondayOf(today));
  if (taken) {
    return false;
  }
  runCommand(db, FORECAST_ACTOR, {
    command: 'forecast.snapshot',
    idempotencyKey: randomUUID(),
    input: { today },
  });
  return true;
}
