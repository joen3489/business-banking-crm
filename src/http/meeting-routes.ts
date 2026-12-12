import { page } from './forms.ts';
import { meetingsPage } from './pages/meetings.ts';
import type { Route } from './router.ts';

export const meetingRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/meetings',
    handler: (context) => page(meetingsPage(context.db, context.actor)),
  },
];
