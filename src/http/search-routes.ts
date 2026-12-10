import { sightOf } from '../auth/sight.ts';
import { page, redirect } from './forms.ts';
import { directJump, searchAll, searchPage } from './pages/search.ts';
import type { Route } from './router.ts';

const search: Route = {
  method: 'GET',
  pattern: '/search',
  handler: (context) => {
    const text = context.url.searchParams.get('q')?.trim() ?? '';
    const only = context.url.searchParams.get('type') ?? undefined;
    const groups = text
      ? searchAll(context.db, sightOf(context.db, context.actor), text, only)
      : [];
    const target = text && !only ? directJump(text, groups) : null;
    return target ? redirect(target) : page(searchPage(text, groups));
  },
};

export const searchRoutes: Route[] = [search];
