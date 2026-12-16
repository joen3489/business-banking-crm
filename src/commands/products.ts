import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { clearChoiceCache } from '../domain/choices.ts';
import { PRODUCT_FAMILIES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { slugOf } from './choices.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type ProductRecord = Row & {
  key: string;
  label: string;
  family: string;
  pipeline_id: string;
  position: number;
  locked: number;
  archived_at: string | null;
};

const details = {
  label: z.string().trim().min(1).max(100),
  family: vocabField(PRODUCT_FAMILIES),
  pipelineId: idField,
  amountMeaning: z.enum(['loan_amount', 'expected_balance', 'annual_volume', 'annual_fees']),
  isLending: z.boolean(),
};

function requireProduct(db: DatabaseSync, id: string): ProductRecord {
  return requireRow<ProductRecord>(db, 'products', id, 'Product');
}

function requireOpenPipeline(db: DatabaseSync, pipelineId: string): void {
  const pipeline = requireRow<Row & { archived: number; kind: string }>(
    db,
    'pipelines',
    pipelineId,
    'Pipeline',
  );
  if (pipeline.archived) {
    throw new AppError(409, 'This pipeline is archived');
  }
  if (pipeline.kind === 'relationship') {
    throw new AppError(400, 'A relationship pipeline has no products. Choose a product pipeline.');
  }
}

function lastPosition(db: DatabaseSync): number {
  const last = db.prepare('SELECT max(position) AS position FROM products').get() as {
    position: number | null;
  };
  return last.position ?? -1;
}

function finish(db: DatabaseSync, id: string, before: ProductRecord | null) {
  clearChoiceCache(db);
  return reload(db, 'products', 'product', id, before);
}

const createProduct = defineCommand({
  schema: z.strictObject(details),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    requireOpenPipeline(db, input.pipelineId);
    const key = slugOf(input.label);
    if (!key) {
      throw new AppError(400, 'Give the product a name with letters or numbers');
    }
    const taken = db.prepare('SELECT archived_at FROM products WHERE key = ?').get(key) as
      { archived_at: string | null } | undefined;
    if (taken) {
      const hint = taken.archived_at ? ' It is archived; restore it instead.' : '';
      throw new AppError(409, `There is already a product named like that.${hint}`);
    }
    const id = insertRow(db, 'products', now, {
      key,
      label: input.label,
      family: input.family,
      pipeline_id: input.pipelineId,
      amount_meaning: input.amountMeaning,
      is_lending: input.isLending ? 1 : 0,
      position: lastPosition(db) + 1,
      locked: 0,
    });
    return finish(db, id, null);
  },
});

const updateProduct = defineCommand({
  schema: z.strictObject({ id: idField, ...details }),
  roles: MANAGERS,
  currentVersion: versionOf('products'),
  handler: ({ db, input, now }) => {
    const before = requireProduct(db, input.id);
    if (input.pipelineId !== before.pipeline_id) {
      if (before.locked) {
        throw new AppError(409, `Concept intake files "${before.label}" into its pipeline`);
      }
      requireOpenPipeline(db, input.pipelineId);
    }
    updateRow(db, 'products', input.id, now, {
      label: input.label,
      family: input.family,
      pipeline_id: input.pipelineId,
      amount_meaning: input.amountMeaning,
      is_lending: input.isLending ? 1 : 0,
    });
    return finish(db, input.id, before);
  },
});

/** Up or down among the active products of the same family, the way Settings, Products groups them. */
const moveProduct = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: MANAGERS,
  currentVersion: versionOf('products'),
  handler: ({ db, input, now }) => {
    const before = requireProduct(db, input.id);
    const family = db
      .prepare(
        `SELECT * FROM products WHERE family = ? AND archived_at IS NULL ORDER BY position, key`,
      )
      .all(before.family) as ProductRecord[];
    const index = family.findIndex((row) => row.id === input.id);
    const other = family[input.direction === 'up' ? index - 1 : index + 1];
    if (index < 0 || !other) {
      throw new AppError(409, 'The product cannot move that way');
    }
    updateRow(db, 'products', other.id, now, { position: before.position });
    updateRow(db, 'products', input.id, now, { position: other.position });
    return finish(db, input.id, before);
  },
});

const archiveProduct = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('products'),
  handler: ({ db, input, now }) => {
    const before = requireProduct(db, input.id);
    if (before.locked) {
      throw new AppError(
        409,
        `"${before.label}" is used by concept intake and cannot be archived; it can be renamed`,
      );
    }
    if (before.archived_at) {
      throw new AppError(409, 'This product is already archived');
    }
    updateRow(db, 'products', input.id, now, { archived_at: now });
    return finish(db, input.id, before);
  },
});

const restoreProduct = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('products'),
  handler: ({ db, input, now }) => {
    const before = requireProduct(db, input.id);
    if (!before.archived_at) {
      throw new AppError(409, 'This product is not archived');
    }
    updateRow(db, 'products', input.id, now, {
      archived_at: null,
      position: lastPosition(db) + 1,
    });
    return finish(db, input.id, before);
  },
});

export const productCommands: CommandRegistry = {
  'product.create': createProduct,
  'product.update': updateProduct,
  'product.move': moveProduct,
  'product.archive': archiveProduct,
  'product.restore': restoreProduct,
};
