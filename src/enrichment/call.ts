import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { EnrichmentError } from './types.ts';

export const INTERNAL = 'The lookup stopped because of an internal problem. See the server log.';

export type Failed = {
  outcome: 'error' | 'rate_limited';
  message: string;
  code: string | null;
  retryAfterSeconds: number | null;
};

/** A failure as the log tells it: a fixed sentence for a provider error, an internal notice otherwise. */
export function failure(error: unknown): Failed {
  if (error instanceof EnrichmentError) {
    const outcome = error.kind === 'rate_limited' ? 'rate_limited' : 'error';
    return {
      outcome,
      message: error.message,
      code: error.code,
      retryAfterSeconds: error.retryAfterSeconds,
    };
  }
  // The log gets the error's name only: its text could quote a request or a response.
  console.error('Enrichment lookup failed:', error instanceof Error ? error.name : 'unknown');
  return { outcome: 'error', message: INTERNAL, code: null, retryAfterSeconds: null };
}

export function send(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  input: unknown,
  idempotencyKey: string = randomUUID(),
): unknown {
  return runCommand(db, actor, { command, idempotencyKey, input });
}

/** Lookups this process is making now, so a replayed form submission cannot make the call twice. */
export const inFlight = new Set<string>();

export function isStillPending(db: DatabaseSync, lookupId: string): boolean {
  const row = db.prepare('SELECT outcome FROM enrichment_lookups WHERE id = ?').get(lookupId) as
    { outcome: string } | undefined;
  return row?.outcome === 'pending' && !inFlight.has(lookupId);
}
