import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { configuredDateOf } from '../dates.ts';
import { currentEnrichment } from '../enrichment/config.ts';
import { monthOf, unitsUsed } from '../enrichment/query.ts';
import { outboundRefusal } from '../enrichment/screen.ts';
import { PROVIDER_LABELS } from '../enrichment/types.ts';
import type { CompanyQuery, ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';

/** The units an Apollo people lookup reserves: one match for each of at most 10 people. */
export const PEOPLE_MAX_UNITS = 10;
const STALE_MINUTES = 10;
/** The sentence of the refusal when a company's lookup is still pending; a bulk run skips such a company. */
export const ALREADY_RUNNING = 'A lookup for this company is already running';

export type Started = { id: string; provider: ProviderId; pending: boolean; people: boolean };
export type StartContext = {
  companyId: string;
  actorId: string;
  now: string;
  runId: string | null;
};

/** Adds the units a lookup used to the provider's count for the month. */
export function countUnits(db: DatabaseSync, provider: ProviderId, units: number, now: string) {
  if (units > 0) {
    db.prepare(
      `INSERT INTO enrichment_usage (provider, month, units) VALUES (?, ?, ?)
       ON CONFLICT (provider, month) DO UPDATE SET units = units + excluded.units`,
    ).run(provider, monthOf(configuredDateOf(now)), units);
  }
}

/** Units counted this month plus units reserved by lookups still pending. */
export function usedUnits(db: DatabaseSync, provider: ProviderId, month: string): number {
  const held = db
    .prepare(
      `SELECT COALESCE(SUM(units_reserved), 0) AS held FROM enrichment_lookups
       WHERE provider = ? AND outcome = 'pending'`,
    )
    .get(provider) as { held: number };
  return unitsUsed(db, provider, month) + held.held;
}

/** Refuses while a rate limit or a refused key has the provider paused. */
function assertNotPaused(db: DatabaseSync, provider: ProviderId, now: string): void {
  const label = PROVIDER_LABELS[provider];
  const paused = db
    .prepare(
      `SELECT outcome FROM enrichment_lookups WHERE provider = ? AND retry_after_at > ?
       ORDER BY retry_after_at DESC LIMIT 1`,
    )
    .get(provider, now) as { outcome: string } | undefined;
  if (paused?.outcome === 'rate_limited') {
    throw new AppError(409, `${label}'s rate limit was reached; try again later.`);
  }
  if (paused) {
    throw new AppError(409, `${label} refused the key; lookups are paused for a day.`);
  }
}

/**
 * Refuses a lookup that is not switched on, is paused by a rate limit, or would pass the monthly
 * cap. `units` is what the lookup would use; it defaults to one lookup at the provider.
 */
export function assertMayLookUp(
  db: DatabaseSync,
  provider: ProviderId,
  month: string,
  now: string,
  units?: number,
): void {
  const label = PROVIDER_LABELS[provider];
  const slot = currentEnrichment()?.providers[provider];
  if (!slot?.info.enabled || !slot.client) {
    throw new AppError(409, `${label} is not turned on.`);
  }
  assertNotPaused(db, provider, now);
  const cap = slot.info.monthlyCap;
  if (cap > 0 && usedUnits(db, provider, month) + (units ?? slot.client.unitsPerLookup) > cap) {
    throw new AppError(409, `${label}'s monthly limit of ${cap} would be passed. Try next month.`);
  }
}

/** Refuses a second lookup of a company at a provider (people apart from company) while one still runs. */
export function assertNotRunning(
  db: DatabaseSync,
  companyId: string,
  provider: ProviderId,
  now: string,
  people = false,
) {
  const since = new Date(Date.parse(now) - STALE_MINUTES * 60_000).toISOString();
  const running = db
    .prepare(
      `SELECT 1 FROM enrichment_lookups
       WHERE company_id = ? AND provider = ? AND people = ? AND outcome = 'pending' AND started_at > ?`,
    )
    .get(companyId, provider, people ? 1 : 0, since);
  if (running) {
    throw new AppError(409, ALREADY_RUNNING);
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

type LogRow = {
  provider: ProviderId;
  pending: boolean;
  people: boolean;
  sent: Record<string, string>;
  message: string;
  reserved: number;
};

function insertLog(db: DatabaseSync, start: StartContext, row: LogRow): Started {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO enrichment_lookups
       (id, provider, company_id, started_by, started_at, finished_at, sent_json, outcome, message,
        units_reserved, people, run_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    row.provider,
    start.companyId,
    start.actorId,
    start.now,
    row.pending ? null : start.now,
    JSON.stringify(row.sent),
    row.pending ? 'pending' : 'skipped',
    row.message,
    row.pending ? row.reserved : 0,
    row.people ? 1 : 0,
    start.runId,
  );
  return { id, provider: row.provider, pending: row.pending, people: row.people };
}

/** Writes the log row of one provider's lookup: pending with its sent fields, or skipped with the reason. */
export function logLookup(
  db: DatabaseSync,
  start: StartContext,
  provider: ProviderId,
  query: CompanyQuery,
): Started {
  const client = currentEnrichment()?.providers[provider].client;
  const { sent, message } = planOf(db, start.companyId, provider, query);
  const pending = Object.keys(sent).length > 0;
  const reserved = client?.unitsPerLookup ?? 1;
  return insertLog(db, start, { provider, pending, people: false, sent, message, reserved });
}

/**
 * Writes the log row of an Apollo people lookup. It reserves the most it may use (10) and starts
 * with nothing sent: the organization id and then the person ids are written as they become known.
 * A company the outbound screen refuses is skipped, as for a company lookup.
 */
export function logPeople(db: DatabaseSync, start: StartContext, query: CompanyQuery): Started {
  const refusal = outboundRefusal(db, start.companyId, query);
  const row = {
    provider: 'apollo',
    pending: refusal === null,
    people: true,
    sent: {},
    message: refusal ?? '',
    reserved: PEOPLE_MAX_UNITS,
  } as const;
  return insertLog(db, start, row);
}

/** Writes skipped log rows for a company a run passed over: one for each provider, and for people. */
export function logSkipped(
  db: DatabaseSync,
  start: StartContext,
  providers: ProviderId[],
  people: boolean,
  message: string,
): number {
  const rows = providers.map((provider) => ({ provider, people: false }));
  if (people) {
    rows.push({ provider: 'apollo', people: true });
  }
  for (const row of rows) {
    insertLog(db, start, { ...row, pending: false, sent: {}, message, reserved: 0 });
  }
  return rows.length;
}
