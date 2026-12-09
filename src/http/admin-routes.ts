import { page, redirect, runForm } from './forms.ts';
import { branchesPage, usersPage } from './pages/users.ts';
import type { Route, RouteContext } from './router.ts';

function userAction(command: string, spec: Record<string, 'text'>) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, { id: context.params.id });
    return redirect('/admin/users');
  };
}

function branchAction(command: string, withId: boolean) {
  return async (context: RouteContext) => {
    await runForm(context, command, { name: 'text' }, withId ? { id: context.params.id } : {});
    return redirect('/admin/branches');
  };
}

export const adminRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/users',
    access: 'manager',
    handler: (context) => page(usersPage(context.db, context.actor)),
  },
  {
    method: 'POST',
    pattern: '/admin/users/:id/branch',
    access: 'admin',
    handler: userAction('user.setBranch', { branchId: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/users/:id/disable',
    access: 'admin',
    handler: userAction('user.disable', {}),
  },
  {
    method: 'POST',
    pattern: '/admin/users/:id/enable',
    access: 'admin',
    handler: userAction('user.enable', {}),
  },
  {
    method: 'GET',
    pattern: '/admin/branches',
    access: 'manager',
    handler: (context) => page(branchesPage(context.db, context.actor)),
  },
  {
    method: 'POST',
    pattern: '/admin/branches',
    access: 'admin',
    handler: branchAction('branch.create', false),
  },
  {
    method: 'POST',
    pattern: '/admin/branches/:id/rename',
    access: 'admin',
    handler: branchAction('branch.rename', true),
  },
];
