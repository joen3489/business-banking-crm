import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { customFieldById } from '../domain/custom-fields.ts';
import { isBuiltInRequirement, missingToReach } from '../domain/stage-rules.ts';
import { PRODUCTS, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { isHumanActor } from './deal-support.ts';
import type { StageRow } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  idField,
  insertRow,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type RuleRow = Row & { stage_id: string; field: string; products: string | null };

const fieldKey = z.string().trim().min(1).max(80);
const productsField = z.array(vocabField(PRODUCTS)).max(50).optional();

/**
 * Refuses a forward move or a win while the deal lacks what the stages on the way require, naming
 * each missing field. Concept intake and imports are never blocked; the deal then shows in Missing
 * required fields.
 */
export function requireStageRules(
  db: DatabaseSync,
  actorId: string,
  deal: { id: string; pipeline_id: string; stage_id: string },
  target: { id: string; name: string },
): void {
  if (!isHumanActor(actorId)) {
    return;
  }
  const missing = missingToReach(db, deal, target.id);
  if (missing.length > 0) {
    throw new AppError(400, `Before ${target.name}, fill in: ${missing.join(', ')}.`);
  }
}

/** A stage a requirement can sit on: active, not lost, and not the first stage (deals start there). */
function requireRuleStage(db: DatabaseSync, stageId: string): StageRow {
  const stage = requireRow<StageRow>(db, 'pipeline_stages', stageId, 'Stage');
  if (stage.archived) {
    throw new AppError(409, 'This stage is archived');
  }
  if (stage.kind === 'lost' || (stage.kind === 'open' && stage.built_in)) {
    throw new AppError(400, `${stage.name} cannot require fields: deals start or end there freely`);
  }
  return stage;
}

/** A built-in deal field, or an active deal custom field written `custom:<id>`. */
function requireRequirableField(db: DatabaseSync, field: string): void {
  if (isBuiltInRequirement(field)) {
    return;
  }
  const custom = field.startsWith('custom:') ? customFieldById(db, field.slice(7)) : undefined;
  if (!custom || custom.object !== 'deal' || custom.archived_at) {
    throw new AppError(400, 'Choose a deal field to require');
  }
}

function existingRule(db: DatabaseSync, stageId: string, field: string): RuleRow | undefined {
  return db
    .prepare('SELECT * FROM stage_requirements WHERE stage_id = ? AND field = ?')
    .get(stageId, field) as RuleRow | undefined;
}

const setStageRule = defineCommand({
  schema: z.strictObject({ stageId: idField, field: fieldKey, products: productsField }),
  roles: MANAGERS,
  currentVersion: (db, input) => existingRule(db, input.stageId, input.field)?.version,
  createsWhenMissing: true,
  handler: ({ db, input, now }) => {
    requireRuleStage(db, input.stageId);
    requireRequirableField(db, input.field);
    const products = input.products?.length ? [...new Set(input.products)].join(',') : null;
    const before = existingRule(db, input.stageId, input.field) ?? null;
    if (before) {
      updateRow(db, 'stage_requirements', before.id, now, { products });
      return reload(db, 'stage_requirements', 'stage_requirement', before.id, before);
    }
    const id = insertRow(db, 'stage_requirements', now, {
      stage_id: input.stageId,
      field: input.field,
      products,
    });
    return reload(db, 'stage_requirements', 'stage_requirement', id, null);
  },
});

const removeStageRule = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('stage_requirements'),
  handler: ({ db, input }) => {
    const before = requireRow<RuleRow>(db, 'stage_requirements', input.id, 'Requirement');
    db.prepare('DELETE FROM stage_requirements WHERE id = ?').run(input.id);
    return outcome('stage_requirement', input.id, before, null);
  },
});

export const stageRuleCommands: CommandRegistry = {
  'pipeline.setStageRule': setStageRule,
  'pipeline.removeStageRule': removeStageRule,
};
