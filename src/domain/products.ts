import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import type { Vocabulary } from './choices.ts';
import { labelOf } from './vocab.ts';

/** One product of the catalog (migration 0059). `key` is what deals, loans and goals store. */
export type ProductRow = {
  id: string;
  key: string;
  label: string;
  family: string;
  pipeline_id: string;
  pipeline_name: string;
  amount_meaning: string;
  is_lending: number;
  position: number;
  locked: number;
  archived_at: string | null;
  version: number;
};

export const AMOUNT_MEANINGS: Vocabulary = [
  ['loan_amount', 'Loan amount'],
  ['expected_balance', 'Expected balance'],
  ['annual_volume', 'Annual volume'],
  ['annual_fees', 'Annual fees'],
];

/** What the deal amount means for a product, as the amount field's hover tip says it. */
export const AMOUNT_TIPS: Record<string, string> = {
  loan_amount: 'The amount the member asks to borrow.',
  expected_balance: 'The balance the member is expected to keep with us.',
  annual_volume: 'The yearly card spend or card sales expected to run through us.',
  annual_fees: 'The yearly fees the service is expected to bring in.',
};

/** Every product, archived ones included, in catalog order, with its pipeline's name. */
export function productRows(db: DatabaseSync): ProductRow[] {
  return db
    .prepare(
      `SELECT p.*, pl.name AS pipeline_name FROM products p
       JOIN pipelines pl ON pl.id = p.pipeline_id ORDER BY p.position, p.key`,
    )
    .all() as ProductRow[];
}

export function productOf(db: DatabaseSync, key: string | null): ProductRow | undefined {
  return productRows(db).find((row) => row.key === key);
}

/**
 * Lending products show loan terms and offer to book a loan; an unknown key counts as lending, and
 * no product (a relationship deal) does not.
 */
export function isLendingProduct(db: DatabaseSync, key: string | null): boolean {
  if (key === '') {
    return false;
  }
  return (productOf(db, key)?.is_lending ?? 1) === 1;
}

/** "Loan amount", "Expected balance", "Annual volume" or "Annual fees" for a product's deal amount. */
export function amountMeaningOf(db: DatabaseSync, key: string | null): string {
  return productOf(db, key)?.amount_meaning ?? 'loan_amount';
}

export function amountLabelOf(db: DatabaseSync, key: string | null): string {
  return labelOf(AMOUNT_MEANINGS, amountMeaningOf(db, key));
}

/** A pipeline's active products, plus the record's own product when it is archived or elsewhere. */
export function pipelineProducts(
  db: DatabaseSync,
  pipelineId: string,
  current?: string | null,
): Vocabulary {
  const rows = productRows(db);
  const offered = rows.filter((row) => row.pipeline_id === pipelineId && !row.archived_at);
  const kept = rows.find((row) => row.key === current);
  const options = offered.map((row) => [row.key, row.label] as const);
  if (kept && !offered.includes(kept)) {
    return [...options, [kept.key, `${kept.label} (${kept.archived_at ? 'archived' : 'kept'})`]];
  }
  return options;
}

/** The first active product of a family on a product pipeline, for a "Start a deal" on an empty family. */
export function firstProductOfFamily(db: DatabaseSync, family: string): string {
  const row = db
    .prepare(
      `SELECT p.key FROM products p JOIN pipelines pl ON pl.id = p.pipeline_id
       WHERE p.family = ? AND p.archived_at IS NULL AND pl.archived = 0 AND pl.kind = 'product'
       ORDER BY p.position, p.key LIMIT 1`,
    )
    .get(family) as { key: string } | undefined;
  return row?.key ?? '';
}

/** The first active product of a pipeline, for a deal opened without one. */
export function defaultProductOf(db: DatabaseSync, pipelineId: string): string {
  const first = pipelineProducts(db, pipelineId)[0];
  if (!first) {
    throw new AppError(400, 'This pipeline has no products yet. An admin adds them in Settings.');
  }
  return first[0];
}

/** A deal's product must belong to the deal's pipeline; a plain 400 says which pipeline it is in. */
export function requireProductInPipeline(db: DatabaseSync, key: string, pipelineId: string): void {
  const product = productOf(db, key);
  if (!product || product.pipeline_id === pipelineId) {
    return;
  }
  throw new AppError(
    400,
    `"${product.label}" belongs to the ${product.pipeline_name} pipeline. Choose one of this pipeline's products.`,
  );
}
