import { runCommand } from '../commands/index.ts';
import { savedListOwners } from '../commands/user-preferences.ts';
import type { LIST_NAMES } from '../commands/user-preferences.ts';
import type { DatabaseSync } from 'node:sqlite';
import { joinColumns, usableViewQuery } from '../domain/saved-views.ts';
import type { ViewList } from '../domain/saved-views.ts';
import { redirect } from './forms.ts';
import { html } from './html.ts';
import type { RouteContext, RouteResult } from './router.ts';

type ListName = (typeof LIST_NAMES)[number];

/** The hidden field a list's filter form carries, so only a choice made there is remembered. */
export const REMEMBER_PARAM = 'remember';
export const rememberField = html`<input type="hidden" name="${REMEMBER_PARAM}" value="1" />`;

/**
 * The query a list page should use. A choice sent by the list's own filter form (even "everyone",
 * an empty value) is the person's pick: it is remembered for next time. Any other address with an
 * owner in it is used for that view only. With none in the address, the remembered
 * choice applies; with nothing remembered a banker opens on their own work and everyone else on all.
 */
export function listParams(context: RouteContext, list: ListName, param: string): URLSearchParams {
  const params = new URLSearchParams(context.url.searchParams);
  const { db, actor } = context;
  const saved = savedListOwners(db, actor.id)[list];
  if (params.has(param)) {
    const chosen = params.get(param) ?? '';
    if (params.get(REMEMBER_PARAM) === '1' && chosen !== saved) {
      rememberChoice(context, list, chosen);
    }
    return params;
  }
  const fallback = actor.role === 'banker' ? 'mine' : '';
  const owner = saved ?? fallback;
  if (owner) {
    params.set(param, owner);
  }
  return params;
}

function rememberChoice(context: RouteContext, list: ListName, owner: string): void {
  runCommand(context.db, context.actor, {
    command: 'user.setListOwner',
    idempotencyKey: crypto.randomUUID(),
    input: { list, owner },
  });
}

/** The same address with another query. */
export function withParams(url: URL, params: URLSearchParams): URL {
  const copy = new URL(url);
  copy.search = params.toString();
  return copy;
}

/** The address of a list's Standard view when its team has a default: it skips the default. */
export const STANDARD_PARAM = 'view';
export const STANDARD_QUERY = `${STANDARD_PARAM}=standard`;

/**
 * The team default view of a list for this person: the one marked default for their own team, or
 * else for the nearest team above it. Null when none applies.
 */
export function teamDefaultView(
  db: DatabaseSync,
  userId: string,
  list: ViewList,
): { name: string; query: string; columns: string | null } | null {
  const row = db
    .prepare(
      `WITH RECURSIVE up(id, depth) AS (
         SELECT unit_id, 0 FROM users WHERE id = ?
         UNION SELECT u.parent_id, up.depth + 1 FROM units u JOIN up ON u.id = up.id
           WHERE u.parent_id IS NOT NULL)
       SELECT v.name, v.query, v.columns FROM saved_views v JOIN up ON up.id = v.shared_unit_id
       WHERE v.list_name = ? AND v.team_default = 1 AND v.archived_at IS NULL
       ORDER BY up.depth LIMIT 1`,
    )
    .get(userId, list) as { name: string; query: string; columns: string | null } | undefined;
  return row ?? null;
}

/**
 * Where a list opened with nothing in its address should go instead: its team default view. Any
 * query at all (a filter, a sort, the Standard tab) means the person chose, so the list stays put.
 */
export function teamDefaultRedirect(context: RouteContext, list: ViewList): RouteResult | null {
  if (context.url.search !== '') {
    return null;
  }
  const view = teamDefaultView(context.db, context.actor.id, list);
  const query = view ? joinColumns(usableViewQuery(list, view.query), view.columns) : '';
  return query ? redirect(`/${list}?${query}`) : null;
}
