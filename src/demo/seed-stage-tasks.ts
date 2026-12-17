/** Demo stage task templates, made through the real command after every demo deal is in place. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Template = {
  pipeline: string;
  stage: string;
  title: string;
  taskType: string;
  dueBusinessDays: number;
  products?: string[];
};

const TEMPLATES: readonly Template[] = [
  {
    pipeline: 'sba',
    stage: 'application',
    title: 'Collect three years of business tax returns',
    taskType: 'document_request',
    dueBusinessDays: 5,
    products: ['sba_7a'],
  },
  {
    pipeline: 'sba',
    stage: 'application',
    title: 'Send the SBA needs list',
    taskType: 'email',
    dueBusinessDays: 1,
  },
  {
    pipeline: 'sba',
    stage: 'underwriting',
    title: 'Order the appraisal',
    taskType: 'other',
    dueBusinessDays: 3,
  },
  {
    pipeline: 'sba',
    stage: 'funded',
    title: 'Send the welcome packet',
    taskType: 'email',
    dueBusinessDays: 2,
  },
  {
    pipeline: 'deposits',
    stage: 'onboarding',
    title: 'Set up online banking users',
    taskType: 'call',
    dueBusinessDays: 3,
  },
  {
    pipeline: 'relationships',
    stage: 'discovery',
    title: 'Plan the first relationship review',
    taskType: 'follow_up',
    dueBusinessDays: 10,
  },
];

function stageIdOf(db: DatabaseSync, pipeline: string, stage: string): string | undefined {
  const row = db
    .prepare(
      `SELECT s.id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.key = ? AND s.key = ? AND s.archived = 0`,
    )
    .get(pipeline, stage) as { id: string } | undefined;
  return row?.id;
}

/** A manager's playbook: the tasks SBA, deposit and relationship stages open on entry. */
export function seedStageTasks(db: DatabaseSync, manager: Actor): void {
  for (const template of TEMPLATES) {
    const stageId = stageIdOf(db, template.pipeline, template.stage);
    if (!stageId) {
      continue;
    }
    runCommand(db, manager, {
      command: 'stageTask.create',
      idempotencyKey: randomUUID(),
      input: {
        stageId,
        title: template.title,
        taskType: template.taskType,
        dueBusinessDays: template.dueBusinessDays,
        assignee: 'deal_owner',
        products: template.products,
      },
    });
  }
}
