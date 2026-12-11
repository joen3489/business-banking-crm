import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { ENRICHMENT_ACTOR } from '../commands/enrichment.ts';
import { AppError } from '../errors.ts';
import { send } from './call.ts';
import type { EnrichmentRuntime } from './config.ts';
import { lookupCompany } from './lookup.ts';
import type { ProviderId } from './types.ts';

const DEFAULT_PAUSE_MS = 1000;

type RunRow = {
  id: string;
  status: string;
  providers: string;
  people: number;
  company_ids: string;
};

/** Runs this process is working on now, so a replayed submission cannot start the same run twice. */
const working = new Set<string>();

function wait(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function finishRun(db: DatabaseSync, runId: string, status: 'finished' | 'stopped', text: string) {
  send(db, ENRICHMENT_ACTOR, 'enrichment.finishRun', { runId, status, message: text });
}

type Step = { stop: string | null };

/** One company of the run, as an ordinary lookup carrying the run's id. A refusal ends the run. */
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
    const limited = summaries.find((summary) => summary.outcome === 'rate_limited');
    return { stop: limited ? limited.message : null };
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      return { stop: null };
    }
    if (error instanceof AppError && error.status === 409) {
      return { stop: error.message };
    }
    console.error('Enrichment run failed:', error instanceof Error ? error.name : 'unknown');
    return { stop: 'The run stopped because of an internal problem. See the server log.' };
  }
}

/**
 * Looks up the companies of a run one after another, with a pause between them, in the background
 * of the request that started it. It stops at a rate limit, a cap or any refusal and says why; the
 * companies it did not reach stay waiting. A run is never made twice by this process.
 */
export async function runBulk(
  db: DatabaseSync,
  runtime: EnrichmentRuntime,
  actor: Actor,
  runId: string,
): Promise<void> {
  const run = db.prepare('SELECT * FROM enrichment_runs WHERE id = ?').get(runId) as
    RunRow | undefined;
  if (!run || run.status !== 'running' || working.has(runId)) {
    return;
  }
  working.add(runId);
  try {
    const companyIds = JSON.parse(run.company_ids) as string[];
    const pause = runtime.pauseMs ?? DEFAULT_PAUSE_MS;
    for (const [position, companyId] of companyIds.entries()) {
      const { stop } = await stepOf(db, runtime, actor, run, companyId);
      if (stop) {
        return finishRun(db, runId, 'stopped', `Stopped: ${stop}`);
      }
      if (position < companyIds.length - 1) {
        await wait(pause);
      }
    }
    finishRun(db, runId, 'finished', `Looked up ${companyIds.length} companies.`);
  } finally {
    working.delete(runId);
  }
}
