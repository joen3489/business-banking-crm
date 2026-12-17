import { sightOf } from '../auth/sight.ts';
import { HIDEABLE_DEAL_FIELDS } from '../domain/hidden-fields.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { copiedPath } from './pages/pipeline-copy-form.ts';
import { pipelineAdminPage } from './pages/pipeline-admin.ts';
import { stageTaskRoutes } from './stage-task-routes.ts';
import type { Route, RouteContext } from './router.ts';

const BACK = '/admin/pipelines';

/** Structure (stages, probabilities, pipelines) is changed by managers and admins. */
function stageAction(command: string, spec: FieldSpec) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, { id: context.params.id });
    return redirect(BACK);
  };
}

export const pipelineRoutes: Route[] = [
  {
    method: 'POST',
    pattern: BACK,
    access: 'manager',
    handler: async (context) => {
      await runForm(context, 'pipeline.create', { name: 'text', kind: 'text' });
      return redirect(BACK);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/rename',
    access: 'manager',
    handler: stageAction('pipeline.rename', { name: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/copy',
    access: 'manager',
    handler: async (context) => {
      const copied = await runForm(
        context,
        'pipeline.copy',
        { name: 'text' },
        {
          id: context.params.id,
        },
      );
      return redirect(copiedPath(copied));
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/archive',
    access: 'manager',
    handler: stageAction('pipeline.archive', {}),
  },
  {
    method: 'GET',
    pattern: BACK,
    access: 'manager',
    handler: (context) =>
      page(
        pipelineAdminPage(context.db, {
          sight: sightOf(context.db, context.actor),
          isAdmin: context.actor.role === 'admin',
        }),
      ),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/stages',
    access: 'manager',
    handler: async (context) => {
      const spec: FieldSpec = {
        name: 'text',
        afterStageId: 'text',
        defaultProbabilityBasisPoints: 'percent',
      };
      await runForm(context, 'pipeline.addStage', spec, { pipelineId: context.params.id });
      return redirect(BACK);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/update',
    access: 'manager',
    handler: stageAction('pipeline.updateStage', {
      name: 'text',
      defaultProbabilityBasisPoints: 'percent',
      stuckAfterDays: 'int',
      guidance: 'text',
    }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/rules',
    access: 'manager',
    handler: async (context) => {
      const products = (await readForm(context)).getAll('products');
      await runForm(
        context,
        'pipeline.setStageRule',
        { field: 'text' },
        {
          stageId: context.params.id,
          products,
        },
      );
      return redirect(BACK);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/fields',
    access: 'manager',
    handler: async (context) => {
      const form = await readForm(context);
      const hidden = HIDEABLE_DEAL_FIELDS.map(([key]) => key).filter((key) =>
        form.has(`hide_${key}`),
      );
      await runForm(context, 'pipeline.hideFields', {}, { id: context.params.id, hidden });
      return redirect(BACK);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/rules/:id/remove',
    access: 'manager',
    handler: stageAction('pipeline.removeStageRule', {}),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/move',
    access: 'manager',
    handler: stageAction('pipeline.moveStage', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/archive',
    access: 'manager',
    handler: stageAction('pipeline.archiveStage', {}),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/unarchive',
    access: 'manager',
    handler: stageAction('pipeline.unarchiveStage', {}),
  },
  ...stageTaskRoutes,
];
