import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { companyPath, contactPath, dealPath, loanPath } from './paths.ts';

export const RECENT_LIMIT = 10;
const OWN_LIMIT = 40;
const TABLES: Record<
  string,
  { table: string; column: string; scoped: boolean; archivable: boolean }
> = {
  company: { table: 'companies', column: 'legal_name', scoped: false, archivable: true },
  contact: { table: 'contacts', column: 'display_name', scoped: false, archivable: true },
  deal: { table: 'deals', column: 'name', scoped: true, archivable: false },
  loan: { table: 'loans', column: 'loan_number', scoped: true, archivable: false },
};

export type Touch = { record_type: string; record_id: string };

function nameOf(db: DatabaseSync, actor: Actor, touch: Touch): string | null {
  const source = TABLES[touch.record_type];
  if (!source) {
    return null;
  }
  const sight = sightOf(db, actor);
  const live = source.archivable ? ' AND r.archived_at IS NULL' : '';
  const seen = source.scoped ? ` AND ${visibleSql(sight, source.table, 'r')}` : '';
  const row = db
    .prepare(
      `SELECT r.${source.column} AS name FROM ${source.table} r WHERE r.id = ?${live}${seen}`,
    )
    .get(touch.record_id) as { name: string } | undefined;
  return row?.name ?? null;
}

/** The names of the records this person last created or changed, newest first, that they can see. */
export function recentRecordNames(db: DatabaseSync, actor: Actor): string[] {
  const touches = db
    .prepare(
      `SELECT record_type, record_id, max(id) AS last FROM audit_log
       WHERE actor_id = ? AND record_type IN ('company', 'contact', 'deal', 'loan')
       GROUP BY record_type, record_id ORDER BY last DESC LIMIT 40`,
    )
    .all(actor.id) as Touch[];
  const names: string[] = [];
  for (const touch of touches) {
    const name = nameOf(db, actor, touch);
    if (name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names.slice(0, RECENT_LIMIT);
}

function ownNames(db: DatabaseSync, sql: string, actor: Actor): string[] {
  return (db.prepare(`${sql} LIMIT ${OWN_LIMIT}`).all(actor.id) as { name: string }[]).map(
    (row) => row.name,
  );
}

/**
 * What the search box offers as you type: the records you changed last, then your own companies,
 * contacts and open deals. Deals go through the viewer's sight like every other read of a deal.
 */
export function searchSuggestions(db: DatabaseSync, actor: Actor): string[] {
  const sight = sightOf(db, actor);
  const own = [
    `SELECT legal_name AS name FROM companies WHERE owner_id = ? AND archived_at IS NULL
     ORDER BY legal_name COLLATE NOCASE`,
    `SELECT display_name AS name FROM contacts WHERE owner_id = ? AND archived_at IS NULL
     ORDER BY display_name COLLATE NOCASE`,
    `SELECT d.name AS name FROM deals d
     WHERE d.owner_id = ? AND d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}
     ORDER BY d.name COLLATE NOCASE`,
  ].flatMap((sql) => ownNames(db, sql, actor));
  return [...new Set([...recentRecordNames(db, actor), ...own])];
}

/** A record the viewer opened lately, as a link. */
export type RecentLink = { href: string; title: string; kind: string };
/** The search box's suggestions and the records the viewer opened lately. */
export type Recents = { names: string[]; links: RecentLink[] };

type Viewed = { kind: string; path: (id: string) => string; sql: string; scoped?: string };

const VIEWED: Record<string, Viewed> = {
  company: {
    kind: 'Company',
    path: companyPath,
    sql: 'SELECT legal_name AS name FROM companies r WHERE r.id = ? AND r.archived_at IS NULL',
  },
  contact: {
    kind: 'Contact',
    path: contactPath,
    sql: 'SELECT display_name AS name FROM contacts r WHERE r.id = ? AND r.archived_at IS NULL',
  },
  deal: {
    kind: 'Deal',
    path: dealPath,
    sql: 'SELECT name FROM deals r WHERE r.id = ?',
    scoped: 'deals',
  },
  loan: {
    kind: 'Loan',
    path: loanPath,
    sql: "SELECT 'Loan ' || loan_number AS name FROM loans r WHERE r.id = ?",
    scoped: 'loans',
  },
};

export function viewedLink(db: DatabaseSync, sight: Sight, touch: Touch): RecentLink | null {
  const source = VIEWED[touch.record_type];
  if (!source) {
    return null;
  }
  const seen = source.scoped ? ` AND ${visibleSql(sight, source.scoped, 'r')}` : '';
  const row = db.prepare(`${source.sql}${seen}`).get(touch.record_id) as
    { name: string } | undefined;
  return row ? { href: source.path(touch.record_id), title: row.name, kind: source.kind } : null;
}

/**
 * The records this person opened last (from `record_views`), newest first. A deal or loan that
 * has since moved behind a wall, and an archived company or contact, is left out.
 */
export function recentRecords(db: DatabaseSync, actor: Actor): RecentLink[] {
  const touches = db
    .prepare(
      `SELECT record_type, record_id FROM record_views
       WHERE user_id = ? AND record_type IN ('company', 'contact', 'deal', 'loan')
       GROUP BY record_type, record_id ORDER BY max(viewed_at) DESC, max(id) DESC LIMIT ?`,
    )
    .all(actor.id, OWN_LIMIT) as Touch[];
  const sight = sightOf(db, actor);
  const links: RecentLink[] = [];
  for (const touch of touches) {
    const found = viewedLink(db, sight, touch);
    if (found && links.length < RECENT_LIMIT) {
      links.push(found);
    }
  }
  return links;
}

/** What every page's top bar needs: suggestions for the search box and the New menu's recents. */
export function recentsFor(db: DatabaseSync, actor: Actor): Recents {
  return { names: searchSuggestions(db, actor), links: recentRecords(db, actor) };
}
