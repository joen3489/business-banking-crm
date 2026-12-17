import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { configuredDateOf } from '../dates.ts';
import { requireProductInPipeline } from '../domain/products.ts';
import { isRelationshipPipeline } from '../domain/relationships.ts';
import { PRODUCTS, TASK_TYPES, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { addBusinessDays, loadHolidays } from '../sequences/schedule.ts';
import { isHumanActor } from './deal-support.ts';
import type { StageRow } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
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
import { userSeesUnit } from './tasks.ts';

/** The assignee value that means "whoever owns the deal when the task opens". */
export const DEAL_OWNER = 'deal_owner';

export type StageTaskTemplate = Row & {
  stage_id: string;
  title: string;
  task_type: string;
  due_business_days: number;
  assignee: string;
  products: string | null;
  position: number;
  archived_at: string | null;
};

const TABLE = 'stage_task_templates';

const templateFields = {
  title: z.string().trim().min(1, 'Enter a title').max(200),
  taskType: vocabField(TASK_TYPES),
  dueBusinessDays: z
    .number()
    .int()
    .min(0, 'Due must be 0 to 90 business days')
    .max(90, 'Due must be 0 to 90 business days'),
  assignee: z.string().trim().min(1).max(80),
  products: z.array(vocabField(PRODUCTS)).max(50).optional(),
};

/** A stage a deal enters: active, and not the lost stage (a lost deal has no work left). */
function requireTaskStage(db: DatabaseSync, stageId: string): StageRow {
  const stage = requireRow<StageRow>(db, 'pipeline_stages', stageId, 'Stage');
  if (stage.archived) {
    throw new AppError(409, 'This stage is archived');
  }
  if (stage.kind === 'lost') {
    throw new AppError(400, `${stage.name} opens no tasks: a lost deal has no work left`);
  }
  return stage;
}

/** `deal_owner`, or an active user. */
function requireAssignee(db: DatabaseSync, assignee: string): void {
  if (assignee === DEAL_OWNER) {
    return;
  }
  const user = db.prepare('SELECT status FROM users WHERE id = ?').get(assignee) as
    { status: string } | undefined;
  if (!user || user.status === 'disabled') {
    throw new AppError(400, 'Choose the deal owner or an active user');
  }
}

/** Products of the stage's own pipeline, stored comma separated; a relationship pipeline has none. */
function productsOf(db: DatabaseSync, stage: StageRow, products: string[] | undefined) {
  if (!products?.length) {
    return null;
  }
  if (isRelationshipPipeline(db, stage.pipeline_id)) {
    throw new AppError(
      400,
      'A relationship pipeline has no product, so its stage tasks open for every company.',
    );
  }
  for (const key of products) {
    requireProductInPipeline(db, key, stage.pipeline_id);
  }
  return [...new Set(products)].join(',');
}

type TemplateInput = {
  title: string;
  taskType: string;
  dueBusinessDays: number;
  assignee: string;
  products?: string[] | undefined;
};

function templateColumns(db: DatabaseSync, stage: StageRow, input: TemplateInput) {
  requireAssignee(db, input.assignee);
  return {
    title: input.title,
    task_type: input.taskType,
    due_business_days: input.dueBusinessDays,
    assignee: input.assignee,
    products: productsOf(db, stage, input.products),
  };
}

function activeTemplates(db: DatabaseSync, stageId: string): StageTaskTemplate[] {
  return db
    .prepare(
      `SELECT * FROM ${TABLE} WHERE stage_id = ? AND archived_at IS NULL ORDER BY position, id`,
    )
    .all(stageId) as StageTaskTemplate[];
}

function requireTemplate(db: DatabaseSync, id: string): StageTaskTemplate {
  return requireRow<StageTaskTemplate>(db, TABLE, id, 'Stage task');
}

function requireActive(template: StageTaskTemplate): void {
  if (template.archived_at) {
    throw new AppError(409, 'This stage task is archived');
  }
}

const create = defineCommand({
  schema: z.strictObject({ stageId: idField, ...templateFields }),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    const stage = requireTaskStage(db, input.stageId);
    const last = db
      .prepare(`SELECT coalesce(max(position), -1) AS position FROM ${TABLE} WHERE stage_id = ?`)
      .get(stage.id) as { position: number };
    const id = insertRow(db, TABLE, now, {
      stage_id: stage.id,
      ...templateColumns(db, stage, input),
      position: last.position + 1,
    });
    return reload(db, TABLE, 'stage_task_template', id, null);
  },
});

const update = defineCommand({
  schema: z.strictObject({ id: idField, ...templateFields }),
  roles: MANAGERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input, now }) => {
    const before = requireTemplate(db, input.id);
    requireActive(before);
    const stage = requireTaskStage(db, before.stage_id);
    updateRow(db, TABLE, input.id, now, templateColumns(db, stage, input));
    return reload(db, TABLE, 'stage_task_template', input.id, before);
  },
});

const move = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: MANAGERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input, now }) => {
    const before = requireTemplate(db, input.id);
    requireActive(before);
    const siblings = activeTemplates(db, before.stage_id);
    const index = siblings.findIndex((row) => row.id === input.id);
    const target = input.direction === 'up' ? index - 1 : index + 1;
    const other = siblings[target];
    if (!other) {
      throw new AppError(409, 'The task cannot move that way');
    }
    siblings[target] = before;
    siblings[index] = other;
    // Positions are renumbered in list order, so ties left by archiving never stick.
    const related: AuditEntry[] = [];
    siblings.forEach((row, position) => {
      if (row.position === position) {
        return;
      }
      updateRow(db, TABLE, row.id, now, { position });
      if (row.id !== input.id) {
        const after = requireTemplate(db, row.id);
        related.push({ recordType: 'stage_task_template', recordId: row.id, before: row, after });
      }
    });
    return { ...reload(db, TABLE, 'stage_task_template', input.id, before), related };
  },
});

const archive = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input, now }) => {
    const before = requireTemplate(db, input.id);
    requireActive(before);
    // Tasks it already opened stay as they are.
    updateRow(db, TABLE, input.id, now, { archived_at: now });
    return reload(db, TABLE, 'stage_task_template', input.id, before);
  },
});

export type StageTaskDeal = {
  id: string;
  company_id: string;
  product: string;
  owner_id: string | null;
  unit_id: string;
};

/**
 * Who a template's task goes to: the named user while they are active and can see the deal's team,
 * else the deal's owner; null when the deal has no owner (the task waits in the deal's team).
 */
function ownerFor(db: DatabaseSync, template: StageTaskTemplate, deal: StageTaskDeal) {
  if (template.assignee === DEAL_OWNER) {
    return deal.owner_id;
  }
  const user = db.prepare('SELECT status FROM users WHERE id = ?').get(template.assignee) as
    { status: string } | undefined;
  const usable =
    user?.status !== undefined &&
    user.status !== 'disabled' &&
    userSeesUnit(db, template.assignee, deal.unit_id);
  return usable ? template.assignee : deal.owner_id;
}

function appliesTo(template: StageTaskTemplate, product: string): boolean {
  return template.products === null || template.products.split(',').includes(product);
}

type OpenContext = { actorId: string; now: string };

function insertStageTask(
  db: DatabaseSync,
  template: StageTaskTemplate,
  deal: StageTaskDeal,
  values: { dueOn: string; context: OpenContext },
): AuditEntry | null {
  const id = randomUUID();
  const { now, actorId } = values.context;
  const inserted = db
    .prepare(
      `${SIGHT_CHECKED} INSERT OR IGNORE INTO tasks
         (id, title, type, owner_id, due_on, company_id, deal_id, system_key, created_by,
          version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      template.title,
      template.task_type,
      ownerFor(db, template, deal),
      values.dueOn,
      deal.company_id,
      deal.id,
      `stage:${deal.id}:${template.id}`,
      actorId,
      now,
      now,
    );
  if (inserted.changes === 0) {
    return null;
  }
  const after = requireRow<Row>(db, 'tasks', id, 'Task');
  return { recordType: 'task', recordId: id, before: null, after };
}

/**
 * Opens the stage's task templates on a deal that has just entered it, due in business days from
 * today (weekends and the holiday calendar skipped). Each template opens once per deal: moving
 * back and forward adds nothing. Imports and concept intake open none. Returns the opened tasks
 * as audit entries, so the command that moved the deal records them.
 */
export function openStageTasks(
  db: DatabaseSync,
  deal: StageTaskDeal,
  stageId: string,
  context: OpenContext,
): AuditEntry[] {
  if (!isHumanActor(context.actorId)) {
    return [];
  }
  const templates = activeTemplates(db, stageId).filter((row) => appliesTo(row, deal.product));
  if (!templates.length) {
    return [];
  }
  const today = configuredDateOf(context.now);
  const holidays = loadHolidays(db);
  return templates.flatMap((template) => {
    const dueOn = addBusinessDays(today, template.due_business_days, holidays);
    const entry = insertStageTask(db, template, deal, { dueOn, context });
    return entry ? [entry] : [];
  });
}

/** The deal as `openStageTasks` reads it, re-read after the write that moved it. */
export function openStageTasksFor(
  db: DatabaseSync,
  dealId: string,
  context: OpenContext,
): AuditEntry[] {
  const deal = requireRow<StageTaskDeal & Row & { stage_id: string }>(db, 'deals', dealId, 'Deal');
  return openStageTasks(db, deal, deal.stage_id, context);
}

/** Reached from Settings, Pipelines: managers and admins. */
export const stageTaskCommands: CommandRegistry = {
  'stageTask.create': create,
  'stageTask.update': update,
  'stageTask.move': move,
  'stageTask.archive': archive,
};
