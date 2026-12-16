import { sightOf } from '../auth/sight.ts';
import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { pipelineAdminPage } from './pages/pipeline-admin.ts';
import type { Route, RouteContext } from './router.ts';

const BACK = '/admin/pipelines';

/** Structure (stages, probabilities, pipelines) is the admin's: a manager reads the page only. */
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
    access: 'admin',
    handler: async (context) => {
      await runForm(context, 'pipeline.create', { name: 'text' });
      return redirect(BACK);
    },
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/rename',
    access: 'admin',
    handler: stageAction('pipeline.rename', { name: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/archive',
    access: 'admin',
    handler: stageAction('pipeline.archive', {}),
  },
  {
    method: 'GET',
    pattern: BACK,
    access: 'manager',
    handler: (context) =>
      page(
        pipelineAdminPage(
          context.db,
          sightOf(context.db, context.actor),
          context.actor.role === 'admin',
        ),
      ),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/:id/stages',
    access: 'admin',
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
    access: 'admin',
    handler: stageAction('pipeline.updateStage', {
      name: 'text',
      defaultProbabilityBasisPoints: 'percent',
    }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/move',
    access: 'admin',
    handler: stageAction('pipeline.moveStage', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/archive',
    access: 'admin',
    handler: stageAction('pipeline.archiveStage', {}),
  },
  {
    method: 'POST',
    pattern: '/admin/pipelines/stages/:id/unarchive',
    access: 'admin',
    handler: stageAction('pipeline.unarchiveStage', {}),
  },
];
