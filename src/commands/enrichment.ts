import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { configuredDateOf } from '../dates.ts';
import { PROFILE_FIELDS } from '../enrichment/fields.ts';
import { currentEnrichment } from '../enrichment/config.ts';
import { apolloOrganizationId, companyQuery, monthOf } from '../enrichment/query.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../enrichment/types.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { enrichmentAcceptCommands } from './enrichment-accept.ts';
import {
  PEOPLE_MAX_UNITS,
  assertMayLookUp,
  assertNotRunning,
  logLookup,
  logPeople,
} from './enrichment-start.ts';
import type { Started } from './enrichment-start.ts';
import { enrichmentUpkeepCommands } from './enrichment-upkeep.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, MANAGERS, idField, optionalId, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The actor that writes a lookup's result; the commands it runs are refused over HTTP. */
export const ENRICHMENT_ACTOR: Actor = {
  id: 'system:enrichment',
  name: 'Enrichment lookup',
  role: 'admin',
  via: 'enrichment lookup',
};

const providerSchema = z.enum(PROVIDER_IDS);
const WHOLE = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export type LookupRow = Row & {
  provider: ProviderId;
  company_id: string | null;
  outcome: string;
  started_by: string;
  people: number;
};

type LookupInput = { companyId: string; providers: ProviderId[]; people: boolean };

/** The providers to look the company up at: those asked for, and Apollo's company lookup when people need an organization id. */
function providersFor(db: DatabaseSync, input: LookupInput): ProviderId[] {
  const providers = new Set(input.providers);
  if (input.people && !apolloOrganizationId(db, input.companyId)) {
    providers.add('apollo');
  }
  return [...providers];
}

/** What a provider may use for this lookup: Apollo's company lookup and its people reserve; the others one lookup. */
function unitsAt(input: LookupInput, providers: ProviderId[], provider: ProviderId) {
  if (provider !== 'apollo') {
    return undefined;
  }
  const each = currentEnrichment()?.providers.apollo.client?.unitsPerLookup ?? 1;
  return (providers.includes('apollo') ? each : 0) + (input.people ? PEOPLE_MAX_UNITS : 0);
}

/** Checks every provider the lookup reaches, and Apollo for the units its people lookup reserves. */
function assertAllowed(db: DatabaseSync, input: LookupInput, providers: ProviderId[], now: string) {
  const month = monthOf(configuredDateOf(now));
  if (input.people && !currentEnrichment()?.providers.apollo.client?.people) {
    throw new AppError(409, 'Apollo is not turned on.');
  }
  providers.forEach((provider) => assertNotRunning(db, input.companyId, provider, now));
  if (input.people) {
    assertNotRunning(db, input.companyId, 'apollo', now, true);
  }
  const reached = input.people ? [...new Set([...providers, 'apollo' as const])] : providers;
  for (const provider of reached) {
    assertMayLookUp(db, provider, month, now, unitsAt(input, providers, provider));
  }
}

/**
 * Starts a lookup of one company at chosen providers: checks the caps, and writes a pending log row
 * for each with exactly the fields that will be sent. With `people` it also writes the Apollo
 * people row, reserving up to 10 units. The calls themselves are made by the server outside this
 * transaction, and each result is written by an internal command.
 */
export const enrichmentLookupCompany = defineCommand({
  schema: z
    .strictObject({
      companyId: idField,
      providers: z.array(providerSchema).max(3),
      people: z.boolean().default(false),
      runId: optionalId,
    })
    .refine((input) => input.providers.length > 0 || input.people, {
      message: 'Choose at least one provider',
      path: ['providers'],
    }),
  roles: MANAGERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'companies', input.companyId, 'Company');
    const query = companyQuery(db, input.companyId);
    const providers = providersFor(db, input);
    assertAllowed(db, input, providers, now);
    const start = { companyId: input.companyId, actorId: actor.id, now, runId: input.runId };
    const lookups: Started[] = providers.map((provider) => logLookup(db, start, provider, query));
    if (input.people) {
      lookups.push(logPeople(db, start, query));
    }
    const first = lookups[0]?.id ?? '';
    return {
      recordType: 'enrichment_lookup',
      recordId: first,
      before: null,
      after: { companyId: input.companyId, providers, people: input.people, by: actor.id },
      result: { id: first, version: 1, query, lookups },
    };
  },
});

const factSchema = z.strictObject({
  field: z.string().min(1).max(60),
  text: z.string().max(1000).optional(),
  cents: WHOLE.optional(),
  int: WHOLE.optional(),
});
type FactInput = z.infer<typeof factSchema>;

function assertKnownFact(fact: FactInput): void {
  const kind = PROFILE_FIELDS[fact.field]?.kind;
  const given = Object.entries({ text: fact.text, cents: fact.cents, int: fact.int })
    .filter(([, value]) => value !== undefined)
    .map(([name]) => name);
  if (kind === undefined || given.length !== 1 || given[0] !== kind) {
    throw new AppError(400, `Unknown provider value: ${fact.field}`);
  }
}

/** The source record of this version of a company's provider values; an unchanged answer reuses its record. */
function storeSource(
  db: DatabaseSync,
  lookup: LookupRow,
  facts: FactInput[],
  batchId: string,
  now: string,
): string {
  const payload = JSON.stringify(
    Object.fromEntries(facts.map((fact) => [fact.field, fact.text ?? fact.cents ?? fact.int])),
  );
  const sha = createHash('sha256').update(payload).digest('hex');
  const system = `enrichment:${lookup.provider}`;
  const found = db
    .prepare(
      'SELECT id FROM source_records WHERE source_system = ? AND source_key = ? AND raw_sha256 = ?',
    )
    .get(system, lookup.company_id, sha) as { id: string } | undefined;
  if (found) {
    return found.id;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO source_records
       (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256, payload,
        record_type, record_id, created_at)
     VALUES (?, ?, ?, 'company lookup', '', ?, ?, ?, 'company_profile', ?, ?)`,
  ).run(id, batchId, system, lookup.company_id, sha, payload, lookup.company_id, now);
  return id;
}

function writeFacts(
  db: DatabaseSync,
  lookup: LookupRow,
  facts: FactInput[],
  source: string,
  now: string,
) {
  const upsert = db.prepare(
    `INSERT INTO company_profile_facts
       (id, company_id, provider, field, value_text, value_cents, value_int, fetched_at, source_record_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (company_id, provider, field) DO UPDATE SET
       value_text = excluded.value_text, value_cents = excluded.value_cents,
       value_int = excluded.value_int, fetched_at = excluded.fetched_at,
       source_record_id = excluded.source_record_id,
       version = company_profile_facts.version + CASE
         WHEN company_profile_facts.value_text IS excluded.value_text
          AND company_profile_facts.value_cents IS excluded.value_cents
          AND company_profile_facts.value_int IS excluded.value_int THEN 0 ELSE 1 END`,
  );
  for (const fact of facts) {
    const values = [fact.text ?? null, fact.cents ?? null, fact.int ?? null];
    upsert.run(
      randomUUID(),
      lookup.company_id,
      lookup.provider,
      fact.field,
      ...values,
      now,
      source,
    );
  }
  const marks = facts.map(() => '?').join(', ');
  db.prepare(
    `DELETE FROM company_profile_facts WHERE company_id = ? AND provider = ?
     AND field NOT IN (${marks || "''"})`,
  ).run(lookup.company_id, lookup.provider, ...facts.map((fact) => fact.field));
}

export function startBatch(db: DatabaseSync, lookup: LookupRow, now: string): string {
  const id = randomUUID();
  const kind = lookup.people ? 'people' : lookup.company_id ? 'company' : 'industry';
  const label = `${PROVIDER_LABELS[lookup.provider]} ${kind} lookup`;
  db.prepare(
    `INSERT INTO import_batches (id, label, source_dir_name, started_at, finished_at, status, actor_id)
     VALUES (?, ?, 'enrichment', ?, ?, 'committed', ?)`,
  ).run(id, label, now, now, lookup.started_by);
  return id;
}

function countUnits(db: DatabaseSync, provider: ProviderId, units: number, now: string): void {
  if (units > 0) {
    db.prepare(
      `INSERT INTO enrichment_usage (provider, month, units) VALUES (?, ?, ?)
       ON CONFLICT (provider, month) DO UPDATE SET units = units + excluded.units`,
    ).run(provider, monthOf(configuredDateOf(now)), units);
  }
}

export type Finish = {
  outcome: string;
  message: string;
  code: string | null;
  retryAfterSeconds: number | null;
  units: number;
};

/** Ends a pending lookup with its outcome, counts its units and, for a rate limit, notes the pause. */
export function finishLookup(
  db: DatabaseSync,
  lookup: LookupRow,
  input: Finish,
  batchId: string | null,
  now: string,
): void {
  const retry = input.retryAfterSeconds
    ? new Date(Date.parse(now) + input.retryAfterSeconds * 1000).toISOString()
    : null;
  db.prepare(
    `UPDATE enrichment_lookups SET outcome = ?, finished_at = ?, message = ?, error_code = ?,
       units = ?, units_reserved = 0, retry_after_at = ?, batch_id = ? WHERE id = ?`,
  ).run(input.outcome, now, input.message, input.code, input.units, retry, batchId, lookup.id);
  countUnits(db, lookup.provider, input.units, now);
}

/**
 * Writes the result of a lookup the server made: its facts (already screened for sensitive text),
 * the source record behind them, the units used and the log row's outcome.
 */
export const enrichmentApplyLookup = defineCommand({
  schema: z.strictObject({
    lookupId: idField,
    outcome: z.enum(['ok', 'no_match', 'error', 'rate_limited']),
    message: z.string().max(500),
    code: z.string().max(60).nullable(),
    retryAfterSeconds: z.number().int().min(0).max(86_400).nullable(),
    units: z.number().int().min(0).max(1000),
    facts: z.array(factSchema).max(60),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const lookup = requireRow<LookupRow>(db, 'enrichment_lookups', input.lookupId, 'Lookup');
    if (lookup.outcome !== 'pending' || lookup.company_id === null || lookup.people === 1) {
      throw new AppError(409, 'That lookup has finished');
    }
    input.facts.forEach(assertKnownFact);
    const keep = input.outcome === 'ok' && input.facts.length > 0;
    const batchId = keep ? startBatch(db, lookup, now) : null;
    if (batchId) {
      const source = storeSource(db, lookup, input.facts, batchId, now);
      writeFacts(db, lookup, input.facts, source, now);
    }
    finishLookup(db, lookup, input, batchId, now);
    return {
      recordType: 'enrichment_lookup',
      recordId: lookup.id,
      before: { outcome: 'pending' },
      after: { outcome: input.outcome, units: input.units, facts: input.facts.length },
      result: { id: lookup.id, version: 1 },
    };
  },
});

export { assertMayLookUp } from './enrichment-start.ts';

export const enrichmentCommands: CommandRegistry = {
  ...enrichmentUpkeepCommands,
  ...enrichmentAcceptCommands,
  'enrichment.lookupCompany': enrichmentLookupCompany,
  'enrichment.applyLookup': enrichmentApplyLookup,
};
