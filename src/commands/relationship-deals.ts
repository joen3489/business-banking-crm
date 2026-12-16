import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { isRelationshipPipeline, relationshipPipelines } from '../domain/relationships.ts';
import { AppError } from '../errors.ts';
import { firstStageOf, recordDealEvent } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalCount,
  optionalDate,
  optionalId,
  reload,
  requireRow,
} from './shared.ts';

/**
 * A company has at most one open deal on each relationship pipeline. The check reads every team's
 * deals on purpose; the refusal never names a deal, so a hidden one stays hidden.
 */
export function requireNoOpenRelationship(
  db: DatabaseSync,
  companyId: string,
  pipelineId: string,
): void {
  const open = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM deals
       WHERE company_id = ? AND pipeline_id = ? AND status = 'open' AND archived_at IS NULL`,
    )
    .get(companyId, pipelineId);
  if (open && isRelationshipPipeline(db, pipelineId)) {
    throw new AppError(409, 'This company already has an open relationship on this pipeline');
  }
}

/** The pipeline asked for, which must be an open relationship pipeline, else the first one. */
function relationshipPipelineOf(db: DatabaseSync, asked: string | null): string {
  const pipelines = relationshipPipelines(db);
  const chosen = asked ? pipelines.find((row) => row.id === asked) : pipelines[0];
  if (!chosen) {
    throw new AppError(400, 'Choose a relationship pipeline');
  }
  return chosen.id;
}

const start = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    pipelineId: optionalId,
    estimatedSizeCents: optionalCount,
    expectedCloseOn: optionalDate,
    // Left out: the actor owns it. Empty or null: Unassigned.
    ownerId: z.string().nullish(),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const company = requireRow<{ id: string; legal_name: string; archived_at: string | null }>(
      db,
      'companies',
      input.companyId,
      'Company',
    );
    if (company.archived_at) {
      throw new AppError(409, 'This company is archived');
    }
    const pipelineId = relationshipPipelineOf(db, input.pipelineId);
    requireNoOpenRelationship(db, company.id, pipelineId);
    const ownerId = input.ownerId === undefined ? actor.id : input.ownerId || null;
    if (ownerId) {
      requireRow(db, 'users', ownerId, 'Owner');
    }
    const stage = firstStageOf(db, pipelineId);
    const id = insertRow(db, 'deals', now, {
      name: `${company.legal_name} relationship`,
      company_id: company.id,
      pipeline_id: pipelineId,
      stage_id: stage.id,
      product: '',
      relationship_size_cents: input.estimatedSizeCents,
      probability_bps: stage.default_probability_bps,
      expected_close_on: input.expectedCloseOn,
      stage_entered_at: now,
      owner_id: ownerId,
      origin: 'manual',
      created_by: actor.id,
    });
    recordDealEvent(db, {
      dealId: id,
      kind: 'created',
      fromStageId: null,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    return reload(db, 'deals', 'deal', id, null);
  },
});

export const relationshipDealCommands: CommandRegistry = {
  'deal.startRelationship': start,
};
