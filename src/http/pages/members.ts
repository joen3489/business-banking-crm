import type { DatabaseSync } from 'node:sqlite';
import { likePattern } from './filters.ts';
import { normalizeName } from '../../domain/normalize.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { RouteResult } from '../router.ts';
import { companyPath, contactPath, memberPath } from '../paths.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { longDate, recordIdentity } from './record-layout.ts';
import { csvResult, dateField, filterActions, selectField, table } from './widgets.ts';
import type { Option } from './widgets.ts';
import { branchOptions } from './companies.ts';
import { dateTag } from './when.ts';

export type MemberRow = {
  id: string;
  member_number: string;
  company_id: string | null;
  contact_id: string | null;
  holder_name: string;
  opened_on: string;
  closed_on: string | null;
  branch_name: string | null;
  owner_name: string | null;
};

export type MemberFilters = {
  q: string;
  branch: string;
  status: string;
  kind: string;
  from: string;
  to: string;
};

const STATUSES: Option[] = [
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['all', 'All'],
];
const KINDS: Option[] = [
  ['company', 'Company'],
  ['person', 'Person'],
];

export function readMemberFilters(url: URL): MemberFilters {
  const get = (name: string) => url.searchParams.get(name)?.trim() ?? '';
  const status = get('status');
  return {
    q: get('q'),
    branch: get('branch'),
    status: STATUSES.some(([value]) => value === status) ? status : 'open',
    kind: get('kind'),
    from: get('from'),
    to: get('to'),
  };
}

type Clause = { sql: string; params: string[] };

function textClause(text: string): Clause {
  const name = likePattern(normalizeName(text) || text.toLowerCase());
  return {
    sql: `(m.member_number LIKE ? ESCAPE '\\' OR c.name_normalized LIKE ? ESCAPE '\\'
        OR lower(c.dba_name) LIKE ? ESCAPE '\\' OR p.name_normalized LIKE ? ESCAPE '\\')`,
    params: [likePattern(text), name, likePattern(text.toLowerCase()), name],
  };
}

function scopeClauses(filters: MemberFilters): Clause[] {
  const none: string[] = [];
  return [
    { sql: 'm.archived_at IS NULL', params: none },
    { sql: filters.status === 'open' ? 'm.closed_on IS NULL' : '', params: none },
    { sql: filters.status === 'closed' ? 'm.closed_on IS NOT NULL' : '', params: none },
    { sql: filters.kind === 'company' ? 'm.company_id IS NOT NULL' : '', params: none },
    { sql: filters.kind === 'person' ? 'm.contact_id IS NOT NULL' : '', params: none },
  ];
}

function valueClauses(filters: MemberFilters): Clause[] {
  const columns: [string, string, string][] = [
    ['m.branch_id = ?', filters.branch, filters.branch],
    ['m.opened_on >= ?', filters.from, filters.from],
    ['m.opened_on <= ?', filters.to, filters.to],
  ];
  return columns.map(([sql, value]) => ({ sql: value ? sql : '', params: [value] }));
}

function whereOf(filters: MemberFilters): { sql: string; params: string[] } {
  const all = [
    ...scopeClauses(filters),
    ...valueClauses(filters),
    filters.q ? textClause(filters.q) : { sql: '', params: [] },
  ].filter((clause) => clause.sql);
  const sql = all.length ? `WHERE ${all.map((clause) => clause.sql).join(' AND ')}` : '';
  return { sql, params: all.flatMap((clause) => clause.params) };
}

export function listMembers(db: DatabaseSync, filters: MemberFilters): MemberRow[] {
  const where = whereOf(filters);
  return db
    .prepare(
      `SELECT m.id, m.member_number, m.company_id, m.contact_id,
              coalesce(c.legal_name, p.display_name) AS holder_name, m.opened_on, m.closed_on,
              b.name AS branch_name, u.display_name AS owner_name
       FROM memberships m
       LEFT JOIN companies c ON c.id = m.company_id
       LEFT JOIN contacts p ON p.id = m.contact_id
       LEFT JOIN branches b ON b.id = m.branch_id
       LEFT JOIN users u ON u.id = coalesce(c.owner_id, p.owner_id)
       ${where.sql}
       ORDER BY m.opened_on DESC, m.member_number, m.id`,
    )
    .all(...where.params) as MemberRow[];
}

function holderLink(row: MemberRow): SafeHtml {
  const href = row.company_id ? companyPath(row.company_id) : contactPath(row.contact_id ?? '');
  return recordIdentity(href, row.holder_name, row.company_id ? 'Company' : 'Person');
}

function memberRow(row: MemberRow): SafeHtml {
  const status = row.closed_on ? pill(`Closed ${longDate(row.closed_on)}`, 'warn') : '';
  return html`<tr>
    <td><a href="${memberPath(row.id)}">${row.member_number}</a></td>
    <td>${holderLink(row)}</td>
    <td>${dateTag(row.opened_on)} ${status}</td>
    <td>${row.branch_name ?? ''}</td>
    <td>${row.owner_name ?? ''}</td>
  </tr>`;
}

function filterForm(db: DatabaseSync, filters: MemberFilters): SafeHtml {
  return html`<form class="filters" method="get" action="/members">
    <label
      >Search
      <input type="search" name="q" value="${filters.q}" />
    </label>
    ${selectField('Status', 'status', STATUSES, filters.status)}
    ${selectField('Kind', 'kind', KINDS, filters.kind, 'Any')}
    ${selectField('Branch', 'branch', branchOptions(db), filters.branch, 'Any')}
    ${dateField('Opened from', 'from', filters.from)} ${dateField('Opened to', 'to', filters.to)}
    ${filterActions()}
  </form>`;
}

export function membersPage(db: DatabaseSync, url: URL): SafeHtml {
  const filters = readMemberFilters(url);
  const slice = pageOf(listMembers(db, filters), url.searchParams);
  const rows = slice.rows.map(memberRow);
  const headers = ['Member number', 'Member', 'Opened', 'Branch', 'Owner'];
  return layout(
    'Members',
    html`${pageHeader('Members', undefined, csvButton(`/members.csv${csvQuery(url.searchParams)}`))}
    ${listCard(
      html`${table(headers, rows, 'No memberships match.')}${pager(slice, url.searchParams)}`,
      filterForm(db, filters),
    )}`,
  );
}

export function membersCsv(db: DatabaseSync, url: URL): RouteResult {
  const rows = listMembers(db, readMemberFilters(url)).map((row) => [
    row.member_number,
    row.holder_name,
    row.company_id ? 'company' : 'person',
    row.opened_on,
    row.closed_on,
    row.branch_name,
    row.owner_name,
  ]);
  const header = ['Member number', 'Member', 'Kind', 'Opened', 'Closed', 'Branch', 'Owner'];
  return csvResult('members.csv', [header, ...rows]);
}
