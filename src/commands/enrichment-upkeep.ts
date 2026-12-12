import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { deleteExpired } from '../enrichment/retention.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { countUnits } from './enrichment-start.ts';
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

/**
 * Ends the lookups still pending since `before`. The units a people lookup had already been charged
 * (each match is written to its row as it returns) are counted now, so no credit goes missing.
 */
function abandonPending(db: DatabaseSync, before: string, now: string): number {
  const pending = db
    .prepare(
      `SELECT id, provider, units FROM enrichment_lookups WHERE outcome = 'pending' AND started_at <= ?`,
    )
    .all(before) as { id: string; provider: ProviderId; units: number }[];
  const end = db.prepare(
    `UPDATE enrichment_lookups SET outcome = 'error', finished_at = ?, units_reserved = 0,
       message = 'Stopped when the CRM restarted' WHERE id = ?`,
  );
  for (const row of pending) {
    end.run(now, row.id);
    countUnits(db, row.provider, row.units, now);
  }
  return pending.length;
}

/** Ends lookups left pending by a restart or for longer than the given minutes, so their reserved units are freed. */
export const enrichmentAbandonLookups = defineCommand({
  schema: z.strictObject({ olderThanMinutes: z.number().int().min(0).max(1440).default(0) }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const before = new Date(Date.parse(now) - input.olderThanMinutes * 60_000).toISOString();
    const ended = abandonPending(db, before, now);
    const runs = input.olderThanMinutes === 0 ? stopRuns(db, now) : 0;
    return {
      recordType: 'enrichment_lookup',
      recordId: 'restart',
      before: null,
      after: { abandoned: ended, runsStopped: runs },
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
    const { archived, ...removed } = deleteExpired(
      db,
      input.retainDays,
      new Date(input.asOf ?? now),
    );
    return {
      recordType: 'enrichment_lookup',
      recordId: 'sweep',
      before: null,
      after: removed,
      result: { id: 'sweep', version: 1, ...removed },
      related: archived.map((contact) => ({
        recordType: 'contact',
        recordId: contact.id,
        before: contact.before,
        after: contact.after,
      })),
    };
  },
});

export const enrichmentUpkeepCommands: CommandRegistry = {
  'enrichment.sweep': enrichmentSweep,
  'enrichment.abandonLookups': enrichmentAbandonLookups,
};
