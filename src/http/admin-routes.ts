import { customFieldRoutes } from './custom-field-routes.ts';
import { runCommand } from '../commands/index.ts';
import { page, parseExpectedVersion, readForm, redirect, runForm } from './forms.ts';
import { companyPath, contactPath, dealPath } from './paths.ts';
import { activityPath } from './pages/timeline.ts';
import type { FieldSpec } from './forms.ts';
import { askItPage } from './pages/ask-it.ts';
import { settingsIndexPage } from './pages/settings-index.ts';
import { choiceListAnchor } from './pages/custom-fields.ts';
import { choiceListsPage } from './pages/choices.ts';
import { handoverPage } from './pages/handover.ts';
import { userEditPage } from './pages/user-edit.ts';
import { branchesPage, usersPage } from './pages/users.ts';
import { sightOf } from '../auth/sight.ts';
import type { Route, RouteContext } from './router.ts';

function userAction(command: string, spec: FieldSpec) {
  return async (context: RouteContext) => {
    await runForm(context, command, spec, { id: context.params.id });
    return redirect(`/admin/users/${encodeURIComponent(context.params.id ?? '')}?saved=log`);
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

/** Back to the list the choice belongs to, open, with the "Saved" notice. */
function choiceAction(command: string, spec: Record<string, 'text'>, withId = true) {
  return async (context: RouteContext) => {
    const result = await runForm(context, command, spec, withId ? { id: context.params.id } : {});
    const row = context.db.prepare('SELECT list FROM choice_values WHERE id = ?').get(result.id) as
      { list: string } | undefined;
    const open = row ? choiceListAnchor(row.list) : '';
    return redirect(`/admin/choices?saved=log&open=${encodeURIComponent(open)}#${open}`);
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

async function handoverAction(context: RouteContext) {
  const form = await readForm(context);
  const fromId = context.params.id ?? '';
  await runCommand(context.db, context.actor, {
    command: 'user.handover',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      fromId,
      toId: form.get('toId') ?? '',
      include: form.getAll('include'),
      deactivate: form.has('deactivate'),
    },
    expectedVersion: parseExpectedVersion(form.get('expectedVersion')),
  });
  return redirect(`/admin/users/${encodeURIComponent(fromId)}/handover?done=1`);
}

export const adminRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin',
    access: 'admin',
    handler: (c) => page(settingsIndexPage(c.actor)),
  },
  { method: 'GET', pattern: '/admin/ask-it', access: 'admin', handler: () => page(askItPage()) },
  { method: 'POST', pattern: '/admin/redact/:type/:id', access: 'admin', handler: redactField },
  {
    method: 'GET',
    pattern: '/admin/users/:id/handover',
    access: 'manager',
    handler: (context) =>
      page(
        handoverPage(context.db, context.actor, context.params.id ?? '', context.url.searchParams),
      ),
  },
  {
    method: 'POST',
    pattern: '/admin/users/:id/handover',
    access: 'manager',
    handler: handoverAction,
  },
  ...customFieldRoutes,
  {
    method: 'GET',
    pattern: '/admin/choices',
    access: 'admin',
    handler: (context) =>
      page(choiceListsPage(context.db, context.url.searchParams.get('open') ?? '')),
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
    handler: (context) =>
      page(
        usersPage(
          context.db,
          context.actor,
          (context.url.searchParams.get('q') ?? '').slice(0, 100),
          context.url.searchParams.has('registered'),
        ),
      ),
  },
  {
    method: 'GET',
    pattern: '/admin/users/:id',
    access: 'admin',
    handler: (context) =>
      page(userEditPage(context.db, sightOf(context.db, context.actor), context.params.id ?? '')),
  },
  {
    method: 'POST',
    pattern: '/admin/users/register',
    access: 'admin',
    handler: async (context) => {
      const spec = { email: 'text', displayName: 'text', role: 'text', unitId: 'text' } as const;
      await runForm(context, 'user.preRegister', spec);
      return redirect('/admin/users?registered=1');
    },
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
