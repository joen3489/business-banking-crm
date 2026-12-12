import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { depositsOf } from './prep-facts.ts';

/** What the viewer may see of one company's money: Tableau deposits and booked loan balances. */
export type Figures = { depositsCents: number; loansCents: number };

export type RelationKind = 'parent' | 'subsidiary' | 'affiliate' | 'common_owner' | 'other';

/** A company tied to the one on the page: by a stored link, or found because the same person owns both. */
export type RelatedCompany = {
  companyId: string;
  name: string;
  archived: boolean;
  /** How the other company stands to this one; `same_owner` is found, never stored. */
  kind: RelationKind | 'same_owner';
  note: string | null;
  linkId: string | null;
  linkKind: string | null;
  version: number | null;
  /** The people who own both, for a found tie. */
  owners: string[];
  figures: Figures;
};

const EMPTY: Figures = { depositsCents: 0, loansCents: 0 };

/** Deposits and booked loan balances of one company, left out where the viewer's sight does not reach. */
export function figuresOf(db: DatabaseSync, sight: Sight, companyId: string): Figures {
  const loans = db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(l.current_balance_cents, l.original_amount_cents)), 0) AS cents
       FROM loans l
       WHERE l.borrower_company_id = ? AND l.status = 'booked' AND l.closed_on IS NULL
         AND ${visibleSql(sight, 'loans', 'l')}`,
    )
    .get(companyId) as { cents: number };
  return {
    depositsCents: depositsOf(db, sight, companyId)?.cents ?? 0,
    loansCents: loans.cents,
  };
}

export const totalOf = (figures: Figures): number => figures.depositsCents + figures.loansCents;

type StoredRow = {
  link_id: string;
  link_kind: string;
  note: string | null;
  version: number;
  this_is_a: number;
  other_id: string;
  name: string;
  archived_at: string | null;
};

function relationKind(row: StoredRow): RelationKind {
  if (row.link_kind === 'parent_of') {
    return row.this_is_a === 1 ? 'subsidiary' : 'parent';
  }
  return row.link_kind as RelationKind;
}

function storedLinks(db: DatabaseSync, companyId: string): StoredRow[] {
  return db
    .prepare(
      `SELECT r.id AS link_id, r.kind AS link_kind, r.note, r.version,
         r.company_a_id = ?1 AS this_is_a, o.id AS other_id, o.legal_name AS name, o.archived_at
       FROM company_relations r
       JOIN companies o ON o.id = CASE WHEN r.company_a_id = ?1 THEN r.company_b_id ELSE r.company_a_id END
       WHERE (r.company_a_id = ?1 OR r.company_b_id = ?1) AND o.merged_into_id IS NULL
       ORDER BY o.legal_name COLLATE NOCASE, o.id`,
    )
    .all(companyId) as StoredRow[];
}

type FoundRow = { id: string; name: string; owners: string };

/** Other live companies where a current contact of this company is also an owner. */
function sameOwnerCompanies(db: DatabaseSync, companyId: string): FoundRow[] {
  return db
    .prepare(
      `SELECT o.id, o.legal_name AS name, group_concat(DISTINCT p.display_name) AS owners
       FROM company_contacts mine
       JOIN company_contacts theirs ON theirs.contact_id = mine.contact_id
         AND theirs.role = 'owner' AND theirs.ended_on IS NULL AND theirs.company_id <> mine.company_id
       JOIN companies o ON o.id = theirs.company_id AND o.archived_at IS NULL AND o.merged_into_id IS NULL
       JOIN contacts p ON p.id = mine.contact_id AND p.archived_at IS NULL
       WHERE mine.company_id = ? AND mine.ended_on IS NULL
       GROUP BY o.id ORDER BY o.legal_name COLLATE NOCASE, o.id`,
    )
    .all(companyId) as FoundRow[];
}

/**
 * The companies tied to this one, stored links first and then the ones found by a shared owner. Every
 * company is directory data, so none is hidden; the figures follow the viewer's sight, so work in a
 * team the viewer cannot see adds nothing to them.
 */
export function relatedCompanies(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): RelatedCompany[] {
  const stored = storedLinks(db, companyId).map((row): RelatedCompany => ({
    companyId: row.other_id,
    name: row.name,
    archived: row.archived_at !== null,
    kind: relationKind(row),
    note: row.note,
    linkId: row.link_id,
    linkKind: row.link_kind,
    version: row.version,
    owners: [],
    figures: figuresOf(db, sight, row.other_id),
  }));
  const linked = new Set(stored.map((row) => row.companyId));
  const found = sameOwnerCompanies(db, companyId)
    .filter((row) => !linked.has(row.id))
    .map((row): RelatedCompany => ({
      companyId: row.id,
      name: row.name,
      archived: false,
      kind: 'same_owner',
      note: null,
      linkId: null,
      linkKind: null,
      version: null,
      owners: row.owners.split(','),
      figures: figuresOf(db, sight, row.id),
    }));
  return [...stored, ...found];
}

/** This company's figures plus those of every related company: the household. */
export function householdFigures(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
  related: RelatedCompany[],
): Figures {
  return [figuresOf(db, sight, companyId), ...related.map((row) => row.figures)].reduce(
    (sum, next) => ({
      depositsCents: sum.depositsCents + next.depositsCents,
      loansCents: sum.loansCents + next.loansCents,
    }),
    EMPTY,
  );
}

export type OtherBusiness = {
  companyId: string;
  name: string;
  role: string;
  ownershipBps: number | null;
  figures: Figures;
};

/** Every live company the contact holds a current role at, apart from `exceptCompanyId`. */
export function otherBusinesses(
  db: DatabaseSync,
  sight: Sight,
  contactId: string,
  exceptCompanyId: string | null,
): OtherBusiness[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name AS name, l.role, l.ownership_bps FROM company_contacts l
       JOIN companies c ON c.id = l.company_id
       WHERE l.contact_id = ? AND l.ended_on IS NULL AND c.archived_at IS NULL
         AND c.merged_into_id IS NULL AND c.id <> ?
       ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all(contactId, exceptCompanyId ?? '') as {
    id: string;
    name: string;
    role: string;
    ownership_bps: number | null;
  }[];
  return rows.map((row) => ({
    companyId: row.id,
    name: row.name,
    role: row.role,
    ownershipBps: row.ownership_bps,
    figures: figuresOf(db, sight, row.id),
  }));
}
