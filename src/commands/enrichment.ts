import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { configuredDateOf } from '../dates.ts';
import { currentEnrichment } from '../enrichment/config.ts';
import { PROFILE_FIELDS } from '../enrichment/fields.ts';
import { companyQuery, monthOf, unitsUsed } from '../enrichment/query.ts';
import { deleteExpired } from '../enrichment/retention.ts';
import { outboundRefusal } from '../enrichment/screen.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../enrichment/types.ts';
import type { CompanyQuery, ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { enrichmentAcceptCommands } from './enrichment-accept.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, MANAGERS, idField, requireRow } from './shared.ts';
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
};

function usedUnits(db: DatabaseSync, provider: ProviderId, month: string): number {
  const held = db
    .prepare(
      `SELECT COALESCE(SUM(units_reserved), 0) AS held FROM enrichment_lookups
       WHERE provider = ? AND outcome = 'pending'`,
    )
    .get(provider) as { held: number };
  return unitsUsed(db, provider, month) + held.held;
}

/** Refuses a lookup that is not switched on, is paused by a rate limit, or would pass the monthly cap. */
export function assertMayLookUp(
  db: DatabaseSync,
  provider: ProviderId,
  month: string,
  now: string,
): void {
  const label = PROVIDER_LABELS[provider];
  const slot = currentEnrichment()?.providers[provider];
  if (!slot?.info.enabled || !slot.client) {
    throw new AppError(409, `${label} is not turned on.`);
  }
  const paused = db
    .prepare(
      `SELECT retry_after_at FROM enrichment_lookups
       WHERE provider = ? AND outcome = 'rate_limited' AND retry_after_at > ?
       ORDER BY retry_after_at DESC LIMIT 1`,
    )
    .get(provider, now) as { retry_after_at: string } | undefined;
  if (paused) {
    throw new AppError(409, `${label}'s rate limit was reached; try again later.`);
  }
  const cap = slot.info.monthlyCap;
  if (cap > 0 && usedUnits(db, provider, month) + slot.client.unitsPerLookup > cap) {
    throw new AppError(409, `${label}'s monthly limit of ${cap} would be passed. Try next month.`);
  }
}

type Started = { id: string; provider: ProviderId; pending: boolean };

const STALE_MINUTES = 10;

/** Refuses a second lookup of a company at a provider while one started in the last minutes still runs. */
function assertNotRunning(db: DatabaseSync, companyId: string, provider: ProviderId, now: string) {
  const since = new Date(Date.parse(now) - STALE_MINUTES * 60_000).toISOString();
  const running = db
    .prepare(
      `SELECT 1 FROM enrichment_lookups
       WHERE company_id = ? AND provider = ? AND outcome = 'pending' AND started_at > ?`,
    )
    .get(companyId, provider, since);
  if (running) {
    throw new AppError(409, 'A lookup for this company is already running');
  }
}

/** What a lookup would send, or why it sends nothing: the outbound screen first, then what the provider needs. */
function planOf(db: DatabaseSync, companyId: string, provider: ProviderId, query: CompanyQuery) {
  const client = currentEnrichment()?.providers[provider].client;
  const refusal = outboundRefusal(db, companyId, query);
  const sent = refusal ? {} : (client?.sent(query) ?? {});
  const needs = client?.requires ?? 'more detail';
  const lacking = `Not looked up: ${PROVIDER_LABELS[provider]} needs ${needs} on the company.`;
  const message = refusal ?? (Object.keys(sent).length > 0 ? '' : lacking);
  return { sent: sent as Record<string, string>, message };
}

/** Writes the log row of one provider's lookup: pending with its sent fields, or skipped with the reason. */
function logLookup(
  db: DatabaseSync,
  start: { companyId: string; actorId: string; now: string },
  provider: ProviderId,
  query: CompanyQuery,
): Started {
  const client = currentEnrichment()?.providers[provider].client;
  const { sent, message } = planOf(db, start.companyId, provider, query);
  const pending = Object.keys(sent).length > 0;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO enrichment_lookups
       (id, provider, company_id, started_by, started_at, finished_at, sent_json, outcome, message, units_reserved)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    provider,
    start.companyId,
    start.actorId,
    start.now,
    pending ? null : start.now,
    JSON.stringify(sent),
    pending ? 'pending' : 'skipped',
    message,
    pending ? (client?.unitsPerLookup ?? 1) : 0,
  );
  return { id, provider, pending };
}

/**
 * Starts a lookup of one company at chosen providers: checks the caps, and writes a pending log row
 * for each with exactly the fields that will be sent. The call itself is made by the server outside
 * this transaction, and its result is written by `enrichment.applyLookup`.
 */
export const enrichmentLookupCompany = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    providers: z.array(providerSchema).min(1).max(3),
  }),
  roles: MANAGERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, 'companies', input.companyId, 'Company');
    const query = companyQuery(db, input.companyId);
    const month = monthOf(configuredDateOf(now));
    const providers = [...new Set(input.providers)];
    providers.forEach((provider) => {
      assertNotRunning(db, input.companyId, provider, now);
      assertMayLookUp(db, provider, month, now);
    });
    const start = { companyId: input.companyId, actorId: actor.id, now };
    const lookups = providers.map((provider) => logLookup(db, start, provider, query));
    const first = lookups[0]?.id ?? '';
    return {
      recordType: 'enrichment_lookup',
      recordId: first,
      before: null,
      after: { companyId: input.companyId, providers, by: actor.id },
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
  const kind = lookup.company_id ? 'company' : 'industry';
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
    if (lookup.outcome !== 'pending' || lookup.company_id === null) {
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
    return {
      recordType: 'enrichment_lookup',
      recordId: 'restart',
      before: null,
      after: { abandoned: Number(done.changes) },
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

export const enrichmentCommands: CommandRegistry = {
  'enrichment.sweep': enrichmentSweep,
  ...enrichmentAcceptCommands,
  'enrichment.lookupCompany': enrichmentLookupCompany,
  'enrichment.applyLookup': enrichmentApplyLookup,
  'enrichment.abandonLookups': enrichmentAbandonLookups,
};
