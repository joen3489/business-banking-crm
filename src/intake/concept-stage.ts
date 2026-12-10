import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import type { Actor } from '../auth/actor.ts';
import { configuredToday } from '../dates.ts';
import { recordDealEvent } from '../commands/deal-support.ts';
import type { DealRow, StageRow } from '../commands/deal-support.ts';
import type { AuditEntry } from '../commands/gateway.ts';
import { LOST_REASONS, labelOf } from '../domain/vocab.ts';
import { requireRow, updateRow } from '../commands/shared.ts';
import type { Row } from '../commands/shared.ts';

/** The concept stages that map onto a CRM stage; any other concept stage leaves the deal where it is. */
const CONCEPT_STAGE_KEYS = ['new', 'meeting_booked'];

/** The concept's stage as a `concept_key`; unknown stages map to null. */
export function conceptKeyOf(stage: string): string | null {
  return CONCEPT_STAGE_KEYS.includes(stage) ? stage : null;
}

/** The member's outcome as the concept reports it, in the CRM's lost-reason vocabulary. */
const LOST_REASON_FOR: Record<string, string> = {
  not_a_fit: 'other',
  no_response: 'no_response',
  chose_competitor: 'chose_another_lender',
  withdrew: 'withdrew',
  referred_elsewhere: 'referred_elsewhere',
  duplicate: 'duplicate_or_test',
  other: 'other',
};

/** The lost-reason key for a concept outcome reason. */
export function lostReasonFor(reason: string | null | undefined): string {
  return LOST_REASON_FOR[reason ?? 'other'] ?? 'other';
}

/** The lost reason as people read it, for the maintained note. */
export function lostReasonLabel(reason: string | null | undefined): string {
  return labelOf(LOST_REASONS, lostReasonFor(reason));
}

/** The pipeline for a track, chosen once at creation. */
export function pipelineKeyFor(track: string): string {
  if (track === 'sba') {
    return 'sba';
  }
  return track === 'financing' ? 'commercial' : 'deposits';
}

export function conceptStageOf(
  db: DatabaseSync,
  pipelineId: string,
  conceptKey: string,
): StageRow | undefined {
  return db
    .prepare(
      `SELECT * FROM pipeline_stages
       WHERE pipeline_id = ? AND concept_key = ? AND archived = 0 AND kind = 'open'`,
    )
    .get(pipelineId, conceptKey) as StageRow | undefined;
}

/** Whether the deal still sits on a stage the concept may move: it has a concept key. */
export function onConceptStage(db: DatabaseSync, deal: DealRow): boolean {
  const stage = requireRow<StageRow & { concept_key: string | null }>(
    db,
    'pipeline_stages',
    deal.stage_id,
    'Stage',
  );
  return deal.status === 'open' && stage.concept_key !== null;
}

/** Whether a person ever changed the deal's stage. */
export function movedByPerson(db: DatabaseSync, dealId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM deal_events e
       WHERE e.deal_id = ? AND e.human = 1 AND e.kind IN ('stage', 'reopened')
         AND ${visibleSql(SYSTEM_SIGHT, 'deal_events', 'e')}`,
    )
    .get(dealId);
  return row !== undefined;
}

/** Whether the concept still controls this deal's stage. */
export function conceptControls(db: DatabaseSync, deal: DealRow): boolean {
  return onConceptStage(db, deal) && !movedByPerson(db, deal.id);
}

/** Moves a deal the concept controls to the stage for the concept's stage; null when nothing moves. */
export function moveToConceptStage(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  deal: DealRow,
  conceptStage: string,
): AuditEntry | null {
  const key = conceptKeyOf(conceptStage);
  const target = key ? conceptStageOf(db, deal.pipeline_id, key) : undefined;
  if (!target || target.id === deal.stage_id || !conceptControls(db, deal)) {
    return null;
  }
  updateRow(db, 'deals', deal.id, now, {
    stage_id: target.id,
    stage_entered_at: now,
    probability_bps: target.default_probability_bps,
  });
  recordDealEvent(db, {
    dealId: deal.id,
    kind: 'stage',
    fromStageId: deal.stage_id,
    toStageId: target.id,
    actorId: actor.id,
    at: now,
  });
  const after = requireRow<Row>(db, 'deals', deal.id, 'Deal');
  return { recordType: 'deal', recordId: deal.id, before: deal, after };
}

/** Opens one follow-up task for the owner of a deal the concept reports dead; null when it already exists. */
export function openDeadTask(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  deal: DealRow,
  ownerId: string,
): AuditEntry | null {
  const id = crypto.randomUUID();
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO tasks ${SIGHT_CHECKED}
         (id, title, type, owner_id, due_on, company_id, deal_id, system_key, created_by,
          version, created_at, updated_at)
       VALUES (?, ?, 'follow_up', ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      `The Business Banking Concept marked ${deal.name} as dead; review the deal`,
      ownerId,
      configuredToday(),
      deal.company_id,
      deal.id,
      `concept_dead:${deal.id}`,
      actor.id,
      now,
      now,
    );
  if (inserted.changes === 0) {
    return null;
  }
  return {
    recordType: 'task',
    recordId: id,
    before: null,
    after: requireRow<Row>(db, 'tasks', id, 'Task'),
  };
}
