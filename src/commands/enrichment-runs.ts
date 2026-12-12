import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { configuredDateOf } from '../dates.ts';
import { currentEnrichment } from '../enrichment/config.ts';
import { RUN_MAX_COMPANIES, estimateRun } from '../enrichment/estimate.ts';
import { monthOf } from '../enrichment/query.ts';
import { PROVIDER_IDS } from '../enrichment/types.ts';
import type { ProviderId } from '../enrichment/types.ts';
import { AppError } from '../errors.ts';
import { assertMayLookUp, logSkipped } from './enrichment-start.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, MANAGERS, idField, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type RunInput = { companyIds: string[]; providers: ProviderId[]; people: boolean };

function assertCompanies(db: DatabaseSync, companyIds: string[]): void {
  for (const id of companyIds) {
    const company = requireRow<Row & { archived_at: string | null }>(
      db,
      'companies',
      id,
      'Company',
    );
    if (company.archived_at) {
      throw new AppError(409, 'An archived company cannot be looked up');
    }
  }
}

/** Refuses a run that is not allowed or would pass a provider's monthly cap, before anything is sent. */
function assertRunFits(db: DatabaseSync, input: RunInput, now: string): void {
  const units = estimateRun(db, input.companyIds, input);
  const month = monthOf(configuredDateOf(now));
  const reached = PROVIDER_IDS.filter((id) => units[id] > 0);
  if (input.people && !currentEnrichment()?.providers.apollo.client?.people) {
    throw new AppError(409, 'Apollo is not turned on.');
  }
  for (const provider of reached) {
    assertMayLookUp(db, provider, month, now, units[provider]);
  }
}

/**
 * Starts a bulk run of up to 50 companies at the chosen providers (and Apollo people). It checks
 * that the whole run fits each provider's monthly cap and writes the run; the server then looks the
 * companies up one after another in the background, each as an ordinary lookup carrying the run's id.
 */
export const enrichmentStartRun = defineCommand({
  schema: z
    .strictObject({
      companyIds: z.array(idField).min(1).max(RUN_MAX_COMPANIES),
      providers: z.array(z.enum(PROVIDER_IDS)).max(3),
      people: z.boolean().default(false),
    })
    .refine((input) => input.providers.length > 0 || input.people, {
      message: 'Choose at least one provider',
      path: ['providers'],
    }),
  roles: MANAGERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    const plan = {
      companyIds: [...new Set(input.companyIds)],
      providers: [...new Set(input.providers)],
      people: input.people,
    };
    assertCompanies(db, plan.companyIds);
    assertRunFits(db, plan, now);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO enrichment_runs (id, started_by, started_at, status, providers, people, company_ids)
       VALUES (?, ?, ?, 'running', ?, ?, ?)`,
    ).run(
      id,
      actor.id,
      now,
      JSON.stringify(plan.providers),
      plan.people ? 1 : 0,
      JSON.stringify(plan.companyIds),
    );
    return {
      recordType: 'enrichment_run',
      recordId: id,
      before: null,
      after: { ...plan, by: actor.id },
      result: { id, version: 1 },
    };
  },
});

/** Ends a run: finished when every company was reached, stopped when something ended it early. */
export const enrichmentFinishRun = defineCommand({
  schema: z.strictObject({
    runId: idField,
    status: z.enum(['finished', 'stopped']),
    message: z.string().max(400),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const run = requireRow<Row & { status: string }>(db, 'enrichment_runs', input.runId, 'Run');
    if (run.status !== 'running') {
      throw new AppError(409, 'That run has finished');
    }
    db.prepare(
      'UPDATE enrichment_runs SET status = ?, finished_at = ?, message = ? WHERE id = ?',
    ).run(input.status, now, input.message, run.id);
    return {
      recordType: 'enrichment_run',
      recordId: run.id,
      before: { status: 'running' },
      after: { status: input.status },
      result: { id: run.id, version: 1 },
    };
  },
});

/**
 * Records that a run passed over a company without looking it up, with the reason, as skipped log
 * rows of the run (one for each provider the run asks, and for its people lookup). The run goes on.
 */
export const enrichmentSkipRunCompany = defineCommand({
  schema: z.strictObject({
    runId: idField,
    companyId: idField,
    reason: z.string().min(1).max(200),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const run = requireRow<
      Row & { status: string; providers: string; people: number; started_by: string }
    >(db, 'enrichment_runs', input.runId, 'Run');
    const providers = JSON.parse(run.providers) as ProviderId[];
    const start = { companyId: input.companyId, actorId: run.started_by, now, runId: run.id };
    const logged = logSkipped(db, start, providers, run.people === 1, input.reason);
    return {
      recordType: 'enrichment_run',
      recordId: run.id,
      before: null,
      after: { skipped: input.companyId, reason: input.reason, rows: logged },
      result: { id: run.id, version: 1 },
    };
  },
});

export const enrichmentRunCommands: CommandRegistry = {
  'enrichment.skipRunCompany': enrichmentSkipRunCompany,
  'enrichment.startRun': enrichmentStartRun,
  'enrichment.finishRun': enrichmentFinishRun,
};
