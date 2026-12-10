import { page, redirect } from './forms.ts';
import { duplicatesPage } from './pages/duplicates.ts';
import { directJump, searchAll, searchPage } from './pages/search.ts';
import { directoryRoutes } from './directory-routes.ts';
import type { Route } from './router.ts';

const search: Route = {
  method: 'GET',
  pattern: '/search',
  handler: (context) => {
    const text = context.url.searchParams.get('q')?.trim() ?? '';
    const only = context.url.searchParams.get('type') ?? undefined;
    const groups = text ? searchAll(context.db, text, only) : [];
    const target = text && !only ? directJump(text, groups) : null;
    return target ? redirect(target) : page(searchPage(text, groups));
  },
};

const duplicates: Route = {
  method: 'GET',
  pattern: '/companies/duplicates',
  access: 'manager',
  handler: (context) => page(duplicatesPage(context.db)),
};

// `/companies/:id` would claim "duplicates", so this route goes in front of it.
const recordIndex = directoryRoutes.findIndex((route) => route.pattern === '/companies/:id');
directoryRoutes.splice(recordIndex < 0 ? 0 : recordIndex, 0, duplicates);

export const searchRoutes: Route[] = [search];
