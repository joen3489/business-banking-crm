import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { MANAGERS, idField, insertRow, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

type SourcePipeline = Row & { kind: string; hidden_fields: string | null; name: string };
type SourceStage = Row & {
  key: string;
  name: string;
  position: number;
  kind: string;
  default_probability_bps: number;
  built_in: number;
  stuck_after_days: number | null;
  guidance: string | null;
};
type SourceRule = Row & { stage_id: string; field: string; products: string | null };
type SourceTemplate = Row & {
  stage_id: string;
  title: string;
  task_type: string;
  due_business_days: number;
  assignee: string;
  products: string | null;
  position: number;
};

/** What a copy made, so the confirmation can say it. */
export type PipelineCopyResult = {
  id: string;
  version: number;
  stages: number;
  rules: number;
  tasks: number;
  /** Rules and tasks for named products: products belong to one pipeline, so they stay behind. */
  productOnly: number;
};

function pipelineKey(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')
    .slice(0, 40);
}

function newPipeline(
  db: DatabaseSync,
  now: string,
  source: SourcePipeline,
  name: string,
): AuditEntry {
  const key = pipelineKey(name);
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
    name,
    position: (last.position ?? -1) + 1,
    kind: source.kind,
    hidden_fields: source.hidden_fields,
  });
  const after = requireRow<Row>(db, 'pipelines', id, 'Pipeline');
  return { recordType: 'pipeline', recordId: id, before: null, after };
}

/** Each active stage, with its rules for stuck deals and its guidance; the concept link stays behind. */
function copyStages(
  db: DatabaseSync,
  now: string,
  sourceId: string,
  copyId: string,
): Map<string, string> {
  const stages = db
    .prepare(
      'SELECT * FROM pipeline_stages WHERE pipeline_id = ? AND archived = 0 ORDER BY position, id',
    )
    .all(sourceId) as SourceStage[];
  const stageIds = new Map<string, string>();
  for (const stage of stages) {
    const id = insertRow(db, 'pipeline_stages', now, {
      pipeline_id: copyId,
      key: stage.key,
      name: stage.name,
      position: stage.position,
      kind: stage.kind,
      default_probability_bps: stage.default_probability_bps,
      built_in: stage.built_in,
      stuck_after_days: stage.stuck_after_days,
      guidance: stage.guidance,
    });
    stageIds.set(stage.id, id);
  }
  return stageIds;
}

function copyRules(db: DatabaseSync, now: string, stageIds: Map<string, string>) {
  let copied = 0;
  let productOnly = 0;
  for (const [sourceStage, copyStage] of stageIds) {
    const rules = db
      .prepare('SELECT * FROM stage_requirements WHERE stage_id = ? ORDER BY field')
      .all(sourceStage) as SourceRule[];
    for (const rule of rules) {
      if (rule.products) {
        productOnly++;
        continue;
      }
      insertRow(db, 'stage_requirements', now, { stage_id: copyStage, field: rule.field });
      copied++;
    }
  }
  return { copied, productOnly };
}

function copyTemplates(db: DatabaseSync, now: string, stageIds: Map<string, string>) {
  let copied = 0;
  let productOnly = 0;
  for (const [sourceStage, copyStage] of stageIds) {
    const templates = db
      .prepare(
        `SELECT * FROM stage_task_templates WHERE stage_id = ? AND archived_at IS NULL
         ORDER BY position, id`,
      )
      .all(sourceStage) as SourceTemplate[];
    for (const template of templates) {
      if (template.products) {
        productOnly++;
        continue;
      }
      insertRow(db, 'stage_task_templates', now, {
        stage_id: copyStage,
        title: template.title,
        task_type: template.task_type,
        due_business_days: template.due_business_days,
        assignee: template.assignee,
        position: template.position,
      });
      copied++;
    }
  }
  return { copied, productOnly };
}

/**
 * A new pipeline that starts as a copy of another: its active stages with their probabilities,
 * stuck days and guidance, the fields each stage requires, the tasks each stage opens, and the
 * fields the pipeline hides. Deals, products and archived stages stay with the original. Rules and
 * tasks limited to named products stay behind too, since those products belong to the original.
 */
const copyPipeline = defineCommand({
  schema: z.strictObject({ id: idField, name: z.string().trim().min(1).max(60) }),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    const source = requireRow<SourcePipeline>(db, 'pipelines', input.id, 'Pipeline');
    const created = newPipeline(db, now, source, input.name);
    const stageIds = copyStages(db, now, source.id, created.recordId);
    const rules = copyRules(db, now, stageIds);
    const tasks = copyTemplates(db, now, stageIds);
    const result: PipelineCopyResult = {
      id: created.recordId,
      version: 1,
      stages: stageIds.size,
      rules: rules.copied,
      tasks: tasks.copied,
      productOnly: rules.productOnly + tasks.productOnly,
    };
    return {
      ...created,
      after: { ...(created.after as Row), copied_from: source.id, copied: result },
      result,
    };
  },
});

export const pipelineCopyCommands: CommandRegistry = {
  'pipeline.copy': copyPipeline,
};
