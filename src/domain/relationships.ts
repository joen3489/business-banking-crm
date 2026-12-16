import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';

/**
 * Relationship pipelines (migration 0064): a company sits on one once, with no product, while its
 * product deals sit on the product pipelines. A relationship deal's estimate lives in
 * `relationship_size_cents`, so sums of `amount_cents` never count it.
 */
export type PipelineKind = 'product' | 'relationship';

/** A condition on deals aliased `alias`: the deal is on a product pipeline. */
export function productDealSql(alias = 'd'): string {
  return `${alias}.pipeline_id IN (SELECT id FROM pipelines WHERE kind = 'product')`;
}

export function pipelineKindOf(db: DatabaseSync, pipelineId: string): PipelineKind | undefined {
  const row = db.prepare('SELECT kind FROM pipelines WHERE id = ?').get(pipelineId) as
    { kind: PipelineKind } | undefined;
  return row?.kind;
}

export function isRelationshipPipeline(db: DatabaseSync, pipelineId: string): boolean {
  return pipelineKindOf(db, pipelineId) === 'relationship';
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
