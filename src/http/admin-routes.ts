import { customFieldRoutes } from './custom-field-routes.ts';
import { runCommand } from '../commands/index.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { companyPath, contactPath, dealPath } from './paths.ts';
import { activityPath } from './pages/timeline.ts';
import type { FieldSpec } from './forms.ts';
import { choiceListsPage } from './pages/choices.ts';
import { branchesPage, usersPage } from './pages/users.ts';
import type { Route, RouteContext } from './router.ts';

function userAction(command: string, spec: FieldSpec) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, { id: context.params.id });
    return redirect('/admin/users');
  };
}

function branchAction(
  command: string,
  withId: boolean,
  spec: Record<string, 'text'> = { name: 'text' },
) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    return redirect('/admin/branches');
  };
}

function choiceAction(command: string, spec: Record<string, 'text'>, withId = true) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    return redirect('/admin/choices');
  };
}

const REDACT_BACK: Record<string, (id: string) => string> = {
  activity: activityPath,
  company: companyPath,
  contact: contactPath,
  deal: dealPath,
};

/** `custom:<field id>` names a custom value; anything else is a column of the record. */
async function redactField(context: RouteContext) {
  const { type = '', id = '' } = context.params;
  const form = await readForm(context);
  const field = form.get('field') ?? '';
  const custom = field.startsWith('custom:');
  await runCommand(context.db, context.actor, {
    command: 'record.redact',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      recordType: custom ? 'custom_value' : type,
      recordId: id,
      field: custom ? field.slice('custom:'.length) : field,
      reason: form.get('reason') ?? '',
    },
  });
  return redirect(REDACT_BACK[type]?.(id) ?? '/');
}

export const adminRoutes: Route[] = [
  { method: 'POST', pattern: '/admin/redact/:type/:id', access: 'admin', handler: redactField },
  ...customFieldRoutes,
  {
    method: 'GET',
    pattern: '/admin/choices',
    access: 'admin',
    handler: (context) => page(choiceListsPage(context.db)),
  },
  {
    method: 'POST',
    pattern: '/admin/choices',
    access: 'admin',
    handler: choiceAction('choice.add', { list: 'text', label: 'text' }, false),
  },
  {
    method: 'POST',
    pattern: '/admin/choices/:id/relabel',
    access: 'admin',
    handler: choiceAction('choice.relabel', { label: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/choices/:id/move',
    access: 'admin',
    handler: choiceAction('choice.move', { direction: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/admin/choices/:id/archive',
    access: 'admin',
    handler: choiceAction('choice.archive', {}),
  },
  {
    method: 'POST',
    pattern: '/admin/choices/:id/restore',
    access: 'admin',
    handler: choiceAction('choice.restore', {}),
  },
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
    pattern: '/admin/users/:id/team',
    access: 'admin',
    handler: userAction('user.setUnit', { unitId: 'text', moveBook: 'flag' }),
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
  {
    method: 'POST',
    pattern: '/admin/branches/:id/archive',
    access: 'admin',
    handler: branchAction('branch.archive', true, {}),
  },
  {
    method: 'POST',
    pattern: '/admin/branches/:id/restore',
    access: 'admin',
    handler: branchAction('branch.restore', true, {}),
  },
];
