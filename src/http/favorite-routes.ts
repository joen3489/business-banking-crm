import { safeReturnTo } from '../auth/entra.ts';
import { STAR_PATH } from './favorites.ts';
import { readForm, redirect, runForm } from './forms.ts';
import { withSaved } from './return-to.ts';
import type { Route, RouteContext } from './router.ts';

/** Stars or unstars a record, then returns to the page the star was on with a confirmation. */
function toggle(command: 'favorite.add' | 'favorite.remove', saved: string) {
  return async (context: RouteContext) => {
    await runForm(context, command, { recordType: 'text', recordId: 'text' });
    const form = await readForm(context);
    const back = safeReturnTo(form.get('_page'));
    const url = new URL(back, 'http://local');
    url.searchParams.delete('saved');
    return redirect(withSaved(`${url.pathname}${url.search}`, saved));
  };
}

/** Every signed-in person, analysts included, may star records; the star is theirs alone. */
export const favoriteRoutes: Route[] = [
  { method: 'POST', pattern: `${STAR_PATH}/add`, handler: toggle('favorite.add', 'starred') },
  {
    method: 'POST',
    pattern: `${STAR_PATH}/remove`,
    handler: toggle('favorite.remove', 'unstarred'),
  },
];
