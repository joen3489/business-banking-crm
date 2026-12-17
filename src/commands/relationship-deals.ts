import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED, requireVisible } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { relationshipDealSql, relationshipPipelines } from '../domain/relationships.ts';
import { AppError } from '../errors.ts';
import { firstStageOf, recordDealEvent } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import { openStageTasksFor } from './stage-tasks.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalCount,
  optionalDate,
  optionalId,
  optionalText,
  reload,
  requireRow,
} from './shared.ts';

/**
 * A product deal added from a relationship names it: an open relationship deal of the same company
 * that the actor sees. Another team's relationship reads as not found.
 */
export function requireRelationshipOf(
  db: DatabaseSync,
  sight: Sight,
  relationshipDealId: string | null,
  companyId: string,
): void {
  if (!relationshipDealId) {
    return;
  }
  requireVisible(db, sight, 'deals', relationshipDealId, 'Relationship');
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.company_id, d.status FROM deals d
       WHERE d.id = ? AND ${relationshipDealSql('d')}`,
    )
    .get(relationshipDealId) as { company_id: string; status: string } | undefined;
  if (!row || row.company_id !== companyId) {
    throw new AppError(400, 'Choose a relationship of the same company');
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
    /** Empty: "<company> relationship". A company with several relationships names each one. */
    name: optionalText(200),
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
    const ownerId = input.ownerId === undefined ? actor.id : input.ownerId || null;
    if (ownerId) {
      requireRow(db, 'users', ownerId, 'Owner');
    }
    const stage = firstStageOf(db, pipelineId);
    const id = insertRow(db, 'deals', now, {
      name: input.name ?? `${company.legal_name} relationship`,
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
    const tasks = openStageTasksFor(db, id, { actorId: actor.id, now });
    return { ...reload(db, 'deals', 'deal', id, null), related: tasks };
  },
});

export const relationshipDealCommands: CommandRegistry = {
  'deal.startRelationship': start,
};
