import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { INTERNAL, failure, inFlight, isPendingRow, isStillPending, send } from './call.ts';
import type { EnrichmentRuntime } from './config.ts';
import { lookupPeople } from './people.ts';
import { EnrichmentError } from './types.ts';
import type { CompanyQuery, FactValue, ProviderId } from './types.ts';

type Started = {
  query: CompanyQuery;
  lookups: { id: string; provider: ProviderId; pending: boolean; people: boolean }[];
};
export type LookupSummary = {
  provider: ProviderId;
  outcome: string;
  message: string;
  people?: boolean;
  /** The provider was paused by this answer (a rate limit, or a refused key). */
  paused: boolean;
};

type Applied = {
  outcome: 'ok' | 'no_match' | 'error' | 'rate_limited';
  message: string;
  code: string | null;
  retryAfterSeconds: number | null;
  units: number;
  facts: FactValue[];
};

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

/** Writes a lookup's result; if the write itself fails, the lookup ends as an error with the units charged. */
function record(db: DatabaseSync, lookupId: string, applied: Applied): Applied {
  try {
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyLookup', { lookupId, ...applied });
    return applied;
  } catch (error) {
    console.error('Enrichment write failed:', error instanceof Error ? error.name : 'unknown');
    if (!isPendingRow(db, lookupId)) {
      return { ...applied, outcome: 'error', message: INTERNAL, facts: [] };
    }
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
  options: { people?: boolean; runId?: string | null } = {},
): Promise<LookupSummary[]> {
  const input = { companyId, providers, people: options.people ?? false, runId: options.runId };
  const started = send(db, actor, 'enrichment.lookupCompany', input, idempotencyKey) as Started;
  const summaries: LookupSummary[] = [];
  const pending = started.lookups.filter((item) => item.pending);
  for (const lookup of pending.filter((item) => !item.people)) {
    const summary = await runOne(db, lookup.id, () =>
      attempt(runtime, lookup.provider, started.query).then((applied) =>
        record(db, lookup.id, applied),
      ),
    );
    if (summary) {
      summaries.push({
        provider: lookup.provider,
        outcome: summary.outcome,
        message: summary.message,
        paused: summary.retryAfterSeconds !== null,
      });
    }
  }
  for (const lookup of pending.filter((item) => item.people)) {
    const stopped = summaries.find((item) => item.provider === 'apollo' && item.paused);
    const paused = stopped
      ? { outcome: stopped.outcome as 'rate_limited' | 'error', message: stopped.message }
      : null;
    const summary = await runOne(db, lookup.id, () =>
      lookupPeople(db, runtime, { lookupId: lookup.id, companyId, paused }),
    );
    if (summary) {
      summaries.push({
        provider: 'apollo',
        outcome: summary.outcome,
        message: summary.message,
        people: true,
        paused: summary.paused,
      });
    }
  }
  return summaries;
}

/** Runs one logged lookup once: never again if it is finished or this process is already making it. */
async function runOne<T>(
  db: DatabaseSync,
  lookupId: string,
  run: () => Promise<T>,
): Promise<T | null> {
  if (!isStillPending(db, lookupId)) {
    return null;
  }
  inFlight.add(lookupId);
  try {
    return await run();
  } finally {
    inFlight.delete(lookupId);
  }
}

/** Ends lookups still pending after the given minutes: all of them at startup, the old ones daily. */
export function abandonStaleLookups(db: DatabaseSync, olderThanMinutes = 0): void {
  send(db, ENRICHMENT_ACTOR, 'enrichment.abandonLookups', { olderThanMinutes });
}
