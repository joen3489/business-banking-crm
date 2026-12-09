import { page } from './forms.ts';
import { importDetailPage, importsPage } from './pages/import-pages.ts';
import type { Route } from './router.ts';

/** B11: admin pages for import batches. Batches are started from the command line, not from here. */
export const importRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/imports',
    access: 'admin',
    handler: (context) => page(importsPage(context.db)),
  },
  {
    method: 'GET',
    pattern: '/admin/imports/:id',
    access: 'admin',
    handler: (context) => page(importDetailPage(context.db, context.params.id ?? '')),
  },
];
