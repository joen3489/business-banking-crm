import { page, redirect, runForm } from './forms.ts';
import { concentrationLimitsPage } from './pages/concentration-limits.ts';
import type { Route } from './router.ts';

/** Settings, Concentration limits: managers and admins, like the command behind it. */
export const concentrationRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/concentration',
    access: 'manager',
    handler: (context) => page(concentrationLimitsPage(context.db)),
  },
  {
    method: 'POST',
    pattern: '/admin/concentration/:dimension/:key',
    access: 'manager',
    handler: async (context) => {
      await runForm(
        context,
        'concentrationLimit.set',
        { limitCents: 'dollars' },
        { dimension: context.params.dimension ?? '', groupKey: context.params.key ?? '' },
      );
      return redirect('/admin/concentration?saved=concentration-limit');
    },
  },
];
