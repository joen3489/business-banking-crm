import { requireRow } from '../commands/shared.ts';
import { readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { stageTasksAnchor } from './pages/pipeline-admin-tasks.ts';
import type { Route, RouteContext } from './router.ts';

const TEMPLATE: FieldSpec = {
  title: 'text',
  taskType: 'text',
  dueBusinessDays: 'int',
  assignee: 'text',
};

/** Back on Settings, Pipelines with "Saved." and the stage's task list open. */
function backToStage(stageId: string) {
  const anchor = stageTasksAnchor(stageId);
  return redirect(`/admin/pipelines?saved=log&add=${encodeURIComponent(anchor)}#${anchor}`);
}

function stageOfTemplate(context: RouteContext): string {
  const id = context.params.id ?? '';
  return requireRow<{ id: string; version: number; stage_id: string }>(
    context.db,
    'stage_task_templates',
    id,
    'Stage task',
  ).stage_id;
}

/** A change to one template: the form's fields, then back to its stage. */
function templateAction(command: string, spec: FieldSpec, withProducts = false) {
  return async (context: RouteContext) => {
    const stageId = stageOfTemplate(context);
    const products = withProducts ? { products: (await readForm(context)).getAll('products') } : {};
    await runForm(context, command, spec, { id: context.params.id, ...products });
    return backToStage(stageId);
  };
}

/** Stage task templates on Settings, Pipelines: managers and admins. */
export const stageTaskRoutes: Route[] = [
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/tasks',
    access: 'manager',
    handler: async (context) => {
      const stageId = context.params.id ?? '';
      const products = (await readForm(context)).getAll('products');
      await runForm(context, 'stageTask.create', TEMPLATE, { stageId, products });
      return backToStage(stageId);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/tasks/:id/update',
    access: 'manager',
    handler: templateAction('stageTask.update', TEMPLATE, true),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/tasks/:id/move',
    access: 'manager',
    handler: templateAction('stageTask.move', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/tasks/:id/archive',
    access: 'manager',
    handler: templateAction('stageTask.archive', {}),
  },
];
