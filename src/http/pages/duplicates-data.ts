import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { COMPANY_MOVES, CONTACT_MOVES, hasHiddenLinks } from '../../commands/merge-moves.ts';

export type Candidate = {
  id: string;
  name: string;
  owner: string | null;
  city: string | null;
  deals: number;
  openDeals: number;
  /** People at a company, or companies a person is with. */
  links: number;
  loans: number;
  membership: string | null;
  createdAt: string;
  /** The import file, or null when the record was typed in. */
  source: string | null;
  /** False when the viewer cannot see all the work on the record, so cannot merge it. */
  mergeable: boolean;
};

export type Group = { key: string; members: Candidate[] };
export type Kind = 'company' | 'contact';

type KeyedRow = { key: string; id: string };

const COMPANY_GROUPS = `SELECT name_normalized AS key, id FROM companies
  WHERE archived_at IS NULL AND name_normalized IN (
    SELECT name_normalized FROM companies WHERE archived_at IS NULL
    GROUP BY name_normalized HAVING count(*) > 1)
  ORDER BY name_normalized, legal_name COLLATE NOCASE, id`;

const CONTACT_GROUPS = `SELECT m.value_normalized AS key, t.id FROM contact_methods m
  JOIN contacts t ON t.id = m.contact_id
  WHERE m.kind = 'email' AND t.archived_at IS NULL AND m.value_normalized IN (
    SELECT m2.value_normalized FROM contact_methods m2 JOIN contacts t2 ON t2.id = m2.contact_id
    WHERE m2.kind = 'email' AND t2.archived_at IS NULL
    GROUP BY m2.value_normalized HAVING count(DISTINCT t2.id) > 1)
  GROUP BY m.value_normalized, t.id ORDER BY m.value_normalized, t.display_name COLLATE NOCASE, t.id`;

const BASE = `u.display_name AS owner, x.created_at AS createdAt,
  (SELECT s.source_file FROM source_records s WHERE s.id = x.source_record_id) AS source`;

function companySql(sight: Sight): string {
  return `SELECT x.id, x.legal_name AS name, x.city, ${BASE},
    (SELECT count(*) FROM deals d WHERE d.company_id = x.id AND ${visibleSql(sight, 'deals', 'd')}) AS deals,
    (SELECT count(*) FROM deals d WHERE d.company_id = x.id AND d.status = 'open'
      AND ${visibleSql(sight, 'deals', 'd')}) AS openDeals,
    (SELECT count(*) FROM company_contacts cc WHERE cc.company_id = x.id AND cc.ended_on IS NULL) AS links,
    (SELECT count(*) FROM loans l WHERE l.borrower_company_id = x.id AND ${visibleSql(sight, 'loans', 'l')}) AS loans,
    (SELECT m.member_number FROM memberships m WHERE m.company_id = x.id AND m.closed_on IS NULL) AS membership
    FROM companies x LEFT JOIN users u ON u.id = x.owner_id WHERE x.id = ?`;
}

function contactSql(sight: Sight): string {
  const deals = `SELECT count(*) FROM deals d WHERE (d.primary_contact_id = x.id OR EXISTS
    (SELECT 1 FROM deal_contacts dc WHERE dc.deal_id = d.id AND dc.contact_id = x.id))
    AND ${visibleSql(sight, 'deals', 'd')}`;
  return `SELECT x.id, x.display_name AS name, x.city, ${BASE},
    (${deals}) AS deals,
    (${deals} AND d.status = 'open') AS openDeals,
    (SELECT count(*) FROM company_contacts cc WHERE cc.contact_id = x.id AND cc.ended_on IS NULL) AS links,
    (SELECT count(*) FROM loan_guarantors g JOIN loans l ON l.id = g.loan_id
      WHERE g.contact_id = x.id AND ${visibleSql(sight, 'loans', 'l')}) AS loans,
    (SELECT m.member_number FROM memberships m WHERE m.contact_id = x.id AND m.closed_on IS NULL) AS membership
    FROM contacts x LEFT JOIN users u ON u.id = x.owner_id WHERE x.id = ?`;
}

/** Possible duplicates with the figures that help choose; deals and loans count only what the viewer sees. */
export function duplicateGroups(db: DatabaseSync, actor: Actor, kind: Kind): Group[] {
  const sight = sightOf(db, actor);
  const moves = kind === 'company' ? COMPANY_MOVES : CONTACT_MOVES;
  const detail = db.prepare(kind === 'company' ? companySql(sight) : contactSql(sight));
  const groups = new Map<string, Group>();
  for (const row of db
    .prepare(kind === 'company' ? COMPANY_GROUPS : CONTACT_GROUPS)
    .all() as KeyedRow[]) {
    const found = detail.get(row.id) as Omit<Candidate, 'mergeable'>;
    const member = { ...found, mergeable: !hasHiddenLinks(db, sight, moves, row.id) };
    const group = groups.get(row.key) ?? { key: row.key, members: [] };
    group.members.push(member);
    groups.set(row.key, group);
  }
  return [...groups.values()];
}

/** Whether the viewer may merge at least one pair listed: admins always, managers where they see both. */
export function canMergeSome(db: DatabaseSync, actor: Actor, kind: Kind): boolean {
  if (actor.role !== 'admin' && actor.role !== 'manager') {
    return false;
  }
  return duplicateGroups(db, actor, kind).some(
    (group) => group.members.filter((member) => member.mergeable).length > 1,
  );
}

/** The other members of the duplicate group a record is in, as the duplicates page lists them. */
export function groupMembersOf(
  db: DatabaseSync,
  actor: Actor,
  kind: Kind,
  id: string,
): Candidate[] {
  const group = duplicateGroups(db, actor, kind).find((found) =>
    found.members.some((member) => member.id === id),
  );
  return (group?.members ?? []).filter((member) => member.id !== id);
}
