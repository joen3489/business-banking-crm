import { runCommand } from '../commands/index.ts';
import { savedListOwners } from '../commands/user-preferences.ts';
import type { LIST_NAMES } from '../commands/user-preferences.ts';
import { html } from './html.ts';
import type { RouteContext } from './router.ts';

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
