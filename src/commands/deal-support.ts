import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { requireRow } from './shared.ts';
import type { Row } from './shared.ts';

export type DealRow = Row & {
  name: string;
  company_id: string;
  pipeline_id: string;
  stage_id: string;
  status: 'open' | 'won' | 'lost';
  product: string;
  requested_amount_cents: number | null;
  amount_cents: number | null;
  closed_amount_cents: number | null;
  probability_bps: number;
  owner_id: string | null;
  unit_id: string;
  forecast_category: string;
};

export type StageRow = Row & {
  pipeline_id: string;
  key: string;
  name: string;
  position: number;
  kind: 'open' | 'won' | 'lost';
  default_probability_bps: number;
  built_in: number;
  archived: number;
};

export type DealEventKind = 'created' | 'stage' | 'owner' | 'amount' | 'reopened';

export type DealEvent = {
  dealId: string;
  kind: DealEventKind;
  fromStageId: string | null;
  toStageId: string | null;
  actorId: string;
  at: string;
};

/** Actors that are not a person: concept intake (`system:`) and importers (`import:`). */
export function isHumanActor(actorId: string): boolean {
  return !actorId.startsWith('system:') && !actorId.startsWith('import:');
}

/**
 * Appends a history row for a deal, snapshotting its status, amount and owner as they are now
 * (a won deal's amount is its closed amount). Call it inside the command handler, after the deal
 * row has been written.
 */
export function recordDealEvent(db: DatabaseSync, event: DealEvent): void {
  const deal = requireRow<DealRow>(db, 'deals', event.dealId, 'Deal');
  const amount = deal.status === 'won' ? deal.closed_amount_cents : deal.amount_cents;
  db.prepare(
    `INSERT INTO deal_events
       (deal_id, kind, from_stage_id, to_stage_id, status, amount_cents, owner_id, actor_id, human, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.dealId,
    event.kind,
    event.fromStageId,
    event.toStageId,
    deal.status,
    amount,
    deal.owner_id,
    event.actorId,
    isHumanActor(event.actorId) ? 1 : 0,
    event.at,
  );
}

/** The stage a new deal starts on: the pipeline's first unarchived open stage. */
export function firstStageOf(db: DatabaseSync, pipelineId: string): StageRow {
  const stage = db
    .prepare(
      `SELECT * FROM pipeline_stages WHERE pipeline_id = ? AND archived = 0 AND kind = 'open'
       ORDER BY position LIMIT 1`,
    )
    .get(pipelineId) as StageRow | undefined;
  if (!stage) {
    throw new AppError(409, 'This pipeline has no open stage to start on');
  }
  return stage;
}

/** An unarchived open stage of the deal's own pipeline; won and lost go through their commands. */
export function openStageOf(db: DatabaseSync, pipelineId: string, stageId: string): StageRow {
  const stage = requireRow<StageRow>(db, 'pipeline_stages', stageId, 'Stage');
  if (stage.pipeline_id !== pipelineId) {
    throw new AppError(400, 'That stage belongs to a different pipeline');
  }
  if (stage.kind !== 'open') {
    throw new AppError(400, 'Use Win or Lose to close a deal');
  }
  if (stage.archived) {
    throw new AppError(400, 'That stage is archived');
  }
  return stage;
}

/** The pipeline's won or lost stage. */
export function closingStageOf(
  db: DatabaseSync,
  pipelineId: string,
  kind: 'won' | 'lost',
): StageRow {
  const stage = db
    .prepare('SELECT * FROM pipeline_stages WHERE pipeline_id = ? AND kind = ? AND archived = 0')
    .get(pipelineId, kind) as StageRow | undefined;
  if (!stage) {
    throw new AppError(409, `This pipeline has no ${kind} stage`);
  }
  return stage;
}

export function requireOpenDeal(deal: DealRow): void {
  if (deal.status !== 'open') {
    throw new AppError(409, `This deal is already ${deal.status}; a manager can reopen it`);
  }
}
