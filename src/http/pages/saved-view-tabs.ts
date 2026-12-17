import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import {
  DEFAULT_VIEWS,
  joinColumns,
  splitColumns,
  usableViewQuery,
} from '../../domain/saved-views.ts';
import type { ViewList } from '../../domain/saved-views.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { STANDARD_QUERY, teamDefaultView } from '../list-defaults.ts';
import { columnsForm, tabTitle, teamDefaultForm } from './saved-view-forms.ts';
import type { StoredView } from './saved-view-forms.ts';
import { postForm, selectField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export type { StoredView } from './saved-view-forms.ts';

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
       SELECT v.id, v.owner_id, o.display_name AS owner_name, v.name, v.query, v.columns,
              v.shared_unit_id, s.name AS shared_unit_name, v.team_default, v.version
       FROM saved_views v JOIN users o ON o.id = v.owner_id
       LEFT JOIN units s ON s.id = v.shared_unit_id
       WHERE v.list_name = ? AND v.archived_at IS NULL
         AND (v.owner_id = ? OR v.shared_unit_id IN (SELECT id FROM up))
       ORDER BY v.owner_id <> ?, lower(v.name), v.id`,
    )
    .all(actor.id, list, actor.id, actor.id) as StoredView[];
}

type Tab = { label: string; query: string; title?: string; id?: string; href?: string };

function hrefOf(list: ViewList, query: string): string {
  return query ? `/${list}?${query}` : `/${list}`;
}

const CHOICES: Record<string, string> = {
  saved: 'Saved. The view is a tab above the list.',
  renamed: 'Renamed.',
  deleted: 'Deleted the view.',
  shared: 'Saved. Your team now sees this view.',
  unshared: 'Saved. Only you see this view.',
  columns: 'Saved. The view keeps these columns.',
  teamDefault: 'Saved. The team now opens this list on this view.',
  teamDefaultOff: 'Saved. The team opens this list as usual.',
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

function manageForms(view: StoredView, teams: Option[], columns: SafeHtml | ''): SafeHtml {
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
    ${columns}${rename}${share}${remove}
  </details>`;
}

/** The tabs: Standard, the shipped views, then the stored ones, each with the query it opens. */
function tabsOf(db: DatabaseSync, actor: Actor, list: ViewList, stored: StoredView[]): Tab[] {
  const hasDefault = teamDefaultView(db, actor.id, list) !== null;
  return [
    { label: 'Standard', query: '', href: hasDefault ? `/${list}?${STANDARD_QUERY}` : undefined },
    ...DEFAULT_VIEWS[list].map((view) => ({ label: view.name, query: view.query })),
    ...stored.map((view) => ({
      label: view.name,
      query: joinColumns(usableViewQuery(list, view.query), view.columns),
      id: view.id,
      title: tabTitle(actor, view),
    })),
  ];
}

/** The forms beside the tabs: manage the person's own view, else save the current filters. */
function viewTool(
  db: DatabaseSync,
  actor: Actor,
  list: ViewList,
  stored: StoredView[],
  current: string,
): SafeHtml | '' {
  const teams = teamOptions(db, actor);
  const { filters, columns } = splitColumns(current);
  const matching = stored.filter((view) => usableViewQuery(list, view.query) === filters);
  const own = matching.find((view) => view.owner_id === actor.id);
  const defaults = matching
    .filter((view) => view.owner_id !== actor.id)
    .map((view) => teamDefaultForm(db, actor, view));
  if (own) {
    const extra = html`${columnsForm(own, columns)}${teamDefaultForm(db, actor, own)}`;
    return html`${manageForms(own, teams, extra)}${defaults}`;
  }
  return actor.role === 'analyst'
    ? html`${defaults}`
    : html`${saveForm(list, current, teams)}${defaults}`;
}

/**
 * Tabs above a list: the standard list, the views shipped for it, then the person's own and the
 * ones shared with them. Every stored query is checked against the list's whitelist before it is
 * linked, so a stale view still opens. The address is read as typed, before a list adds the
 * owner a banker's list opens on. Beside them: the Columns chooser the list passes in, and save
 * the current filters and columns, or manage this view.
 */
export function savedViewBar(
  db: DatabaseSync,
  actor: Actor,
  list: ViewList,
  chooser: SafeHtml | '' = '',
): SafeHtml {
  const params = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  const current = usableViewQuery(list, params.toString());
  const stored = viewsFor(db, actor, list);
  const links = tabsOf(db, actor, list, stored).map(
    (tab) =>
      html`<a
        href="${tab.href ?? hrefOf(list, tab.query)}"
        ${tab.title ? html`title="${tab.title}"` : ''}
        aria-current="${tab.query === current ? 'true' : 'false'}"
        >${tab.label}</a
      >`,
  );
  return html`${notice(params)}
    <div class="view-bar">
      <nav class="view-tabs" aria-label="Saved views">${links}</nav>
      <div class="view-tools">${chooser}${viewTool(db, actor, list, stored, current)}</div>
    </div>`;
}
