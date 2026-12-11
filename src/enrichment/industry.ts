import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { AppError } from '../errors.ts';
import type { EnrichmentRuntime } from './config.ts';
import { failure, send } from './lookup.ts';
import { EnrichmentError } from './types.ts';
import type { IndustryResult } from './types.ts';

/** Industry content older than this is refreshed by the weekly runner. */
export const INDUSTRY_STALE_DAYS = 7;
const DAY_MS = 86_400_000;
const MAX_POINTS = 5;
const POINT_CHARS = 300;
const CHECK_EVERY_MS = 60 * 60_000;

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
  const empty = { code: null, retryAfterSeconds: null, units: 0, profile: null };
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
): Promise<IndustrySummary> {
  const started = send(db, actor, 'enrichment.startIndustryLookup', { naics }) as Started;
  const applied = await attempt(runtime, naics);
  send(db, ENRICHMENT_ACTOR, 'enrichment.applyIndustry', { lookupId: started.id, ...applied });
  return { outcome: applied.outcome, message: applied.message };
}

/** The NAICS codes of companies still in use, with no fresher content than the staleness allows. */
export function industriesDue(db: DatabaseSync, now: Date): string[] {
  const cutoff = new Date(now.getTime() - INDUSTRY_STALE_DAYS * DAY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT DISTINCT c.naics_code AS naics FROM companies c
       LEFT JOIN industry_profiles p ON p.naics = c.naics_code
       WHERE c.archived_at IS NULL AND c.naics_code GLOB '[0-9][0-9]*' AND length(c.naics_code) <= 6
         AND (p.naics IS NULL OR p.fetched_at < ?)
       ORDER BY c.naics_code`,
    )
    .all(cutoff) as { naics: string }[];
  return rows.map((row) => row.naics);
}

/**
 * Refreshes every NAICS code in use whose content is a week old or missing. It sends the code only,
 * obeys the cap and the rate-limit pause, and stops at the first refusal. Returns how many it refreshed.
 */
export async function refreshIndustriesInUse(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  now = new Date(),
): Promise<number> {
  let done = 0;
  for (const naics of industriesDue(db, now)) {
    try {
      const summary = await refreshIndustry(db, runtime, ENRICHMENT_ACTOR, naics);
      done += 1;
      if (summary.outcome === 'rate_limited') {
        break;
      }
    } catch (error) {
      if (error instanceof AppError && error.status === 409) {
        break;
      }
      throw error;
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
