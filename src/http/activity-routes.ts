import { sightOf } from '../auth/sight.ts';
import { MANAGERS } from '../commands/shared.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { storedMessagePage } from './pages/mail-message.ts';
import { unlinkEmailPage } from './pages/mail-unlink.ts';
import { newLogPage } from './pages/activity-new.ts';
import { activityPage } from './pages/activity.ts';
import { activitiesPage } from './pages/activity-list.ts';
import { activityPath } from './pages/timeline.ts';
import { WHEN_SHOWN } from './pages/timeline-forms.ts';
import { linkedRecords } from './pages/timeline-links.ts';
import type { Route, RouteContext } from './router.ts';
import { pageReturnTo, withSaved } from './return-to.ts';

const EDIT_SPEC: FieldSpec = {
  occurredAt: 'localTime',
  subject: 'text',
  body: 'text',
  direction: 'text',
  callOutcome: 'text',
  callType: 'text',
  durationMinutes: 'int',
};
const LOG_SPEC: FieldSpec = {
  ...EDIT_SPEC,
  companyId: 'text',
  contactId: 'text',
  dealId: 'text',
  loanId: 'text',
  referralSourceId: 'text',
  followUpWhen: 'text',
  followUpDate: 'text',
  followUpTitle: 'text',
};
const LINK_SPEC: FieldSpec = {
  companyId: 'text',
  contactId: 'text',
  dealId: 'text',
  loanId: 'text',
  referralSourceId: 'text',
};

/**
 * A When left as the form prefilled it (the minute the page opened) is dropped, so the log command
 * stamps the moment of saving; a When the banker changed is kept.
 */
function untouchedWhen(form: URLSearchParams): Record<string, null> {
  const posted = form.get('occurredAt');
  return posted && posted === form.get(WHEN_SHOWN) ? { occurredAt: null } : {};
}

async function logActivity(context: RouteContext) {
  const form = await readForm(context);
  const completeTaskIds = form.getAll('completeTaskId');
  const { id } = await runForm(context, 'activity.log', LOG_SPEC, {
    ...untouchedWhen(form),
    kind: context.params.kind,
    completeTaskIds,
    notifyUserIds: form.getAll('notifyUserIds'),
  });
  const linked = linkedRecords(context.db, sightOf(context.db, context.actor), [id]);
  // Back to the record the form was opened on: the deal, loan or contact it named, in that order.
  const named = (
    ['dealId', 'loanId', 'contactId', 'companyId', 'referralSourceId'] as const
  ).flatMap((key) => linked.filter((link) => link.key === key && link.recordId === form.get(key)));
  const target = named[0] ?? linked[0];
  const asked = pageReturnTo(form);
  if (asked) {
    return redirect(withSaved(asked, 'log'));
  }
  return redirect(target ? `${target.path}?saved=log#timeline` : '/');
}

type ExtraInput = (context: RouteContext) => Record<string, unknown>;

function activityAction(command: string, spec: FieldSpec, extra: ExtraInput = () => ({})) {
  return async (context: RouteContext) => {
    const id = context.params.id!;
    await runForm(context, command, spec, { id, ...extra(context) });
    return redirect(activityPath(id));
  };
}

/** "Notify a colleague" on an activity already logged; back to the activity with a confirmation. */
async function notifyColleagues(context: RouteContext) {
  const id = context.params.id!;
  const form = await readForm(context);
  await runForm(
    context,
    'activity.notify',
    {},
    { activityId: id, userIds: form.getAll('notifyUserIds') },
  );
  return redirect(withSaved(activityPath(id), 'notified'));
}

async function hideActivity(context: RouteContext) {
  const id = context.params.id!;
  await runForm(context, 'activity.hide', { reason: 'text' }, { id });
  const first = linkedRecords(context.db, sightOf(context.db, context.actor), [id])[0];
  const isManager = (MANAGERS as readonly string[]).includes(context.actor.role);
  return redirect(isManager || !first ? activityPath(id) : first.path);
}

/** Takes a logged email off the record whose timeline the button was on, then returns to it. */
async function unlinkEmail(context: RouteContext) {
  const id = context.params.id!;
  const back = linkedRecords(context.db, sightOf(context.db, context.actor), [id]).find(
    (link) => link.linkId === context.params.linkId,
  );
  const form = await readForm(context);
  await runForm(
    context,
    'mail.unlinkMessage',
    {},
    { id, linkId: context.params.linkId, alsoLinkIds: form.getAll('alsoLinkIds') },
  );
  return redirect(back ? `${back.path}#timeline` : '/');
}

export const activityRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/activities',
    handler: (context) => page(activitiesPage(context.db, context.actor, context.url)),
  },
  {
    method: 'GET',
    pattern: '/activities/new',
    access: 'writer',
    handler: (context) => page(newLogPage(context.db, context.actor, context.url)),
  },
  {
    method: 'GET',
    pattern: '/activities/:id',
    handler: (context) => page(activityPage(context.db, context.actor, context.params.id!)),
  },
  {
    method: 'GET',
    pattern: '/activities/:id/message',
    handler: (context) => page(storedMessagePage(context.db, context.actor, context.params.id!)),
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
  {
    method: 'GET',
    pattern: '/activities/:id/links/:linkId/unlink-email',
    access: 'writer',
    handler: (context) =>
      page(unlinkEmailPage(context.db, context.actor, context.params.id!, context.params.linkId!)),
  },
  {
    method: 'POST',
    pattern: '/activities/:id/links/:linkId/unlink-email',
    access: 'writer',
    handler: unlinkEmail,
  },
  {
    method: 'POST',
    pattern: '/activities/:id/notify',
    access: 'writer',
    handler: notifyColleagues,
  },
  { method: 'POST', pattern: '/activities/:id/hide', access: 'writer', handler: hideActivity },
  {
    method: 'POST',
    pattern: '/activities/:id/unhide',
    access: 'manager',
    handler: activityAction('activity.unhide', {}),
  },
];
