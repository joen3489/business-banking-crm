import { activityTitle } from '../../domain/activity-title.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { LINK_KINDS } from '../../commands/activities.ts';
import { addDays } from '../../domain/key-dates.ts';
import { localInputToUtc } from '../../domain/time-zone.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { pageOf, pager } from './paging.ts';
import { activityPath, whenText } from './timeline.ts';
import { linkedRecords } from './timeline-links.ts';
import type { LinkedRecord } from './timeline-links.ts';
import { dateField, filterActions, selectField, table, userOptions } from './widgets.ts';
import type { Option } from './widgets.ts';

export type ActivityFilters = {
  kind: string;
  owner: string;
  from: string;
  to: string;
  recordType: string;
};

const KINDS: Option[] = [
  ['call', 'Call'],
  ['meeting', 'Meeting'],
  ['note', 'Note'],
  ['email', 'Email'],
];
const RECORD_TYPES: Option[] = LINK_KINDS.map(({ key, label }) => [key, label] as const);
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;

function dateParam(params: URLSearchParams, name: string): string {
  const value = params.get(name) ?? '';
  return DATE_TEXT.test(value) && !Number.isNaN(Date.parse(value)) ? value : '';
}

/** Filters read from the query; a value that is not on its list is ignored. */
export function activityFilters(params: URLSearchParams): ActivityFilters {
  const kind = params.get('kind') ?? '';
  const recordType = params.get('recordType') ?? '';
  return {
    kind: KINDS.some(([value]) => value === kind) ? kind : '',
    owner: params.get('owner') ?? '',
    from: dateParam(params, 'from'),
    to: dateParam(params, 'to'),
    recordType: RECORD_TYPES.some(([value]) => value === recordType) ? recordType : '',
  };
}

function whereClause(filters: ActivityFilters, actor: Actor, sight: Sight) {
  // Hidden activities are never listed; managers reach them through a record's timeline.
  const clauses = ['a.hidden_at IS NULL', visibleSql(sight, 'activities', 'a')];
  const params: string[] = [];
  if (filters.kind) {
    clauses.push('a.kind = ?');
    params.push(filters.kind);
  }
  if (filters.owner) {
    clauses.push('a.created_by = ?');
    params.push(filters.owner === 'mine' ? actor.id : filters.owner);
  }
  if (filters.from) {
    clauses.push('a.occurred_at >= ?');
    params.push(localInputToUtc(`${filters.from}T00:00`));
  }
  if (filters.to) {
    clauses.push('a.occurred_at < ?');
    params.push(localInputToUtc(`${addDays(filters.to, 1)}T00:00`));
  }
  const column = LINK_KINDS.find(({ key }) => key === filters.recordType)?.column;
  if (column) {
    clauses.push(
      `EXISTS (SELECT 1 FROM activity_links l WHERE l.activity_id = a.id AND l.${column} IS NOT NULL)`,
    );
  }
  return { sql: clauses.join(' AND '), params };
}

type ListedActivity = {
  id: string;
  kind: string;
  occurred_at: string;
  subject: string | null;
  body: string | null;
  author: string | null;
};

/** Newest first. Only ids are read for the whole list; the page's rows are read after paging. */
export function activityIds(db: DatabaseSync, filters: ActivityFilters, actor: Actor): string[] {
  const where = whereClause(filters, actor, sightOf(db, actor));
  const rows = db
    .prepare(
      `SELECT a.id FROM activities a WHERE ${where.sql} ORDER BY a.occurred_at DESC, a.id DESC`,
    )
    .all(...where.params) as { id: string }[];
  return rows.map((row) => row.id);
}

function listedRows(db: DatabaseSync, sight: Sight, ids: string[]): ListedActivity[] {
  if (!ids.length) {
    return [];
  }
  const marks = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT a.id, a.kind, a.occurred_at, a.subject, a.body, u.display_name AS author FROM activities a
       LEFT JOIN users u ON u.id = a.created_by
       WHERE a.id IN (${marks}) AND ${visibleSql(sight, 'activities', 'a')}`,
    )
    .all(...ids) as ListedActivity[];
  return ids.flatMap((id) => rows.filter((row) => row.id === id));
}

function rowHtml(row: ListedActivity, links: LinkedRecord[]): SafeHtml {
  const records = links.map((link) => html`<a href="${link.path}">${link.label}</a> `);
  return html`<tr>
    <td>${whenText(row.occurred_at)}</td>
    <td>${pill(words(row.kind))}</td>
    <td>
      <a class="record-identity" href="${activityPath(row.id)}">${activityTitle(row)}</a>
    </td>
    <td>${records}</td>
    <td>${row.author ?? ''}</td>
  </tr>`;
}

function filterForm(db: DatabaseSync, filters: ActivityFilters): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ...userOptions(db)];
  return html`<form class="filters" method="get" action="/activities">
    ${selectField('Type', 'kind', KINDS, filters.kind, 'All types')}
    ${selectField('Logged by', 'owner', owners, filters.owner, 'Everyone')}
    ${selectField('Linked to', 'recordType', RECORD_TYPES, filters.recordType, 'Any record')}
    ${dateField('From', 'from', filters.from)} ${dateField('To', 'to', filters.to)}
    ${filterActions()}
  </form>`;
}

export function activitiesPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const filters = activityFilters(url.searchParams);
  const sight = sightOf(db, actor);
  const slice = pageOf(activityIds(db, filters, actor), url.searchParams);
  const links = linkedRecords(db, sight, slice.rows);
  const body = listedRows(db, sight, slice.rows).map((row) =>
    rowHtml(
      row,
      links.filter((link) => link.activityId === row.id),
    ),
  );
  const headers = ['When', 'Type', 'Subject', 'Records', 'Logged by'];
  return layout(
    'Activities',
    html`${pageHeader('Activities', 'Calls, meetings, notes and email across every record')}
    ${listCard(
      html`${table(headers, body, 'No activities match.')}${pager(slice, url.searchParams)}`,
      filterForm(db, filters),
    )}`,
  );
}
