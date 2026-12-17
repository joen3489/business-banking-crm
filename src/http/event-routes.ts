import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { followUpDate } from './card-data.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { adminEventsPage, eventPage, eventsPage, peopleMet } from './pages/events.ts';
import { eventPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const EVENT = { name: 'text', heldOn: 'text', location: 'text' } as const;

function adminPost(suffix: string, command: string, spec: Record<string, 'text'>): Route {
  return {
    method: 'POST',
    pattern: `/admin/events/:id/${suffix}`,
    access: 'admin',
    handler: async (context) => {
      await runForm(context, command, spec, { id: context.params.id });
      return redirect('/admin/events');
    },
  };
}

/** One click: the card flow's follow-up (two business days out, "Follow up with <name>") for someone met here. */
async function addFollowUp(context: RouteContext) {
  const eventId = context.params.id ?? '';
  const form = await readForm(context);
  const person = peopleMet(context.db, context.actor, eventId).find(
    (row) => row.contactId === form.get('contactId'),
  );
  if (!person) {
    throw new AppError(404, 'Person not found at this event');
  }
  await runForm(
    context,
    'task.create',
    {},
    {
      title: `Follow up with ${person.name}`,
      type: 'follow_up',
      contactId: person.contactId,
      dueOn: followUpDate(context.db, configuredToday()),
      originEventId: eventId,
    },
  );
  return redirect(`${eventPath(eventId)}?saved=log`);
}

export const eventRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/events',
    handler: (context) => page(eventsPage(context.db, context.actor)),
  },
  {
    method: 'GET',
    pattern: '/events/:id',
    handler: (context) => page(eventPage(context.db, context.actor, context.params.id ?? '')),
  },
  { method: 'POST', pattern: '/events/:id/follow-up', access: 'writer', handler: addFollowUp },
  {
    method: 'GET',
    pattern: '/admin/events',
    access: 'admin',
    handler: (context) => page(adminEventsPage(context.db)),
  },
  adminPost('update', 'event.update', EVENT),
  adminPost('archive', 'event.archive', {}),
  adminPost('restore', 'event.restore', {}),
];
