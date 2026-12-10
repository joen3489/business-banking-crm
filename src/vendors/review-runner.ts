import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { VENDOR_REVIEW_ACTOR, reviewWorkPending } from '../commands/vendor-reviews.ts';
import { configuredToday } from '../dates.ts';

/**
 * The daily vendor review run: opens "Review vendor" tasks for review dates within 14 days or
 * past, and closes ones whose date moved. Runs the command only when there is something to do.
 */
export function sweepVendorReviews(db: DatabaseSync, today: string = configuredToday()): boolean {
  if (!reviewWorkPending(db, today)) {
    return false;
  }
  runCommand(db, VENDOR_REVIEW_ACTOR, {
    command: 'vendor.reviewSweep',
    idempotencyKey: randomUUID(),
    input: { today },
  });
  return true;
}
