import { randomUUID } from 'node:crypto';
import { runCommand } from '../commands/index.ts';
import { mayDownloadCsv } from '../domain/access-settings.ts';
import { ANONYMOUS_ACTOR } from '../auth/actor.ts';
import { withCsvPolicy } from './export-policy.ts';
import { htmlResult } from './router.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';
import { forbiddenPage } from './pages.ts';

function isCsvRoute(route: Route): boolean {
  return route.method === 'GET' && route.pattern.endsWith('.csv') && route.access !== 'public';
}

/** Whether the signed-in role may download CSV; pages hide the links when it may not. */
export function csvAllowedFor(context: RouteContext): boolean {
  return mayDownloadCsv(context.db, context.actor.role);
}

/** A plain 403 page for a CSV route when the role may not download. */
export function csvDenial(route: Route, context: RouteContext): RouteResult | null {
  return isCsvRoute(route) && !csvAllowedFor(context) ? htmlResult(403, forbiddenPage()) : null;
}

/** Records a finished download as the `export.csv` command (one audit row), then returns the result. */
export function logExport(route: Route, context: RouteContext, result: RouteResult): RouteResult {
  if (!isCsvRoute(route) || result.rowCount === undefined) {
    return result;
  }
  runCommand(context.db, context.actor, {
    command: 'export.csv',
    idempotencyKey: randomUUID(),
    input: {
      route: context.url.pathname,
      filters: context.url.search.replace(/^\?/, '').slice(0, 1000),
      rowCount: result.rowCount,
    },
  });
  return result;
}

/** Runs the route with the viewer's CSV permission known, so pages leave out the download links. */
export function withCsvPolicyFor<Result>(
  route: Route,
  context: RouteContext,
  run: () => Result,
): Result {
  const open = route.access === 'public' || context.actor === ANONYMOUS_ACTOR;
  return withCsvPolicy(open || csvAllowedFor(context), run);
}
