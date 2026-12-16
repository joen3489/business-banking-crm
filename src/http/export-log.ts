import { randomUUID } from 'node:crypto';
import { runCommand } from '../commands/index.ts';
import { mayDownloadCsv } from '../domain/access-settings.ts';
import { ANONYMOUS_ACTOR } from '../auth/actor.ts';
import { withCsvPolicy } from './export-policy.ts';
import { htmlResult } from './router.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';
import { forbiddenPage } from './pages.ts';
import { sensitiveReason } from '../domain/sensitive.ts';

/** A CSV download is whatever a signed-in route answers with a CSV body, whatever the route is called. */
function isCsvDownload(route: Route, result: RouteResult): boolean {
  return route.access !== 'public' && (result.type ?? '').startsWith('text/csv');
}

/** Whether the signed-in role may download CSV; pages hide the links when it may not. */
export function csvAllowedFor(context: RouteContext): boolean {
  return mayDownloadCsv(context.db, context.actor.role);
}

const NUMBER_RUN = /\d(?:[ -]?\d){3,}/g;

/**
 * The query string as the audit log may keep it: decoded, with any run of four or more digits
 * replaced by `[number]`, and the whole text withheld if it still looks like account, routing or
 * Social Security wording. Search text must never stop a download or put such a number in the log.
 */
export function recordableFilters(search: string): string {
  const raw = search.replace(/^\?/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw.replaceAll('+', ' '));
  } catch {
    decoded = raw;
  }
  if (!sensitiveReason(decoded)) {
    return raw.slice(0, 1000);
  }
  const masked = decoded.replace(NUMBER_RUN, '[number]');
  return (sensitiveReason(masked) ? '[withheld]' : masked).slice(0, 1000);
}

/**
 * Applies the download rules to what a route answered: a CSV body for a role that may not download is
 * a 403 page, and a finished download is recorded as the `export.csv` command (one audit row).
 */
export function gateExport(route: Route, context: RouteContext, result: RouteResult): RouteResult {
  if (!isCsvDownload(route, result)) {
    return result;
  }
  if (!csvAllowedFor(context)) {
    return htmlResult(403, forbiddenPage('export'));
  }
  runCommand(context.db, context.actor, {
    command: 'export.csv',
    idempotencyKey: randomUUID(),
    input: {
      route: context.url.pathname,
      filters: recordableFilters(context.url.search),
      rowCount: result.rowCount ?? 0,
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
