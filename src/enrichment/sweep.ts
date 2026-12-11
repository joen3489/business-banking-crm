import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { runCommand } from '../commands/index.ts';
import type { Removed } from './retention.ts';
import type { ProviderId } from './types.ts';

/**
 * The retention sweep, run as the internal `enrichment.sweep` command so its counts are audited.
 * Returns how many rows it removed in all.
 */
export function sweepEnrichment(
  db: DatabaseSync,
  retainDays: Record<ProviderId, number>,
  now = new Date(),
): number {
  const removed = runCommand(db, ENRICHMENT_ACTOR, {
    command: 'enrichment.sweep',
    idempotencyKey: randomUUID(),
    input: { retainDays, asOf: now.toISOString() },
  }) as Removed & { id: string; version: number };
  return removed.facts + removed.sources + removed.batches + removed.contacts;
}
