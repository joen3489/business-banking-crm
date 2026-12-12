import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { mayChangeList, mayViewList } from '../../commands/prospect-lists.ts';
import { addDays } from '../../domain/key-dates.ts';
import { contactCutoff, contactDaysFrom, lastContactSql } from '../../domain/last-contact.ts';

export type ProspectListSummary = {
  id: string;
  name: string;
  description: string | null;
  owner_user_id: string;
  owner_name: string;
  unit_id: string;
  archived_at: string | null;
  version: number;
  total: number;
};

/** Active lists, or with `archived` only the archived ones, that the actor may see and open. */
export function listsFor(db: DatabaseSync, actor: Actor, archived: boolean): ProspectListSummary[] {
  const sight = sightOf(db, actor);
  const rows = db
    .prepare(
      `SELECT l.id, l.name, l.description, l.owner_user_id, l.unit_id, u.display_name AS owner_name,
         l.archived_at, l.version,
         (SELECT count(*) FROM prospect_entries e WHERE e.list_id = l.id) AS total
       FROM prospect_lists l JOIN users u ON u.id = l.owner_user_id
       WHERE (l.archived_at IS NOT NULL) = ? AND ${visibleSql(sight, 'prospect_lists', 'l')}
       ORDER BY l.name COLLATE NOCASE, l.id`,
    )
    .all(archived ? 1 : 0) as (ProspectListSummary & { unit_id: string })[];
  return rows.filter((row) => mayViewList(sight, actor, row));
}

/** Active lists the actor can add to: their own, or every list a manager manages. */
export function addableLists(db: DatabaseSync, actor: Actor): [string, string][] {
  const sight = sightOf(db, actor);
  const rows = db
    .prepare(
      `SELECT l.id, l.name, l.owner_user_id, l.unit_id, u.display_name AS owner_name
       FROM prospect_lists l JOIN users u ON u.id = l.owner_user_id
       WHERE l.archived_at IS NULL AND ${visibleSql(sight, 'prospect_lists', 'l')}
       ORDER BY l.name COLLATE NOCASE, l.id`,
    )
    .all() as {
    id: string;
    name: string;
    owner_user_id: string;
    unit_id: string;
    owner_name: string;
  }[];
  return rows
    .filter((row) => mayChangeList(sight, actor, row))
    .map((row) => [
      row.id,
      row.owner_user_id === actor.id ? row.name : `${row.name} (${row.owner_name})`,
    ]);
}

/** Entry counts by list and status, for the lists `sight` can see. */
export function statusCounts(db: DatabaseSync, sight: Sight): Map<string, Map<string, number>> {
  const rows = db
    .prepare(
      `SELECT e.list_id, e.status, count(*) AS n FROM prospect_entries e
       WHERE ${visibleSql(sight, 'prospect_entries', 'e')} GROUP BY e.list_id, e.status`,
    )
    .all() as { list_id: string; status: string; n: number }[];
  const byList = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const counts = byList.get(row.list_id) ?? new Map<string, number>();
    counts.set(row.status, row.n);
    byList.set(row.list_id, counts);
  }
  return byList;
}

export type EntryFilters = {
  status: string;
  days: number;
  due: string;
  role: string;
  type: string;
  show: string;
  sort: string;
};

export function entryFilters(params: URLSearchParams): EntryFilters {
  const get = (name: string) => params.get(name)?.trim() ?? '';
  const sort = get('sort');
  return {
    status: get('status'),
    days: contactDaysFrom(get('days')),
    due: ['overdue', 'today', 'week'].includes(get('due')) ? get('due') : '',
    role: get('role'),
    type: get('type'),
    show: ['contacted-week', 'converted-month'].includes(get('show')) ? get('show') : '',
    sort: ['last', 'follow-up'].includes(sort) ? sort : 'name',
  };
}

export type EntryRow = {
  id: string;
  list_id: string;
  contact_id: string | null;
  company_id: string | null;
  referral_source_id: string | null;
  referral_kind: string | null;
  /** The company a deal would be for: the entry's company, or its contact's current company. */
  deal_company_id: string | null;
  name: string;
  roles: string | null;
  entity_type: string | null;
  status: string;
  next_follow_up: string | null;
  note: string | null;
  version: number;
  last_contact: string | null;
};

/** The last contact of an entry, counting only the calls, meetings and email `sight` can see. */
function lastOf(sight: Sight): string {
  return `CASE WHEN e.contact_id IS NOT NULL THEN ${lastContactSql('contact', 'e.contact_id', sight)}
  WHEN e.company_id IS NOT NULL THEN ${lastContactSql('company', 'e.company_id', sight)}
  ELSE ${lastContactSql('source', 'e.referral_source_id', sight)} END`;
}

const ORDER: Record<string, string> = {
  name: 'name COLLATE NOCASE',
  last: 'last_contact IS NOT NULL, last_contact',
  'follow-up': 'next_follow_up IS NULL, next_follow_up',
};

type Where = { clauses: string[]; params: string[] };

function addFilters(where: Where, filters: EntryFilters, today: string, sight: Sight): void {
  const last = lastOf(sight);
  const add = (sql: string, ...params: string[]) => {
    where.clauses.push(sql);
    where.params.push(...params);
  };
  if (filters.status) {
    add('e.status = ?', filters.status);
  }
  if (filters.days) {
    add(`(${last} IS NULL OR ${last} < ?)`, contactCutoff(filters.days, today));
  }
  if (filters.due === 'overdue') {
    add('e.next_follow_up < ?', today);
  }
  if (filters.due === 'today') {
    add("e.next_follow_up <= ? AND e.status NOT IN ('converted', 'not_now')", today);
  }
  if (filters.due === 'week') {
    add('e.next_follow_up BETWEEN ? AND ?', today, addDays(today, 7));
  }
  if (filters.show === 'contacted-week') {
    add(`${last} >= ?`, contactCutoff(7, today));
  }
  if (filters.show === 'converted-month') {
    add("e.status = 'converted' AND e.updated_at >= ?", `${today.slice(0, 8)}01`);
  }
  if (filters.role) {
    add(
      `EXISTS (SELECT 1 FROM company_contacts r WHERE r.contact_id = e.contact_id
        AND r.ended_on IS NULL AND r.role = ?)`,
      filters.role,
    );
  }
  if (filters.type) {
    add('co.entity_type = ?', filters.type);
  }
}

/** The entries of a list with the filters applied; last contact is computed in SQL. */
export function listEntries(
  db: DatabaseSync,
  listId: string,
  filters: EntryFilters,
  today: string,
  sight: Sight,
): EntryRow[] {
  const where: Where = { clauses: ['e.list_id = ?'], params: [listId] };
  addFilters(where, filters, today, sight);
  return db
    .prepare(
      `SELECT e.id, e.list_id, e.contact_id, e.company_id, e.referral_source_id, e.status,
         e.next_follow_up, e.note, e.version, co.entity_type, rs.kind AS referral_kind,
         coalesce(c.display_name, co.legal_name, rs.name) AS name,
         coalesce(e.company_id, (SELECT r.company_id FROM company_contacts r
           WHERE r.contact_id = e.contact_id AND r.ended_on IS NULL
           ORDER BY r.created_at, r.id LIMIT 1)) AS deal_company_id,
         (SELECT group_concat(DISTINCT r.role) FROM company_contacts r
           WHERE r.contact_id = e.contact_id AND r.ended_on IS NULL) AS roles,
         ${lastOf(sight)} AS last_contact
       FROM prospect_entries e LEFT JOIN contacts c ON c.id = e.contact_id
       LEFT JOIN companies co ON co.id = e.company_id
       LEFT JOIN referral_sources rs ON rs.id = e.referral_source_id
       WHERE ${where.clauses.join(' AND ')}
       ORDER BY ${ORDER[filters.sort] ?? ORDER.name}, name COLLATE NOCASE, e.id`,
    )
    .all(...where.params) as EntryRow[];
}

export type MembershipRow = {
  entry_id: string;
  list_id: string;
  list_name: string;
  status: string;
  next_follow_up: string | null;
};

/** The lists a contact or company is on, for its record page. */
export function listsOfRecord(
  db: DatabaseSync,
  actor: Actor,
  column: 'contact_id' | 'company_id' | 'referral_source_id',
  id: string,
): MembershipRow[] {
  const sight = sightOf(db, actor);
  const rows = db
    .prepare(
      `SELECT e.id AS entry_id, e.list_id, l.name AS list_name, l.owner_user_id, l.unit_id,
         e.status, e.next_follow_up
       FROM prospect_entries e JOIN prospect_lists l ON l.id = e.list_id
       WHERE e.${column} = ? AND l.archived_at IS NULL AND ${visibleSql(sight, 'prospect_lists', 'l')}
       ORDER BY l.name COLLATE NOCASE`,
    )
    .all(id) as (MembershipRow & { owner_user_id: string; unit_id: string })[];
  return rows.filter((row) => mayViewList(sight, actor, row));
}
