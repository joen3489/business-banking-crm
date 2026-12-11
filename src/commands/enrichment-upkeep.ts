import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { deleteExpired } from '../enrichment/retention.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY } from './shared.ts';

/** At startup a run still marked running was cut short; the companies it did not reach stay waiting. */
function stopRuns(db: DatabaseSync, now: string): number {
  const done = db
    .prepare(
      `UPDATE enrichment_runs SET status = 'stopped', finished_at = ?,
         message = 'Stopped when the CRM restarted' WHERE status = 'running'`,
    )
    .run(now);
  return Number(done.changes);
}

/** Ends lookups left pending by a restart or for longer than the given minutes, so their reserved units are freed. */
export const enrichmentAbandonLookups = defineCommand({
  schema: z.strictObject({ olderThanMinutes: z.number().int().min(0).max(1440).default(0) }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const before = new Date(Date.parse(now) - input.olderThanMinutes * 60_000).toISOString();
    const done = db
      .prepare(
        `UPDATE enrichment_lookups SET outcome = 'error', finished_at = ?, units_reserved = 0,
           message = 'Stopped when the CRM restarted' WHERE outcome = 'pending' AND started_at <= ?`,
      )
      .run(now, before);
    const runs = input.olderThanMinutes === 0 ? stopRuns(db, now) : 0;
    return {
      recordType: 'enrichment_lookup',
      recordId: 'restart',
      before: null,
      after: { abandoned: Number(done.changes), runsStopped: runs },
      result: { id: 'restart', version: 1 },
    };
  },
});

/** The retention sweep: deletes expired provider data and records the counts in the audit entry. */
export const enrichmentSweep = defineCommand({
  schema: z.strictObject({
    retainDays: z.strictObject({
      apollo: z.number().int().min(1).max(36_500),
      relpro: z.number().int().min(1).max(36_500),
      viq: z.number().int().min(1).max(36_500),
    }),
    asOf: z.iso.datetime().optional(),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const removed = deleteExpired(db, input.retainDays, new Date(input.asOf ?? now));
    return {
      recordType: 'enrichment_lookup',
      recordId: 'sweep',
      before: null,
      after: removed,
      result: { id: 'sweep', version: 1, ...removed },
    };
  },
});

export const enrichmentUpkeepCommands: CommandRegistry = {
  'enrichment.sweep': enrichmentSweep,
  'enrichment.abandonLookups': enrichmentAbandonLookups,
};
