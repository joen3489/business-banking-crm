import { sightOf } from '../auth/sight.ts';
import { page, redirect } from './forms.ts';
import { didYouMean, directJump, searchEverything, searchPage } from './pages/search.ts';
import { recentRecords } from './recents.ts';
import { starredRecords } from './favorites.ts';
import type { Route, RouteContext } from './router.ts';

/** The page for a search that opens no record straight away. */
function resultsPage(context: RouteContext, text: string, only: string | undefined) {
  const sight = sightOf(context.db, context.actor);
  const groups = text ? searchEverything(context.db, context.actor, sight, text, only) : [];
  const target = text && !only ? directJump(text, groups) : null;
  if (target) {
    return redirect(target);
  }
  const suggestion = text && groups.length === 0 ? didYouMean(context.db, sight, text) : null;
  return page(
    searchPage(text, groups, suggestion, {
      recents: text ? [] : recentRecords(context.db, context.actor),
      starred: text ? [] : starredRecords(context.db, context.actor),
      canCreate: context.actor.role !== 'analyst',
    }),
  );
}

const search: Route = {
  method: 'GET',
  pattern: '/search',
  handler: (context) => {
    const text = context.url.searchParams.get('q')?.trim() ?? '';
    return resultsPage(context, text, context.url.searchParams.get('type') ?? undefined);
  },
};

export const searchRoutes: Route[] = [search];
