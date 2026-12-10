import { configuredToday } from '../dates.ts';
import { page } from './forms.ts';
import { listParams } from './list-defaults.ts';
import { keyDateQuery, keyDatesPage } from './pages/key-dates.ts';
import type { Route } from './router.ts';

/** B6: this module's routes, spread into the route table in routes.ts. */
export const keyDateRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/key-dates',
    handler: (context) =>
      page(
        keyDatesPage(
          context.db,
          context.actor,
          configuredToday(),
          keyDateQuery(listParams(context, 'key-dates', 'owner')),
        ),
      ),
  },
];
