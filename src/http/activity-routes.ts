import { MANAGERS } from '../commands/shared.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { activityPage } from './pages/activity.ts';
import { activityPath, linkedRecords } from './pages/timeline.ts';
import type { Route, RouteContext } from './router.ts';

const EDIT_SPEC: FieldSpec = {
  occurredAt: 'localTime',
  subject: 'text',
  body: 'text',
  direction: 'text',
  callOutcome: 'text',
  durationMinutes: 'int',
};
const LOG_SPEC: FieldSpec = {
  ...EDIT_SPEC,
  companyId: 'text',
  contactId: 'text',
  dealId: 'text',
  loanId: 'text',
  followUpWhen: 'text',
  followUpDate: 'text',
  followUpTitle: 'text',
};
const LINK_SPEC: FieldSpec = {
  companyId: 'text',
  contactId: 'text',
  dealId: 'text',
  loanId: 'text',
};

async function logActivity(context: RouteContext) {
  const form = await readForm(context);
  const completeTaskIds = form.getAll('completeTaskId');
  const { id } = await runForm(context, 'activity.log', LOG_SPEC, {
    kind: context.params.kind,
    completeTaskIds,
  });
  const first = linkedRecords(context.db, [id])[0];
  return redirect(first ? `${first.path}#timeline` : '/');
}

type ExtraInput = (context: RouteContext) => Record<string, unknown>;

function activityAction(command: string, spec: FieldSpec, extra: ExtraInput = () => ({})) {
  return async (context: RouteContext) => {
    const id = context.params.id!;
    await runForm(context, command, spec, { id, ...extra(context) });
    return redirect(activityPath(id));
  };
}

async function hideActivity(context: RouteContext) {
  const id = context.params.id!;
  await runForm(context, 'activity.hide', { reason: 'text' }, { id });
  const first = linkedRecords(context.db, [id])[0];
  const isManager = (MANAGERS as readonly string[]).includes(context.actor.role);
  return redirect(isManager || !first ? activityPath(id) : first.path);
}

export const activityRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/activities/:id',
    handler: (context) => page(activityPage(context.db, context.actor, context.params.id!)),
  },
  { method: 'POST', pattern: '/activities/log/:kind', access: 'writer', handler: logActivity },
  {
    method: 'POST',
    pattern: '/activities/:id/update',
    access: 'writer',
    handler: activityAction('activity.update', EDIT_SPEC),
  },
  {
    method: 'POST',
    pattern: '/activities/:id/link',
    access: 'writer',
    handler: activityAction('activity.link', LINK_SPEC),
  },
  {
    method: 'POST',
    pattern: '/activities/:id/links/:linkId/unlink',
    access: 'writer',
    handler: activityAction('activity.unlink', {}, (context) => ({
      linkId: context.params.linkId,
    })),
  },
  { method: 'POST', pattern: '/activities/:id/hide', access: 'writer', handler: hideActivity },
  {
    method: 'POST',
    pattern: '/activities/:id/unhide',
    access: 'manager',
    handler: activityAction('activity.unhide', {}),
  },
];
