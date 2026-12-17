import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { sightOf } from '../auth/sight.ts';
import type { FavoriteType } from '../commands/favorites.ts';
import { listDashboards } from '../domain/dashboards.ts';
import { dashboardPath } from './paths.ts';
import { viewedLink } from './recents.ts';
import type { RecentLink, Touch } from './recents.ts';
import { html, registerSavedNotice } from './html.ts';
import type { SafeHtml } from './html.ts';
import { postForm } from './pages/widgets.ts';

registerSavedNotice('starred', () => html`<p class="notice" role="status">Starred.</p>`);
registerSavedNotice('unstarred', () => html`<p class="notice" role="status">Star removed.</p>`);

export const STAR_PATH = '/favorites';
const STARRED_LIMIT = 50;

/**
 * The records this person starred, newest first. Only their own rows are read; a deal or loan that
 * has since moved behind a wall, an archived company or contact, and a dashboard no longer shared
 * with them are left out.
 */
export function starredRecords(db: DatabaseSync, actor: Actor): RecentLink[] {
  const touches = db
    .prepare(
      `SELECT record_type, record_id FROM favorites WHERE user_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(actor.id, STARRED_LIMIT) as Touch[];
  const sight = sightOf(db, actor);
  const dashboards = new Map(listDashboards(db, actor).map((board) => [board.id, board.name]));
  return touches.flatMap((touch) => {
    if (touch.record_type !== 'dashboard') {
      return viewedLink(db, sight, touch) ?? [];
    }
    const name = dashboards.get(touch.record_id);
    return name ? { href: dashboardPath(touch.record_id), title: name, kind: 'Dashboard' } : [];
  });
}

export function isStarred(db: DatabaseSync, actor: Actor, type: FavoriteType, id: string): boolean {
  return (
    db
      .prepare(
        'SELECT 1 FROM favorites WHERE user_id = ? AND record_type = ? AND record_id = ? LIMIT 1',
      )
      .get(actor.id, type, id) !== undefined
  );
}

/**
 * The star beside a record's title: a small form that adds or removes this person's star and comes
 * back to the page. Nobody else sees it.
 */
export function starButton(
  db: DatabaseSync,
  actor: Actor,
  type: FavoriteType,
  id: string,
): SafeHtml {
  const starred = isStarred(db, actor, type, id);
  const action = `${STAR_PATH}/${starred ? 'remove' : 'add'}`;
  const fields = [
    html`<input type="hidden" name="recordType" value="${type}" />`,
    html`<input type="hidden" name="recordId" value="${id}" />`,
  ];
  return html`<span class="${starred ? 'star-toggle on' : 'star-toggle'}"
    >${postForm(action, starred ? '★ Starred' : '☆ Star', fields, undefined, {
      variant: 'tertiary',
      small: true,
      ariaLabel: starred ? 'Remove the star' : 'Star this record',
    })}</span
  >`;
}
