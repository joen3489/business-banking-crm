import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';

/**
 * Relationship pipelines (migration 0064): a company sits on one once, with no product, while its
 * product deals sit on the product pipelines. A relationship deal's estimate lives in
 * `relationship_size_cents`, so sums of `amount_cents` never count it.
 */
export type PipelineKind = 'product' | 'relationship';

/**
 * A condition on deals aliased `alias`: the deal is on a product pipeline. The Referrals out
 * pipeline (migration 0070, `referral_out`) is not one: a referral to another department is
 * neither pipeline nor a relationship, so totals, forecasts, win rates and deal goals leave it out.
 */
export function productDealSql(alias = 'd'): string {
  return `${alias}.pipeline_id IN (SELECT id FROM pipelines WHERE kind = 'product' AND referral_out = 0)`;
}

/** A condition on deals aliased `alias`: the deal is on a relationship pipeline. */
export function relationshipDealSql(alias = 'd'): string {
  return `${alias}.pipeline_id IN (SELECT id FROM pipelines WHERE kind = 'relationship')`;
}

/** A condition on deals aliased `alias`: the deal is a referral out to another department. */
export function referralOutDealSql(alias = 'd'): string {
  return `${alias}.pipeline_id IN (SELECT id FROM pipelines WHERE referral_out = 1)`;
}

export function pipelineKindOf(db: DatabaseSync, pipelineId: string): PipelineKind | undefined {
  const row = db.prepare('SELECT kind FROM pipelines WHERE id = ?').get(pipelineId) as
    { kind: PipelineKind } | undefined;
  return row?.kind;
}

export function isRelationshipPipeline(db: DatabaseSync, pipelineId: string): boolean {
  return pipelineKindOf(db, pipelineId) === 'relationship';
}

export function isReferralOutPipeline(db: DatabaseSync, pipelineId: string): boolean {
  const row = db.prepare('SELECT referral_out FROM pipelines WHERE id = ?').get(pipelineId) as
    { referral_out: number } | undefined;
  return row?.referral_out === 1;
}

/** A relationship or a referral out is won without a closed amount. */
export function needsNoAmount(db: DatabaseSync, pipelineId: string): boolean {
  return isRelationshipPipeline(db, pipelineId) || isReferralOutPipeline(db, pipelineId);
}

/** The Referrals out pipeline (migration 0070), or undefined when it is archived. */
export function referralOutPipeline(db: DatabaseSync): string | undefined {
  const row = db
    .prepare(
      'SELECT id FROM pipelines WHERE referral_out = 1 AND archived = 0 ORDER BY position LIMIT 1',
    )
    .get() as { id: string } | undefined;
  return row?.id;
}

/** Unarchived relationship pipelines, in board order. */
export function relationshipPipelines(db: DatabaseSync): { id: string; name: string }[] {
  return db
    .prepare(
      `SELECT id, name FROM pipelines WHERE kind = 'relationship' AND archived = 0
       ORDER BY position`,
    )
    .all() as { id: string; name: string }[];
}

/** A product deal names a product; a relationship deal names none. */
export function requireProductForKind(db: DatabaseSync, product: string, pipelineId: string): void {
  const relationship = isRelationshipPipeline(db, pipelineId);
  if (relationship && product !== '') {
    throw new AppError(
      400,
      'A relationship pipeline has no products. Start the relationship from the company page.',
    );
  }
  if (!relationship && product === '') {
    throw new AppError(400, 'Choose a product');
  }
}
