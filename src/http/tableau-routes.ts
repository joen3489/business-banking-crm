import { AppError } from '../errors.ts';
import { findFeed } from '../tableau/feeds.ts';
import { clientFor } from '../tableau/runner.ts';
import { syncFeed } from '../tableau/sync.ts';
import type { TableauRuntime } from '../tableau/runner.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { tableauFeedPage } from './pages/tableau-feed-page.ts';
import {
  tableauEditFeedPage,
  tableauHomePage,
  tableauNewFeedPage,
  tableauViewsPage,
} from './pages/tableau-pages.ts';
import type { RouteContext } from './router.ts';
import type { Route } from './router.ts';
import { feedInput } from './tableau-form.ts';

const BASE = '/admin/tableau';

function runtimeOf(context: RouteContext): TableauRuntime {
  const runtime = context.auth.tableau;
  if (!runtime) {
    throw new AppError(404, 'Tableau is not turned on');
  }
  return runtime;
}

function feedOf(context: RouteContext) {
  const feed = findFeed(context.db, context.params.id ?? '');
  if (!feed) {
    throw new AppError(404, 'Feed not found');
  }
  return feed;
}

const feedPath = (id: string, suffix = '') => `${BASE}/feeds/${encodeURIComponent(id)}${suffix}`;

export const tableauRoutes: Route[] = [
  {
    method: 'GET',
    pattern: BASE,
    access: 'admin',
    handler: (context) =>
      page(
        tableauHomePage(
          context.db,
          context.auth.tableau,
          context.url.searchParams.get('mapped') ?? '',
        ),
      ),
  },
  {
    method: 'GET',
    pattern: `${BASE}/views`,
    access: 'admin',
    handler: async (context) =>
      page(await tableauViewsPage(runtimeOf(context), context.url.searchParams.get('q') ?? '')),
  },
  {
    method: 'GET',
    pattern: `${BASE}/feeds/new`,
    access: 'admin',
    handler: async (context) => {
      const query = context.url.searchParams;
      const view = {
        id: query.get('view') ?? '',
        name: query.get('name') ?? '',
        workbook: query.get('workbook') ?? '',
        path: query.get('path') ?? '',
      };
      return page(await tableauNewFeedPage(runtimeOf(context), view));
    },
  },
  {
    method: 'POST',
    pattern: `${BASE}/feeds`,
    access: 'admin',
    handler: async (context) => {
      const form = await readForm(context);
      const extra = {
        ...feedInput(form),
        viewId: form.get('viewId') ?? '',
        viewName: form.get('viewName') ?? '',
        workbookName: form.get('workbookName') ?? '',
        viewPath: form.get('viewPath') ?? '',
        keyColumn: form.get('keyColumn') ?? '',
        keyKind: form.get('keyKind') ?? '',
      };
      const created = await runForm(context, 'tableauFeed.create', {}, extra);
      return redirect(feedPath(created.id));
    },
  },
  {
    method: 'GET',
    pattern: `${BASE}/feeds/:id`,
    access: 'admin',
    handler: (context) =>
      page(tableauFeedPage(context.db, context.params.id ?? '', !!context.auth.tableau)),
  },
  {
    method: 'GET',
    pattern: `${BASE}/feeds/:id/edit`,
    access: 'admin',
    handler: async (context) =>
      page(await tableauEditFeedPage(context.db, context.auth.tableau, feedOf(context))),
  },
  {
    method: 'POST',
    pattern: `${BASE}/feeds/:id`,
    access: 'admin',
    handler: async (context) => {
      const form = await readForm(context);
      const extra = { ...feedInput(form), id: context.params.id, active: form.has('active') };
      await runForm(context, 'tableauFeed.update', {}, extra);
      return redirect(feedPath(context.params.id ?? ''));
    },
  },
  {
    method: 'POST',
    pattern: `${BASE}/feeds/:id/sync`,
    access: 'admin',
    handler: async (context) => {
      const feed = feedOf(context);
      if (!feed.active) {
        throw new AppError(409, 'This feed is paused. Resume it in its settings before syncing.');
      }
      const client = clientFor(runtimeOf(context));
      await syncFeed(context.db, client, feed.id, 'manual', context.actor.id);
      return redirect(feedPath(feed.id));
    },
  },
  {
    method: 'POST',
    pattern: `${BASE}/rm`,
    access: 'admin',
    handler: async (context) => {
      await runForm(context, 'tableauRm.map', { value: 'text', userId: 'text' });
      return redirect(`${BASE}?mapped=1`);
    },
  },
  {
    method: 'POST',
    pattern: `${BASE}/rm/:id/remove`,
    access: 'admin',
    handler: async (context) => {
      await runForm(context, 'tableauRm.unmap', {}, { id: context.params.id });
      return redirect(BASE);
    },
  },
  {
    method: 'POST',
    pattern: `${BASE}/rows/:id/link`,
    access: 'admin',
    handler: async (context) => {
      const row = context.db
        .prepare('SELECT feed_id FROM tableau_rows WHERE id = ?')
        .get(context.params.id ?? '') as { feed_id: string } | undefined;
      await runForm(
        context,
        'tableauRow.link',
        { companyId: 'text' },
        { rowId: context.params.id },
      );
      return redirect(feedPath(row?.feed_id ?? ''));
    },
  },
  {
    method: 'POST',
    pattern: '/companies/:id/rm-management',
    access: 'admin',
    handler: async (context) => {
      const form = await readForm(context);
      const extra = { companyId: context.params.id, managedInCrm: form.get('managed') === '1' };
      await runForm(context, 'tableauCompany.manageRm', {}, extra);
      return redirect(`/companies/${encodeURIComponent(context.params.id ?? '')}`);
    },
  },
];
