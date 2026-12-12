import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { DEFAULT_VIEWS, usableViewQuery } from '../../domain/saved-views.ts';
import type { ViewList } from '../../domain/saved-views.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { postForm, selectField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export type StoredView = {
  id: string;
  owner_id: string;
  owner_name: string;
  name: string;
  query: string;
  shared_unit_id: string | null;
  version: number;
};

/**
 * The views a person sees on a list: their own, and those shared with their team or a team above
 * it. A view shared with a team is never offered to anyone outside it.
 */
export function viewsFor(db: DatabaseSync, actor: Actor, list: ViewList): StoredView[] {
  return db
    .prepare(
      `WITH RECURSIVE up(id) AS (
         SELECT unit_id FROM users WHERE id = ?
         UNION SELECT u.parent_id FROM units u JOIN up ON u.id = up.id WHERE u.parent_id IS NOT NULL)
       SELECT v.id, v.owner_id, o.display_name AS owner_name, v.name, v.query, v.shared_unit_id,
              v.version
       FROM saved_views v JOIN users o ON o.id = v.owner_id
       WHERE v.list_name = ? AND v.archived_at IS NULL
         AND (v.owner_id = ? OR v.shared_unit_id IN (SELECT id FROM up))
       ORDER BY v.owner_id <> ?, lower(v.name), v.id`,
    )
    .all(actor.id, list, actor.id, actor.id) as StoredView[];
}

type Tab = { label: string; query: string; title?: string; id?: string };

function hrefOf(list: ViewList, query: string): string {
  return query ? `/${list}?${query}` : `/${list}`;
}

const CHOICES: Record<string, string> = {
  saved: 'Saved. The view is a tab above the list.',
  renamed: 'Renamed.',
  deleted: 'Deleted the view.',
  shared: 'Saved. Your team now sees this view.',
  unshared: 'Saved. Only you see this view.',
};

function notice(params: URLSearchParams): SafeHtml | '' {
  const text = CHOICES[params.get('viewDone') ?? ''];
  const name = params.get('viewName') ?? '';
  return text ? html`<p class="notice" role="status">${name ? `${name}: ` : ''}${text}</p>` : '';
}

/** The teams a person may share with: every team for an admin, the ones they manage for a manager. */
function teamOptions(db: DatabaseSync, actor: Actor): Option[] {
  if (actor.role !== 'admin' && actor.role !== 'manager') {
    return [];
  }
  const { manages } = sightOf(db, actor);
  const rows = db
    .prepare('SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows
    .filter((unit) => manages === 'all' || manages.includes(unit.id))
    .map((unit) => [unit.id, unit.name] as const);
}

function saveForm(list: ViewList, query: string, teams: Option[]): SafeHtml {
  const hidden = [
    html`<input type="hidden" name="list" value="${list}" />`,
    html`<input type="hidden" name="query" value="${query}" />`,
  ];
  const share = teams.length
    ? [selectField('Share with team', 'sharedUnitId', teams, '', 'Only me')]
    : [];
  const name = textField('Name this view', 'name', '', { max: 60, required: true });
  return html`<details class="view-tool">
    <summary>Save this view</summary>
    ${postForm('/views', 'Save view', [...hidden, name, ...share])}
  </details>`;
}

function manageForms(view: StoredView, teams: Option[]): SafeHtml {
  const rename = postForm(
    `/views/${view.id}/rename`,
    'Rename',
    [textField('Name', 'name', view.name, { max: 60, required: true })],
    view.version,
  );
  const share = teams.length
    ? postForm(
        `/views/${view.id}/share`,
        'Save sharing',
        [
          selectField(
            'Share with team',
            'sharedUnitId',
            teams,
            view.shared_unit_id ?? '',
            'Only me',
          ),
        ],
        view.version,
      )
    : '';
  const remove = postForm(`/views/${view.id}/delete`, 'Delete view', [], view.version, {
    variant: 'danger',
    confirm: true,
  });
  return html`<details class="view-tool">
    <summary>Rename or delete this view</summary>
    ${rename}${share}${remove}
  </details>`;
}

/**
 * Tabs above a list: the standard list, the views shipped for it, then the person's own and the
 * ones shared with them. Every stored query is checked against the list's whitelist before it is
 * linked, so a stale view still opens. The address is read as typed, before a list adds the
 * owner a banker's list opens on. Beside them: save the current filters, or manage this view.
 */
export function savedViewBar(db: DatabaseSync, actor: Actor, list: ViewList): SafeHtml {
  const params = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  const current = usableViewQuery(list, params.toString());
  const stored = viewsFor(db, actor, list);
  const tabs: Tab[] = [
    { label: 'Standard', query: '' },
    ...DEFAULT_VIEWS[list].map((view) => ({ label: view.name, query: view.query })),
    ...stored.map((view) => ({
      label: view.name,
      query: usableViewQuery(list, view.query),
      id: view.id,
      title: view.owner_id === actor.id ? undefined : `Shared by ${view.owner_name}`,
    })),
  ];
  const links = tabs.map(
    (tab) =>
      html`<a
        href="${hrefOf(list, tab.query)}"
        ${tab.title ? html`title="${tab.title}"` : ''}
        aria-current="${tab.query === current ? 'true' : 'false'}"
        >${tab.label}</a
      >`,
  );
  const teams = teamOptions(db, actor);
  const own = stored.find(
    (view) => view.owner_id === actor.id && usableViewQuery(list, view.query) === current,
  );
  const tool = own ? manageForms(own, teams) : saveForm(list, current, teams);
  const mayWrite = actor.role !== 'analyst' || own !== undefined;
  return html`${notice(params)}
    <div class="view-bar">
      <nav class="view-tabs" aria-label="Saved views">${links}</nav>
      ${mayWrite ? tool : ''}
    </div>`;
}
