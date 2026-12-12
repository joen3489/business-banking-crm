import { z } from 'zod';
import { DEAL_ROLES, LOST_REASONS, PRODUCTS, vocabField } from '../domain/vocab.ts';
import type { Vocabulary } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { MAPPING_KINDS, sourceKey, stageMappingKey } from '../import/mapping-lookup.ts';
import type { MappingKind } from '../import/mapping-lookup.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  findRow,
  idField,
  insertRow,
  outcome,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';
import type { DatabaseSync } from 'node:sqlite';

function requireActive(db: DatabaseSync, kind: 'pipeline' | 'stage', target: string): void {
  const table = kind === 'pipeline' ? 'pipelines' : 'pipeline_stages';
  if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND archived = 0`).get(target)) {
    throw new AppError(400, `Choose an active ${kind}`);
  }
}

/** A target must be a real lost reason, product or active user, so an import never writes a bad value. */
function requireTarget(db: DatabaseSync, kind: MappingKind, target: string): void {
  if (kind === 'pipeline' || kind === 'stage') {
    requireActive(db, kind, target);
    return;
  }
  if (kind === 'owner') {
    const user = db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(target);
    if (!user) {
      throw new AppError(400, 'Choose an active user');
    }
    return;
  }
  const vocabulary =
    ({ product: PRODUCTS, contact_role: DEAL_ROLES } as Record<string, Vocabulary>)[kind] ??
    LOST_REASONS;
  const parsed = vocabField(vocabulary).safeParse(target);
  if (!parsed.success) {
    throw new AppError(400, parsed.error.issues[0]?.message ?? 'Choose a listed value');
  }
}

/** A stage mapping belongs to the pipeline its target stage is in, so the same HubSpot stage can differ per pipeline. */
function storedValue(db: DatabaseSync, kind: MappingKind, sourceValue: string, target: string) {
  if (kind !== 'stage') {
    return sourceKey(sourceValue);
  }
  const stage = db.prepare('SELECT pipeline_id FROM pipeline_stages WHERE id = ?').get(target) as {
    pipeline_id: string;
  };
  return stageMappingKey(stage.pipeline_id, sourceValue);
}

const set = defineCommand({
  schema: z.strictObject({
    kind: z.enum(MAPPING_KINDS as [MappingKind, ...MappingKind[]]),
    sourceValue: z.string().trim().min(1).max(200),
    target: idField,
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    requireTarget(db, input.kind, input.target);
    const value = storedValue(db, input.kind, input.sourceValue, input.target);
    const before =
      (db
        .prepare('SELECT * FROM import_mappings WHERE kind = ? AND source_value = ?')
        .get(input.kind, value) as Row | undefined) ?? null;
    const id = before
      ? before.id
      : insertRow(db, 'import_mappings', now, {
          kind: input.kind,
          source_value: value,
          target: input.target,
        });
    if (before) {
      updateRow(db, 'import_mappings', id, now, { target: input.target });
    }
    return outcome(
      'import_mapping',
      id,
      before,
      requireRow<Row>(db, 'import_mappings', id, 'Mapping'),
    );
  },
});

const remove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  handler: ({ db, input }) => {
    const before = findRow<Row>(db, 'import_mappings', input.id);
    if (!before) {
      throw new AppError(404, 'Mapping not found');
    }
    db.prepare('DELETE FROM import_mappings WHERE id = ?').run(input.id);
    return outcome('import_mapping', input.id, before, null);
  },
});

export const importMappingCommands: CommandRegistry = {
  'importMapping.set': set,
  'importMapping.remove': remove,
};
