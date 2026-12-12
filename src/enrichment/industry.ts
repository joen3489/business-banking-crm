import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { AppError } from '../errors.ts';
import type { EnrichmentRuntime } from './config.ts';
import { failure, inFlight, isStillPending, send, stopping } from './call.ts';
import { EnrichmentError } from './types.ts';
import type { IndustryResult } from './types.ts';

/** Industry content older than this is refreshed by the weekly runner. */
export const INDUSTRY_STALE_DAYS = 7;
const DAY_MS = 86_400_000;
const MAX_POINTS = 5;
const POINT_CHARS = 300;
const CHECK_EVERY_MS = 60 * 60_000;
/** After an error or a rate limit a code is tried again after a day; otherwise it waits a week. */
const RETRY_AFTER_ERROR_DAYS = 1;

export type IndustrySummary = { outcome: string; message: string };

type Started = { id: string; naics: string };

/** Vendor text that looks like an account, routing or Social Security number is dropped, never stored. */
export function screenIndustry(result: IndustryResult): {
  profile: { title: string; ref: string; points: string[] };
  dropped: number;
} {
  const clean = (text: string, limit: number) =>
    sensitiveReason(text) ? '' : text.trim().slice(0, limit);
  const points = result.points
    .slice(0, MAX_POINTS)
    .map((point) => clean(point, POINT_CHARS))
    .filter(Boolean);
  const title = clean(result.title, 200);
  const dropped = Math.min(result.points.length, MAX_POINTS) - points.length;
  return {
    profile: { title, ref: clean(result.ref, 100), points },
    dropped: dropped + Number(result.title !== '' && title === ''),
  };
}

async function attempt(runtime: EnrichmentRuntime, naics: string) {
  const empty = { naics, code: null, retryAfterSeconds: null, units: 0, profile: null };
  try {
    const client = runtime.providers.viq.client;
    if (!client?.industry) {
      throw new EnrichmentError('That provider is not turned on.');
    }
    const result = await client.industry(naics);
    if (!result.match || result.outlook === null) {
      return { ...empty, outcome: 'no_match', message: 'No match found.', units: result.units };
    }
    const { profile, dropped } = screenIndustry(result);
    const note = dropped ? ` ${dropped} not kept because it looked like an account number.` : '';
    return {
      ...empty,
      outcome: 'ok',
      message: `Kept the outlook and ${profile.points.length} talking points.${note}`,
      code: result.code,
      units: result.units,
      profile: { naics, outlook: result.outlook, ...profile },
    };
  } catch (error) {
    return { ...empty, ...failure(error) };
  }
}

/**
 * Refreshes one industry's content at Vertical IQ. The command checks the actor's role, that
 * Vertical IQ is on, its pause and its cap, and logs the NAICS code that will be sent; the call is
 * made here, outside any transaction, and its result is written by an internal command.
 */
export async function refreshIndustry(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  naics: string,
  idempotencyKey?: string,
): Promise<IndustrySummary> {
  const started = send(
    db,
    actor,
    'enrichment.startIndustryLookup',
    { naics },
    idempotencyKey,
  ) as Started;
  if (!isStillPending(db, started.id)) {
    return { outcome: 'skipped', message: 'That industry lookup was already made.' };
  }
  inFlight.add(started.id);
  try {
    const applied = await attempt(runtime, naics);
    send(db, ENRICHMENT_ACTOR, 'enrichment.applyIndustry', { lookupId: started.id, ...applied });
    return { outcome: applied.outcome, message: applied.message };
  } catch (error) {
    if (error instanceof AppError && error.status === 409) {
      return { outcome: 'error', message: 'The lookup was ended before its answer was written.' };
    }
    throw error;
  } finally {
    inFlight.delete(started.id);
  }
}

/**
 * The NAICS codes of companies still in use that are due: content a week old or missing, and no
 * attempt in the last week (a day after an error). Codes that are not 2 to 6 digits are skipped.
 */
export function industriesDue(db: DatabaseSync, now: Date): string[] {
  const days = (count: number) => new Date(now.getTime() - count * DAY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT DISTINCT c.naics_code AS naics FROM companies c
       LEFT JOIN industry_profiles p ON p.naics = c.naics_code
       LEFT JOIN industry_attempts a ON a.naics = c.naics_code
       WHERE c.archived_at IS NULL AND c.naics_code NOT GLOB '*[^0-9]*'
         AND length(c.naics_code) BETWEEN 2 AND 6
         AND (p.naics IS NULL OR p.fetched_at < ?)
         AND (a.naics IS NULL OR a.attempted_at < CASE
           WHEN a.outcome IN ('error', 'rate_limited') THEN ? ELSE ? END)
       ORDER BY c.naics_code`,
    )
    .all(days(INDUSTRY_STALE_DAYS), days(RETRY_AFTER_ERROR_DAYS), days(INDUSTRY_STALE_DAYS)) as {
    naics: string;
  }[];
  return rows.map((row) => row.naics);
}

/** True when the run ends here: the provider erred or limited us, or a pause or cap refused the call. */
function endsRun(error: unknown): boolean {
  return error instanceof AppError && error.status === 409;
}

/**
 * Refreshes every NAICS code in use that is due. It sends the code only and obeys the cap and the
 * pauses. The run ends at the first provider error, rate limit, cap or pause; any other trouble with
 * one code is logged and the next code goes on. Returns how many it tried.
 */
export async function refreshIndustriesInUse(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  now = new Date(),
): Promise<number> {
  let done = 0;
  for (const naics of industriesDue(db, now)) {
    if (stopping()) {
      break;
    }
    try {
      const summary = await refreshIndustry(db, runtime, ENRICHMENT_ACTOR, naics);
      done += 1;
      if (summary.outcome === 'rate_limited' || summary.outcome === 'error') {
        break;
      }
    } catch (error) {
      if (endsRun(error)) {
        break;
      }
      console.error('Industry refresh failed:', error instanceof Error ? error.name : 'unknown');
    }
  }
  return done;
}

/** `CRM_VIQ_WEEKLY=0` turns the weekly refresh off; it sends no client data, so it is on by default. */
export function industryWeeklyOn(env: Record<string, string | undefined>): boolean {
  return env.CRM_VIQ_WEEKLY?.trim() !== '0';
}

/** Checks once an hour whether any industry is due. Returns a function that stops it and waits for a run. */
export function startIndustryRefresh(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  firstAfterMs: number,
): () => Promise<void> {
  let busy: Promise<void> | null = null;
  const tick = () => {
    busy ??= refreshIndustriesInUse(db, runtime)
      .then(() => undefined)
      .catch((error: unknown) =>
        console.error('Industry refresh failed', error instanceof Error ? error.message : ''),
      )
      .finally(() => {
        busy = null;
      });
  };
  const first = setTimeout(tick, firstAfterMs);
  const timer = setInterval(tick, CHECK_EVERY_MS);
  first.unref();
  timer.unref();
  return async () => {
    clearTimeout(first);
    clearInterval(timer);
    await busy;
  };
}
