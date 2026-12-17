import type { DatabaseSync } from 'node:sqlite';
import { DEAL_OWNER } from '../../commands/stage-tasks.ts';
import type { StageTaskTemplate } from '../../commands/stage-tasks.ts';
import { productNames } from '../../domain/custom-fields.ts';
import { pipelineProducts } from '../../domain/products.ts';
import { TASK_TYPES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textField, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';

/** The stage columns the task list reads. */
export type StageTaskView = {
  id: string;
  name: string;
  kind: string;
  pipeline_id?: string;
  pipeline_kind?: string;
};

const BASE = '/admin/pipelines/tasks';

/** Deals enter every stage but Lost: the first one on creation, the won one on a win. */
export function opensTasks(stage: StageTaskView): boolean {
  return stage.kind !== 'lost';
}

function templatesOf(db: DatabaseSync, stageId: string): StageTaskTemplate[] {
  return db
    .prepare(
      `SELECT * FROM stage_task_templates WHERE stage_id = ? AND archived_at IS NULL
       ORDER BY position, id`,
    )
    .all(stageId) as StageTaskTemplate[];
}

/** The deal owner first, then every active user by name. */
function assigneeOptions(db: DatabaseSync): Option[] {
  const users = db
    .prepare(
      `SELECT id, display_name FROM users WHERE status <> 'disabled'
       ORDER BY display_name COLLATE NOCASE, id`,
    )
    .all() as { id: string; display_name: string }[];
  return [
    [DEAL_OWNER, 'The deal owner'],
    ...users.map((user) => [user.id, user.display_name] as const),
  ];
}

function assigneeName(db: DatabaseSync, assignee: string): string {
  if (assignee === DEAL_OWNER) {
    return 'the deal owner';
  }
  const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(assignee) as
    { display_name: string } | undefined;
  return user?.display_name ?? 'a removed user';
}

function dueText(days: number): string {
  if (days === 0) {
    return 'due the day it opens';
  }
  return `due in ${days} business day${days === 1 ? '' : 's'}`;
}

type Values = Pick<
  StageTaskTemplate,
  'title' | 'task_type' | 'due_business_days' | 'assignee' | 'products'
>;

const BLANK: Values = {
  title: '',
  task_type: 'document_request',
  due_business_days: 2,
  assignee: DEAL_OWNER,
  products: null,
};

/** The template form; a relationship pipeline's stage has no product limit. */
function templateFields(db: DatabaseSync, stage: StageTaskView, values: Values): SafeHtml[] {
  const fields = [
    textField('Task', 'title', values.title, { required: true, max: 200 }),
    selectField('Type', 'taskType', vocabOptions(TASK_TYPES, values.task_type), values.task_type),
    textField('Due in (business days, 0 to 90)', 'dueBusinessDays', values.due_business_days, {
      required: true,
      max: 2,
      inputmode: 'numeric',
    }),
    selectField('Assign to', 'assignee', assigneeOptions(db), values.assignee),
  ];
  if (stage.pipeline_kind !== 'relationship' && stage.pipeline_id) {
    const chosen = values.products ? values.products.split(',') : [];
    const offered = [...pipelineProducts(db, stage.pipeline_id)];
    fields.push(
      selectField(
        'Only for products (none chosen: all)',
        'products',
        offered,
        chosen,
        undefined,
        true,
      ),
    );
  }
  return fields;
}

/** "Document request · due in 5 business days · to the deal owner · SBA 7(a) only". */
function templateLine(db: DatabaseSync, template: StageTaskTemplate): string {
  const parts = [
    labelOf(TASK_TYPES, template.task_type),
    dueText(template.due_business_days),
    `to ${assigneeName(db, template.assignee)}`,
    template.products ? `${productNames(template.products)} only` : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

function templateItem(
  db: DatabaseSync,
  stage: StageTaskView,
  template: StageTaskTemplate,
): SafeHtml {
  const base = `${BASE}/${encodeURIComponent(template.id)}`;
  const direction = (value: string) =>
    html`<input type="hidden" name="direction" value="${value}" />`;
  const edit = addDetails({
    id: `task-${template.id}`,
    summary: 'Edit',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', templateFields(db, stage, template), template.version),
  });
  const small = { small: true };
  return html`<li>
    <strong>${template.title}</strong>
    <span class="sub">${templateLine(db, template)}</span>
    <div class="actions">
      ${edit} ${postForm(`${base}/move`, 'Up', [direction('up')], template.version, small)}
      ${postForm(`${base}/move`, 'Down', [direction('down')], template.version, small)}
      ${postForm(`${base}/archive`, 'Archive', [], template.version, {
        confirmText:
          'New deals entering the stage no longer get this task. Tasks it already opened stay as they are.',
      })}
    </div>
  </li>`;
}

/** The anchor the stage's task list carries; a write returns there with the list open. */
export const stageTasksAnchor = (stageId: string): string => `tasks-${stageId}`;

/**
 * "Tasks opened on entering this stage": the stage's templates, each with Edit, Up, Down and
 * Archive, and the form to add one.
 */
export function stageTasksBlock(db: DatabaseSync, stage: StageTaskView): SafeHtml | '' {
  if (!opensTasks(stage)) {
    return '';
  }
  const templates = templatesOf(db, stage.id);
  const action = `/admin/pipelines/stages/${encodeURIComponent(stage.id)}/tasks`;
  const list = templates.length
    ? html`<ul class="stage-tasks">
        ${templates.map((template) => templateItem(db, stage, template))}
      </ul>`
    : html`<p class="muted">No tasks open here yet.</p>`;
  return addDetails({
    id: stageTasksAnchor(stage.id),
    summary: `Tasks opened on entering this stage (${templates.length})`,
    formAction: action,
    body: html`${list}
      <h4>Add a task</h4>
      ${postForm(action, 'Add task', templateFields(db, stage, BLANK))}`,
  });
}
