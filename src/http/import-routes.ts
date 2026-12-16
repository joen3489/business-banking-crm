import { AppError } from '../errors.ts';
import { sweepUploads } from '../import/uploads.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { commitStored, failedRowsDownload, uploadAndCheck } from './import-upload-routes.ts';
import { importDetailPage, importsPage } from './pages/import-pages.ts';
import type { Route } from './router.ts';

/** Admin pages for import batches: upload and dry run, commit, undo, and the mapping lists. */
export const importRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/imports',
    access: 'admin',
    handler: (context) => {
      sweepUploads(context.db);
      const { searchParams } = context.url;
      const options = {
        includeEnrichment: searchParams.get('enrichment') === '1',
        notice: searchParams.get('notice'),
      };
      return page(importsPage(context.db, options));
    },
  },
  {
    method: 'POST',
    pattern: '/admin/imports/upload',
    access: 'admin',
    raw: true,
    handler: uploadAndCheck,
  },
  {
    method: 'POST',
    pattern: '/admin/imports/:id/commit',
    access: 'admin',
    handler: async (context) => {
      const form = await readForm(context);
      try {
        return commitStored(context, form);
      } catch (error) {
        if (error instanceof AppError && error.status === 409) {
          const detail = importDetailPage(context.db, context.params.id ?? '', {
            error: error.message,
          });
          return { ...page(detail), status: 409 };
        }
        throw error;
      }
    },
  },
  {
    method: 'POST',
    pattern: '/admin/imports/:id/undo',
    access: 'admin',
    handler: async (context) => {
      const id = context.params.id ?? '';
      try {
        await runForm(context, 'import.undo', {}, { batchId: id });
      } catch (error) {
        if (error instanceof AppError && error.status === 409) {
          return {
            ...page(importDetailPage(context.db, id, { error: error.message })),
            status: 409,
          };
        }
        throw error;
      }
      return redirect(`/admin/imports/${encodeURIComponent(id)}?notice=undone`);
    },
  },
  {
    method: 'GET',
    pattern: '/admin/imports/:id/failed-rows',
    access: 'admin',
    handler: failedRowsDownload,
  },
  {
    method: 'GET',
    pattern: '/admin/imports/:id',
    access: 'admin',
    handler: (context) =>
      page(
        importDetailPage(context.db, context.params.id ?? '', {
          notice: context.url.searchParams.get('notice'),
        }),
      ),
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
