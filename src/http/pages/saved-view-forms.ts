import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { postForm } from './widgets.ts';

/** A stored view as the tabs read it. */
export type StoredView = {
  id: string;
  owner_id: string;
  owner_name: string;
  name: string;
  query: string;
  columns: string | null;
  shared_unit_id: string | null;
  shared_unit_name: string | null;
  team_default: number;
  version: number;
};

/** "Save these columns to this view", when the list shows other columns than the view keeps. */
export function columnsForm(view: StoredView, columns: string): SafeHtml | '' {
  if ((view.columns ?? '') === columns) {
    return '';
  }
  const field = html`<input type="hidden" name="cols" value="${columns}" />`;
  return postForm(
    `/views/${view.id}/columns`,
    'Keep these columns in the view',
    [field],
    view.version,
  );
}

/** Whether this person may make the view its team's default: an admin, or a manager of that team. */
function managesTeam(db: DatabaseSync, actor: Actor, view: StoredView): boolean {
  if (view.shared_unit_id === null || (actor.role !== 'admin' && actor.role !== 'manager')) {
    return false;
  }
  const { manages } = sightOf(db, actor);
  return manages === 'all' || manages.includes(view.shared_unit_id);
}

/**
 * The team default switch for a view shared with a team the person manages: "Make it the default
 * for North" or "Stop it being North's default".
 */
export function teamDefaultForm(db: DatabaseSync, actor: Actor, view: StoredView): SafeHtml | '' {
  if (!managesTeam(db, actor, view)) {
    return '';
  }
  const team = view.shared_unit_name ?? 'the team';
  const isDefault = view.team_default === 1;
  const field = html`<input type="hidden" name="teamDefault" value="${isDefault ? '0' : '1'}" />`;
  const button = isDefault ? `Stop being ${team}'s default` : `Make it ${team}'s default`;
  const note = isDefault
    ? html`<p class="sub">${team} opens this list on this view.</p>`
    : html`<p class="sub">Everyone on ${team} would open this list on this view.</p>`;
  return html`${note}${postForm(`/views/${view.id}/team-default`, button, [field], view.version)}`;
}

/** The tip on a tab: who shared it, and whether it is a team's default. */
export function tabTitle(actor: Actor, view: StoredView): string | undefined {
  const parts = [
    view.owner_id === actor.id ? '' : `Shared by ${view.owner_name}`,
    view.team_default === 1 ? `Default for ${view.shared_unit_name ?? 'a team'}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join('. ') : undefined;
}
