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
      return { ...empty, outcome: 'no_match', message: 'No match found.', units: result.units };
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
    if (error instanceof EnrichmentError) {
      const outcome = error.kind === 'rate_limited' ? 'rate_limited' : 'error';
      return {
        ...empty,
        outcome,
        message: error.message,
        code: error.code,
        retryAfterSeconds: error.retryAfterSeconds,
      };
    }
    // The log gets the error's text only; a response body never reaches an error message.
    console.error(
      'Enrichment lookup failed:',
      error instanceof Error ? error.message.slice(0, 200) : '',
    );
    return { ...empty, outcome: 'error', message: INTERNAL };
  }
}

function send(db: DatabaseSync, actor: Actor, command: string, input: unknown): unknown {
  return runCommand(db, actor, { command, idempotencyKey: randomUUID(), input });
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
): Promise<LookupSummary[]> {
  const started = send(db, actor, 'enrichment.lookupCompany', { companyId, providers }) as Started;
  const summaries: LookupSummary[] = [];
  for (const lookup of started.lookups.filter((item) => item.pending)) {
    const applied = await attempt(runtime, lookup.provider, started.query);
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyLookup', { lookupId: lookup.id, ...applied });
    summaries.push({
      provider: lookup.provider,
      outcome: applied.outcome,
      message: applied.message,
    });
  }
  return summaries;
}

/** Ends lookups a restart left pending. Called once at startup. */
export function abandonStaleLookups(db: DatabaseSync): void {
  send(db, ENRICHMENT_ACTOR, 'enrichment.abandonLookups', {});
}
