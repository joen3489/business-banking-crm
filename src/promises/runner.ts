import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { PROMISE_ACTOR, promiseWorkPending } from '../commands/deal-promise.ts';
import { configuredToday } from '../dates.ts';

/**
 * The daily promised relationship check: 90 days after a lending deal's loan is booked, opens one
 * task for the owner when Tableau's deposits are below what was promised. Runs the command only
 * when there is something to open.
 */
export function sweepPromises(db: DatabaseSync, today: string = configuredToday()): boolean {
  if (!promiseWorkPending(db, today)) {
    return false;
  }
  runCommand(db, PROMISE_ACTOR, {
    command: 'deal.promiseSweep',
    idempotencyKey: randomUUID(),
    input: { today },
  });
  return true;
}
