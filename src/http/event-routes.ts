import { page, redirect, runForm } from './forms.ts';
import { adminEventsPage, eventPage, eventsPage } from './pages/events.ts';
import type { Route } from './router.ts';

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
