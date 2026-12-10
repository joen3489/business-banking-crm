import { page, redirect, runForm } from './forms.ts';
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
  {
    method: 'POST',
    pattern: '/admin/imports/mappings/:kind',
    access: 'admin',
    handler: async (context) => {
      const spec = { sourceValue: 'text', target: 'text' } as const;
      await runForm(context, 'importMapping.set', spec, { kind: context.params.kind });
      return redirect('/admin/imports');
    },
  },
  {
    method: 'POST',
    pattern: '/admin/imports/mappings/:id/remove',
    access: 'admin',
    handler: async (context) => {
      await runForm(context, 'importMapping.remove', {}, { id: context.params.id });
      return redirect('/admin/imports');
    },
  },
];
