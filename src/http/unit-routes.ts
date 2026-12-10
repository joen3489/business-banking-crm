import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { teamTreePage } from './pages/team-tree.ts';
import { unitsPage } from './pages/units.ts';
import type { Route, RouteContext } from './router.ts';

function teamAction(command: string, spec: FieldSpec, withId = true) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    return redirect('/admin/teams');
  };
}

function post(pattern: string, command: string, spec: FieldSpec, withId = true): Route {
  return { method: 'POST', pattern, access: 'admin', handler: teamAction(command, spec, withId) };
}

export const unitRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/teams',
    access: 'manager',
    handler: (context) => page(teamTreePage(context.db, context.actor)),
  },
  {
    method: 'GET',
    pattern: '/admin/teams',
    access: 'admin',
    handler: (context) => page(unitsPage(context.db)),
  },
  post('/admin/teams', 'unit.create', { name: 'text', parentId: 'text' }, false),
  post(
    '/admin/teams/links',
    'unitLink.set',
    { unitAId: 'text', unitBId: 'text', effect: 'text' },
    false,
  ),
  post('/admin/teams/links/:id/remove', 'unitLink.remove', {}),
  post('/admin/teams/:id/rename', 'unit.rename', { name: 'text' }),
  post('/admin/teams/:id/move', 'unit.move', { parentId: 'text' }),
  post('/admin/teams/:id/wall', 'unit.setSegregated', { segregated: 'flag' }),
  post('/admin/teams/:id/archive', 'unit.archive', {}),
  post('/admin/teams/:id/restore', 'unit.restore', {}),
];
