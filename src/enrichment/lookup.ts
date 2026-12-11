import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { runCommand } from '../commands/index.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import type { EnrichmentRuntime } from './config.ts';
import { EnrichmentError } from './types.ts';
import type { CompanyQuery, FactValue, ProviderId } from './types.ts';

type Started = {
  query: CompanyQuery;
  lookups: { id: string; provider: ProviderId; pending: boolean }[];
};
export type LookupSummary = { provider: ProviderId; outcome: string; message: string };

type Applied = {
  outcome: 'ok' | 'no_match' | 'error' | 'rate_limited';
  message: string;
  code: string | null;
  retryAfterSeconds: number | null;
  units: number;
  facts: FactValue[];
};

const INTERNAL = 'The lookup stopped because of an internal problem. See the server log.';

/** Vendor text that looks like an account, routing or Social Security number is dropped, never stored. */
export function screenFacts(facts: FactValue[]): { kept: FactValue[]; dropped: number } {
  const kept = facts.filter((fact) => fact.text === undefined || !sensitiveReason(fact.text));
  return { kept, dropped: facts.length - kept.length };
}

async function attempt(
  runtime: EnrichmentRuntime,
  provider: ProviderId,
  query: CompanyQuery,
): Promise<Applied> {
  const client = runtime.providers[provider].client;
  const empty = { code: null, retryAfterSeconds: null, units: 0, facts: [] };
  try {
    if (!client) {
      throw new EnrichmentError('That provider is not turned on.');
    }
    const result = await client.lookupCompany(query);
    const { kept, dropped } = screenFacts(result.facts);
    if (!result.match || kept.length === 0) {
      const message = result.note ?? 'No match found.';
      return { ...empty, outcome: 'no_match', message, units: result.units };
    }
    const note = dropped
      ? ` ${dropped} not kept because it looked like an account or Social Security number.`
      : '';
    const message = `Kept ${kept.length} values.${note}`;
    return {
      ...empty,
      outcome: 'ok',
      message,
      code: result.code,
      units: result.units,
      facts: kept,
    };
  } catch (error) {
    return { ...empty, ...failure(error) };
  }
}

/** A failure as the log tells it: a fixed sentence for a provider error, an internal notice otherwise. */
export function failure(
  error: unknown,
): Pick<Applied, 'outcome' | 'message' | 'code' | 'retryAfterSeconds'> {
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
const inFlight = new Set<string>();

function isStillPending(db: DatabaseSync, lookupId: string): boolean {
  const row = db.prepare('SELECT outcome FROM enrichment_lookups WHERE id = ?').get(lookupId) as
    { outcome: string } | undefined;
  return row?.outcome === 'pending' && !inFlight.has(lookupId);
}

/** Writes a lookup's result; if the write itself fails, the lookup ends as an error with the units charged. */
function record(db: DatabaseSync, lookupId: string, applied: Applied): Applied {
  try {
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyLookup', { lookupId, ...applied });
    return applied;
  } catch (error) {
    console.error('Enrichment write failed:', error instanceof Error ? error.name : 'unknown');
    const failed: Applied = {
      ...applied,
      outcome: 'error',
      message: INTERNAL,
      code: null,
      retryAfterSeconds: null,
      facts: [],
    };
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyLookup', { lookupId, ...failed });
    return failed;
  }
}

/**
 * Looks up one company at the chosen providers. The command checks the actor's role, the caps and
 * the rate-limit pause and logs what will be sent; the network calls happen here, outside any
 * transaction; the result is then written by an internal command no HTTP request can reach.
 */
export async function lookupCompany(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  companyId: string,
  providers: ProviderId[],
  idempotencyKey?: string,
): Promise<LookupSummary[]> {
  const input = { companyId, providers };
  const started = send(db, actor, 'enrichment.lookupCompany', input, idempotencyKey) as Started;
  const summaries: LookupSummary[] = [];
  for (const lookup of started.lookups.filter((item) => item.pending)) {
    if (!isStillPending(db, lookup.id)) {
      continue;
    }
    inFlight.add(lookup.id);
    try {
      const applied = record(db, lookup.id, await attempt(runtime, lookup.provider, started.query));
      summaries.push({
        provider: lookup.provider,
        outcome: applied.outcome,
        message: applied.message,
      });
    } finally {
      inFlight.delete(lookup.id);
    }
  }
  return summaries;
}

/** Ends lookups still pending after the given minutes: all of them at startup, the old ones daily. */
export function abandonStaleLookups(db: DatabaseSync, olderThanMinutes = 0): void {
  send(db, ENRICHMENT_ACTOR, 'enrichment.abandonLookups', { olderThanMinutes });
}
