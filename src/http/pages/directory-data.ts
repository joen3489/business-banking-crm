import type { DatabaseSync } from 'node:sqlite';
import { likePattern, ownerFilter } from './filters.ts';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { contactDaysFrom, lastContactSql, notContactedClause } from '../../domain/last-contact.ts';
import { productDealSql } from '../../domain/relationships.ts';
import { visibleSql } from '../../auth/scope.ts';
import type { RecordKind } from '../../domain/last-contact.ts';
import { normalizeName } from '../../domain/normalize.ts';
import { onTeamSql } from '../../domain/company-team.ts';
import { dueForTouchClause } from '../../domain/touch.ts';

export type CompanyListRow = {
  id: string;
  legal_name: string;
  dba_name: string | null;
  lifecycle: string;
  owner_name: string | null;
  branch_name: string | null;
  city: string | null;
  state: string | null;
  entity_type: string | null;
  industry: string | null;
  archived_at: string | null;
  tier: string | null;
  /** Open product deals on the company that the viewer's team can see. */
  open_deals: number;
  /** The latest call, meeting or email the viewer's team can see; null when none. */
  last_contact: string | null;
};

export type ContactListRow = {
  id: string;
  display_name: string;
  title: string | null;
  owner_name: string | null;
  archived_at: string | null;
  companies: string | null;
  /** The current companies as JSON `[{"id","name"}]`, for links; null when none. */
  company_links: string | null;
  email: string | null;
  phone: string | null;
  found_by: string | null;
  met_at: string | null;
};

export type ListFilters = {
  q: string;
  owner: string;
  lifecycle: string;
  branch: string;
  /** Not contacted in this many days; 0 for no filter. */
  days: number;
  archived: boolean;
  /** `apollo` lists contacts Apollo found who have not been marked met. */
  found: string;
  /** Companies: a relationship tier; `1` for those due for a touch; `mine` for my relationship team. */
  tier: string;
  due: string;
  team: string;
};

export function readFilters(url: URL): ListFilters {
  const get = (name: string) => url.searchParams.get(name)?.trim() ?? '';
  return {
    q: get('q'),
    owner: get('owner'),
    lifecycle: get('lifecycle'),
    branch: get('branch'),
    days: contactDaysFrom(get('days')),
    archived: get('archived') === '1',
    found: get('found') === 'apollo' ? 'apollo' : '',
    tier: get('tier'),
    due: ['1', 'on'].includes(get('due')) ? '1' : '',
    team: get('team') === 'mine' ? 'mine' : '',
  };
}

type Where = { clauses: string[]; params: string[] };

function ownerClause(where: Where, owner: string, actor: Actor): void {
  const clause = ownerFilter('t.owner_id', owner, actor.id);
  if (clause) {
    where.clauses.push(clause.sql);
    where.params.push(...clause.params);
  }
}

function sharedClauses(
  db: DatabaseSync,
  filters: ListFilters,
  actor: Actor,
  kind: RecordKind,
): Where {
  const where: Where = { clauses: [], params: [] };
  if (!filters.archived) {
    where.clauses.push('t.archived_at IS NULL');
  }
  ownerClause(where, filters.owner, actor);
  const today = configuredToday();
  const contacted = notContactedClause(kind, 't.id', filters.days, today, sightOf(db, actor));
  if (contacted) {
    where.clauses.push(contacted.sql);
    where.params.push(...contacted.params);
  }
  return where;
}

/** Tier, "Due for a touch" and "On my team" on the companies list. */
function coverageClauses(db: DatabaseSync, actor: Actor, filters: ListFilters, where: Where): void {
  if (filters.tier) {
    where.clauses.push('t.tier = ?');
    where.params.push(filters.tier);
  }
  if (filters.team) {
    where.clauses.push(onTeamSql('t'));
    where.params.push(actor.id);
  }
  if (filters.due) {
    const due = dueForTouchClause(db, 't', configuredToday(), sightOf(db, actor));
    where.clauses.push(due.sql);
    where.params.push(...due.params.map(String));
  }
}

export function listCompanies(
  db: DatabaseSync,
  actor: Actor,
  filters: ListFilters,
): CompanyListRow[] {
  const where = sharedClauses(db, filters, actor, 'company');
  if (filters.q) {
    where.clauses.push(
      `(t.name_normalized LIKE ? ESCAPE '\\' OR lower(t.dba_name) LIKE ? ESCAPE '\\'
        OR lower(t.city) LIKE ? ESCAPE '\\')`,
    );
    const pattern = likePattern(normalizeName(filters.q) || filters.q.toLowerCase());
    where.params.push(pattern, pattern, pattern);
  }
  if (filters.lifecycle) {
    where.clauses.push('t.lifecycle = ?');
    where.params.push(filters.lifecycle);
  }
  if (filters.branch) {
    where.clauses.push('t.branch_id = ?');
    where.params.push(filters.branch);
  }
  coverageClauses(db, actor, filters, where);
  const sight = sightOf(db, actor);
  const conditions = where.clauses.length ? `WHERE ${where.clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT t.id, t.legal_name, t.dba_name, t.lifecycle, u.display_name AS owner_name,
              b.name AS branch_name, t.city, t.state, t.entity_type, t.industry, t.archived_at,
              t.tier,
              (SELECT count(*) FROM deals d WHERE d.company_id = t.id AND d.status = 'open'
                 AND ${productDealSql('d')} AND ${visibleSql(sight, 'deals', 'd')}) AS open_deals,
              ${lastContactSql('company', 't.id', sight)} AS last_contact
       FROM companies t LEFT JOIN users u ON u.id = t.owner_id
       LEFT JOIN branches b ON b.id = t.branch_id ${conditions}
       ORDER BY t.legal_name COLLATE NOCASE, t.id`,
    )
    .all(...where.params) as CompanyListRow[];
}

const PRIMARY_METHOD = `(SELECT value FROM contact_methods m WHERE m.contact_id = t.id
  AND m.kind = '%KIND%' AND m.is_primary = 1)`;

export function listContacts(
  db: DatabaseSync,
  actor: Actor,
  filters: ListFilters,
): ContactListRow[] {
  const where = sharedClauses(db, filters, actor, 'contact');
  if (filters.q) {
    where.clauses.push(
      `(t.name_normalized LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM contact_methods m
        WHERE m.contact_id = t.id AND m.value_normalized LIKE ? ESCAPE '\\'))`,
    );
    where.params.push(
      likePattern(normalizeName(filters.q) || filters.q.toLowerCase()),
      likePattern(filters.q.toLowerCase()),
    );
  }
  if (filters.found === 'apollo') {
    where.clauses.push("t.found_by = 'apollo' AND t.met_at IS NULL");
  }
  const conditions = where.clauses.length ? `WHERE ${where.clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT t.id, t.display_name, t.title, u.display_name AS owner_name, t.archived_at,
        t.found_by, t.met_at,
        (SELECT group_concat(c.legal_name, ', ') FROM company_contacts l
          JOIN companies c ON c.id = l.company_id
          WHERE l.contact_id = t.id AND l.ended_on IS NULL) AS companies,
        (SELECT json_group_array(json_object('id', c.id, 'name', c.legal_name))
          FROM company_contacts l JOIN companies c ON c.id = l.company_id
          WHERE l.contact_id = t.id AND l.ended_on IS NULL) AS company_links,
        ${PRIMARY_METHOD.replace('%KIND%', 'email')} AS email,
        ${PRIMARY_METHOD.replace('%KIND%', 'phone')} AS phone
       FROM contacts t LEFT JOIN users u ON u.id = t.owner_id ${conditions}
       ORDER BY t.display_name COLLATE NOCASE, t.id`,
    )
    .all(...where.params) as ContactListRow[];
}

export type PersonRow = {
  link_id: string;
  contact_id: string;
  display_name: string;
  role: string;
  ownership_bps: number | null;
  started_on: string | null;
  ended_on: string | null;
  version: number;
  email: string | null;
  phone: string | null;
  found_by: string | null;
  met_at: string | null;
};

/** The people at a company, current first, with their primary email and phone. */
export function peopleAtCompany(db: DatabaseSync, companyId: string): PersonRow[] {
  return db
    .prepare(
      `SELECT l.id AS link_id, t.id AS contact_id, t.display_name, l.role, l.ownership_bps,
        l.started_on, l.ended_on, l.version, t.found_by, t.met_at,
        ${PRIMARY_METHOD.replace('%KIND%', 'email')} AS email,
        ${PRIMARY_METHOD.replace('%KIND%', 'phone')} AS phone
       FROM company_contacts l JOIN contacts t ON t.id = l.contact_id
       WHERE l.company_id = ?
       ORDER BY l.ended_on IS NOT NULL, t.display_name COLLATE NOCASE, l.id`,
    )
    .all(companyId) as PersonRow[];
}

export type RoleRow = {
  link_id: string;
  company_id: string;
  legal_name: string;
  role: string;
  ownership_bps: number | null;
  started_on: string | null;
  ended_on: string | null;
  version: number;
};

/** The companies a contact works or worked at. */
export function companiesOfContact(db: DatabaseSync, contactId: string): RoleRow[] {
  return db
    .prepare(
      `SELECT l.id AS link_id, c.id AS company_id, c.legal_name, l.role, l.ownership_bps,
        l.started_on, l.ended_on, l.version
       FROM company_contacts l JOIN companies c ON c.id = l.company_id
       WHERE l.contact_id = ?
       ORDER BY l.ended_on IS NOT NULL, c.legal_name COLLATE NOCASE, l.id`,
    )
    .all(contactId) as RoleRow[];
}

export type MethodRow = {
  id: string;
  kind: string;
  label: string | null;
  value: string;
  is_primary: number;
  bounced_at: string | null;
  version: number;
};

export function methodsOfContact(db: DatabaseSync, contactId: string): MethodRow[] {
  return db
    .prepare(
      `SELECT id, kind, label, value, is_primary, bounced_at, version FROM contact_methods
       WHERE contact_id = ? ORDER BY kind, is_primary DESC, created_at, id`,
    )
    .all(contactId) as MethodRow[];
}
