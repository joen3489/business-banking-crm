import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import type { StageRow } from './deal-support.ts';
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

const DEFAULT_STAGE_PROBABILITY_BPS = 5000;
const stageName = z.string().trim().min(1).max(60);
const probability = z.number().int().min(0).max(10000);

/** "Credit approval" becomes "credit_approval": a stage's stable key, made once from its name. */
function keyOf(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')
    .slice(0, 40);
}

function stagesOfPipeline(db: DatabaseSync, pipelineId: string): StageRow[] {
  return db
    .prepare('SELECT * FROM pipeline_stages WHERE pipeline_id = ? ORDER BY position, id')
    .all(pipelineId) as StageRow[];
}

const percent = (bps: number) => `${bps / 100}%`;

/**
 * Chances to close must not fall as a deal advances: each active open stage's probability is at
 * least the one before it. Checked after every change to stages, so the change is refused whole.
 */
function requireRisingProbabilities(db: DatabaseSync, pipelineId: string): void {
  const open = stagesOfPipeline(db, pipelineId).filter(
    (stage) => stage.kind === 'open' && !stage.archived,
  );
  for (let index = 1; index < open.length; index++) {
    const [before, after] = [open[index - 1]!, open[index]!];
    if (after.default_probability_bps < before.default_probability_bps) {
      throw new AppError(
        400,
        `${after.name} (${percent(after.default_probability_bps)}) would come after ${before.name} (${percent(before.default_probability_bps)}). The chance to close cannot go down as stages advance: change a probability or the order.`,
      );
    }
  }
}

/** The open stage a new one goes after: the one named, else the last whose probability is not higher. */
function anchorOf(stages: StageRow[], afterStageId: string | null, probabilityBps: number) {
  if (afterStageId) {
    return stages.find((stage) => stage.id === afterStageId);
  }
  const open = stages.filter((stage) => stage.kind === 'open' && !stage.archived);
  return open.filter((stage) => stage.default_probability_bps <= probabilityBps).at(-1) ?? open[0];
}

const addStage = defineCommand({
  schema: z.strictObject({
    pipelineId: idField,
    name: stageName,
    afterStageId: z
      .string()
      .nullish()
      .transform((value) => value || null),
    defaultProbabilityBasisPoints: probability.nullish(),
  }),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    const pipeline = requireRow<Row & { archived: number }>(
      db,
      'pipelines',
      input.pipelineId,
      'Pipeline',
    );
    if (pipeline.archived) {
      throw new AppError(409, 'This pipeline is archived');
    }
    const key = keyOf(input.name);
    if (!key) {
      throw new AppError(400, 'Give the stage a name with letters or numbers');
    }
    const stages = stagesOfPipeline(db, input.pipelineId);
    if (stages.some((stage) => stage.key === key)) {
      throw new AppError(409, 'That pipeline already has a stage with this name');
    }
    const wanted = input.defaultProbabilityBasisPoints ?? DEFAULT_STAGE_PROBABILITY_BPS;
    const after = anchorOf(stages, input.afterStageId, wanted);
    if (!after || after.kind !== 'open') {
      throw new AppError(400, 'A new stage goes after an open stage of this pipeline');
    }
    const position = after.position + 1;
    db.prepare(
      'UPDATE pipeline_stages SET position = position + 1 WHERE pipeline_id = ? AND position >= ?',
    ).run(input.pipelineId, position);
    const id = insertRow(db, 'pipeline_stages', now, {
      pipeline_id: input.pipelineId,
      key,
      name: input.name,
      position,
      kind: 'open',
      default_probability_bps: wanted,
      built_in: 0,
    });
    requireRisingProbabilities(db, input.pipelineId);
    return reload(db, 'pipeline_stages', 'pipeline_stage', id, null);
  },
});

/** The stage rule columns an update names; one left out keeps its value, and an empty one clears it. */
function stageRuleColumns(input: {
  stuckAfterDays?: number | null;
  guidance?: string | null;
}): Record<string, number | string | null> {
  return {
    ...(input.stuckAfterDays === undefined ? {} : { stuck_after_days: input.stuckAfterDays }),
    ...(input.guidance === undefined ? {} : { guidance: input.guidance || null }),
  };
}

const updateStage = defineCommand({
  schema: z.strictObject({
    id: idField,
    name: stageName,
    defaultProbabilityBasisPoints: probability.nullish(),
    /** Days without activity, or in the stage, before a deal here is stuck; null for the defaults. */
    stuckAfterDays: z.number().int().min(1).max(365).nullish(),
    guidance: z.string().trim().max(500).nullish(),
  }),
  roles: MANAGERS,
  currentVersion: versionOf('pipeline_stages'),
  handler: ({ db, input, now }) => {
    const before = requireRow<StageRow>(db, 'pipeline_stages', input.id, 'Stage');
    const wanted = input.defaultProbabilityBasisPoints ?? before.default_probability_bps;
    if (before.kind !== 'open' && wanted !== before.default_probability_bps) {
      throw new AppError(409, 'The probability of a won or lost stage is fixed');
    }
    updateRow(db, 'pipeline_stages', input.id, now, {
      name: input.name,
      default_probability_bps: wanted,
      ...stageRuleColumns(input),
    });
    requireRisingProbabilities(db, before.pipeline_id);
    return reload(db, 'pipeline_stages', 'pipeline_stage', input.id, before);
  },
});

const moveStage = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: MANAGERS,
  currentVersion: versionOf('pipeline_stages'),
  handler: ({ db, input, now }) => {
    const before = requireRow<StageRow>(db, 'pipeline_stages', input.id, 'Stage');
    const active = stagesOfPipeline(db, before.pipeline_id).filter((stage) => !stage.archived);
    const index = active.findIndex((stage) => stage.id === input.id);
    const target = input.direction === 'up' ? index - 1 : index + 1;
    const other = active[target];
    // The first stage stays first, and won and lost stay last.
    const movable = before.kind === 'open' && index > 0 && target > 0;
    if (!movable || !other || other.kind !== 'open') {
      throw new AppError(409, 'The stage cannot move that way');
    }
    updateRow(db, 'pipeline_stages', other.id, now, { position: before.position });
    updateRow(db, 'pipeline_stages', input.id, now, { position: other.position });
    requireRisingProbabilities(db, before.pipeline_id);
    return reload(db, 'pipeline_stages', 'pipeline_stage', input.id, before);
  },
});

const archiveStage = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('pipeline_stages'),
  handler: ({ db, input, now }) => {
    const before = requireRow<StageRow>(db, 'pipeline_stages', input.id, 'Stage');
    if (before.built_in) {
      throw new AppError(409, 'This stage is built in and cannot be archived');
    }
    const open = db
      .prepare("SELECT count(*) AS n FROM deals WHERE stage_id = ? AND status = 'open'")
      .get(input.id) as { n: number };
    if (open.n > 0) {
      throw new AppError(409, `${open.n} open deal(s) are in this stage; move them first`);
    }
    updateRow(db, 'pipeline_stages', input.id, now, { archived: 1 });
    return reload(db, 'pipeline_stages', 'pipeline_stage', input.id, before);
  },
});

const unarchiveStage = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('pipeline_stages'),
  handler: ({ db, input, now }) => {
    const before = requireRow<StageRow & { pipeline_id: string }>(
      db,
      'pipeline_stages',
      input.id,
      'Stage',
    );
    if (!before.archived) {
      throw new AppError(409, 'This stage is not archived');
    }
    const pipeline = requireRow<Row & { archived: number }>(
      db,
      'pipelines',
      before.pipeline_id,
      'Pipeline',
    );
    if (pipeline.archived) {
      throw new AppError(409, 'This stage belongs to an archived pipeline');
    }
    updateRow(db, 'pipeline_stages', input.id, now, { archived: 0 });
    requireRisingProbabilities(db, before.pipeline_id);
    return reload(db, 'pipeline_stages', 'pipeline_stage', input.id, before);
  },
});

const pipelineName = z.string().trim().min(1).max(60);
/** Concept intake files deals into these pipelines by key, so they stay. */
const INTAKE_PIPELINE_KEYS = ['commercial', 'sba', 'deposits'];
const BUILT_IN_STAGES = [
  { key: 'lead', name: 'Lead', kind: 'open', probability: 1000 },
  { key: 'won', name: 'Won', kind: 'won', probability: 10000 },
  { key: 'lost', name: 'Lost', kind: 'lost', probability: 0 },
] as const;
/** A relationship pipeline starts where the seeded Relationships pipeline does. */
const RELATIONSHIP_STAGES = [
  { key: 'target', name: 'Target', kind: 'open', probability: 1000 },
  { key: 'banking_with_us', name: 'Banking with us', kind: 'won', probability: 10000 },
  { key: 'not_now', name: 'Not now', kind: 'lost', probability: 0 },
] as const;

const createPipeline = defineCommand({
  schema: z.strictObject({
    name: pipelineName,
    kind: z
      .enum(['product', 'relationship'])
      .nullish()
      .transform((value) => value ?? 'product'),
  }),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    const key = keyOf(input.name);
    if (!key) {
      throw new AppError(400, 'Give the pipeline a name with letters or numbers');
    }
    if (db.prepare('SELECT 1 FROM pipelines WHERE key = ?').get(key)) {
      throw new AppError(409, 'There is already a pipeline with this name');
    }
    const last = db.prepare('SELECT max(position) AS position FROM pipelines').get() as {
      position: number | null;
    };
    const id = insertRow(db, 'pipelines', now, {
      key,
      name: input.name,
      position: (last.position ?? -1) + 1,
      kind: input.kind,
    });
    const stages = input.kind === 'relationship' ? RELATIONSHIP_STAGES : BUILT_IN_STAGES;
    stages.forEach((stage, position) => {
      insertRow(db, 'pipeline_stages', now, {
        pipeline_id: id,
        key: stage.key,
        name: stage.name,
        position,
        kind: stage.kind,
        default_probability_bps: stage.probability,
        built_in: 1,
      });
    });
    return reload(db, 'pipelines', 'pipeline', id, null);
  },
});

const renamePipeline = defineCommand({
  schema: z.strictObject({ id: idField, name: pipelineName }),
  roles: MANAGERS,
  currentVersion: versionOf('pipelines'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'pipelines', input.id, 'Pipeline');
    updateRow(db, 'pipelines', input.id, now, { name: input.name });
    return reload(db, 'pipelines', 'pipeline', input.id, before);
  },
});

const archivePipeline = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('pipelines'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row & { key: string; archived: number }>(
      db,
      'pipelines',
      input.id,
      'Pipeline',
    );
    if (INTAKE_PIPELINE_KEYS.includes(before.key)) {
      throw new AppError(
        409,
        'Concept intake files deals here, so this pipeline cannot be archived',
      );
    }
    const open = db
      .prepare("SELECT count(*) AS n FROM deals WHERE pipeline_id = ? AND status = 'open'")
      .get(input.id) as { n: number };
    if (open.n > 0) {
      throw new AppError(
        409,
        `${open.n} open deal(s) are in this pipeline; move or close them first`,
      );
    }
    updateRow(db, 'pipelines', input.id, now, { archived: 1 });
    return reload(db, 'pipelines', 'pipeline', input.id, before);
  },
});

/** B3a: this module's commands, spread into the registry in index.ts. */
export const pipelineCommands: CommandRegistry = {
  'pipeline.create': createPipeline,
  'pipeline.rename': renamePipeline,
  'pipeline.archive': archivePipeline,
  'pipeline.addStage': addStage,
  'pipeline.updateStage': updateStage,
  'pipeline.moveStage': moveStage,
  'pipeline.archiveStage': archiveStage,
  'pipeline.unarchiveStage': unarchiveStage,
};
