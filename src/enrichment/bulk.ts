import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { ALREADY_RUNNING } from '../commands/enrichment-start.ts';
import { AppError } from '../errors.ts';
import { runsInFlight, send, stopping } from './call.ts';
import type { EnrichmentRuntime } from './config.ts';
import { lookupCompany } from './lookup.ts';
import type { ProviderId } from './types.ts';

const DEFAULT_PAUSE_MS = 1000;
const RUN_INTERNAL = 'The run stopped because of an internal problem. See the server log.';
/** A run that meets this many companies in a row that fail ends, for something is wrong beyond one company. */
const MAX_ERRORS_IN_A_ROW = 3;

type RunRow = {
  id: string;
  status: string;
  providers: string;
  people: number;
  company_ids: string;
};

function wait(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function finishRun(db: DatabaseSync, runId: string, status: 'finished' | 'stopped', text: string) {
  send(db, ENRICHMENT_ACTOR, 'enrichment.finishRun', { runId, status, message: text });
}

type Step = { stop: string | null; failed: boolean };

/** One company of the run, as an ordinary lookup carrying the run's id. */
async function stepOf(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  run: RunRow,
  companyId: string,
): Promise<Step> {
  try {
    const providers = JSON.parse(run.providers) as ProviderId[];
    const options = { people: run.people === 1, runId: run.id };
    const key = `${run.id}:${companyId}`;
    const summaries = await lookupCompany(db, runtime, actor, companyId, providers, key, options);
    const paused = summaries.find((summary) => summary.paused);
    const failed = summaries.some((summary) => summary.outcome === 'error');
    return { stop: paused ? paused.message : null, failed };
  } catch (error) {
    return refused(db, run, companyId, error);
  }
}

/**
 * A company that cannot be looked up. One that is not there, or is already being looked up, is
 * skipped (the second is recorded as skipped, with the reason) and the run goes on; a cap, a pause or
 * a provider that is off ends the run; anything else ends it with a notice and a line in the log.
 */
function refused(db: DatabaseSync, run: RunRow, companyId: string, error: unknown): Step {
  if (error instanceof AppError && error.status === 404) {
    return { stop: null, failed: false };
  }
  if (error instanceof AppError && error.status === 409 && error.message === ALREADY_RUNNING) {
    const input = { runId: run.id, companyId, reason: error.message };
    send(db, ENRICHMENT_ACTOR, 'enrichment.skipRunCompany', input);
    return { stop: null, failed: false };
  }
  if (error instanceof AppError && error.status === 409) {
    return { stop: error.message, failed: false };
  }
  console.error('Enrichment run failed:', error instanceof Error ? error.name : 'unknown');
  return { stop: RUN_INTERNAL, failed: false };
}

/**
 * Looks up the companies of a run one after another, with a pause between them, in the background
 * of the request that started it. It stops at a rate limit, a refused key, a cap, three companies
 * in a row that fail, or when the server is shutting down; the companies it did not reach stay
 * waiting. A run is never made twice by this process.
 */
export async function runBulk(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  runId: string,
): Promise<void> {
  const run = db.prepare('SELECT * FROM enrichment_runs WHERE id = ?').get(runId) as
    RunRow | undefined;
  if (!run || run.status !== 'running' || runsInFlight.has(runId)) {
    return;
  }
  runsInFlight.add(runId);
  try {
    await goThrough(db, runtime, actor, run);
  } finally {
    runsInFlight.delete(runId);
  }
}

async function goThrough(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  run: RunRow,
): Promise<void> {
  const companyIds = JSON.parse(run.company_ids) as string[];
  const pause = runtime.pauseMs ?? DEFAULT_PAUSE_MS;
  let errorsInARow = 0;
  for (const [position, companyId] of companyIds.entries()) {
    if (stopping()) {
      return;
    }
    const { stop, failed } = await stepOf(db, runtime, actor, run, companyId);
    errorsInARow = failed ? errorsInARow + 1 : 0;
    const ending =
      stop ?? (errorsInARow >= MAX_ERRORS_IN_A_ROW ? 'three lookups in a row failed' : null);
    if (ending) {
      return finishRun(db, run.id, 'stopped', `Stopped: ${ending}`);
    }
    if (position < companyIds.length - 1) {
      await wait(pause);
    }
  }
  finishRun(db, run.id, 'finished', `Looked up ${companyIds.length} companies.`);
}

/**
 * Starts a run in the background. If it dies on something unexpected the run is marked stopped, with
 * a notice, so its page does not say "running" for ever; the log gets the error's name only.
 */
export async function startBulk(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  runId: string,
): Promise<void> {
  try {
    await runBulk(db, runtime, actor, runId);
  } catch (error) {
    console.error('Enrichment run failed:', error instanceof Error ? error.name : 'unknown');
    try {
      finishRun(db, runId, 'stopped', `Stopped: ${RUN_INTERNAL}`);
    } catch {
      // The run is already over, or the database is gone; nothing more can be written.
    }
  }
}
