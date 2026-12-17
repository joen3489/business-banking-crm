import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, isScoped, visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/** One place a company or contact is linked from: `table.column` holds the record's id. */
export type Move = {
  table: string;
  column: string;
  /** What the preview calls these rows. */
  label: string;
  /** Columns that, with `column`, identify one row. Defaults to `id`. */
  key?: readonly string[];
  /** A literal condition for polymorphic tables, such as `object = 'company'`. */
  where?: string;
};

/** `table.column` to the keys of the rows that moved. A one-column key is stored as plain text. */
export type Moved = Record<string, (string | string[])[]>;

const UNIQUE_CODES = [1555, 2067];

/** The foreign keys and polymorphic columns that point at a company. Tested against the schema. */
export const COMPANY_MOVES: readonly Move[] = [
  { table: 'company_contacts', column: 'company_id', label: 'People' },
  { table: 'company_relations', column: 'company_a_id', label: 'Related companies' },
  { table: 'company_relations', column: 'company_b_id', label: 'Related companies' },
  { table: 'deals', column: 'company_id', label: 'Deals' },
  { table: 'loans', column: 'borrower_company_id', label: 'Loans' },
  { table: 'loan_guarantors', column: 'company_id', label: 'Guarantees' },
  { table: 'memberships', column: 'company_id', label: 'Memberships' },
  { table: 'activity_links', column: 'company_id', label: 'Notes, calls and emails' },
  { table: 'tasks', column: 'company_id', label: 'Tasks' },
  { table: 'referral_sources', column: 'company_id', label: 'Referral sources' },
  { table: 'prospect_entries', column: 'company_id', label: 'Prospect list entries' },
  { table: 'sequence_enrollments', column: 'company_id', label: 'Sequence enrollments' },
  { table: 'vendors', column: 'company_id', label: 'Vendor records' },
  { table: 'company_team', column: 'company_id', label: 'Relationship team' },
  {
    table: 'company_rm_source',
    column: 'company_id',
    label: 'Relationship manager source',
    key: [],
  },
  { table: 'company_profile_facts', column: 'company_id', label: 'Enrichment facts' },
  { table: 'enrichment_lookups', column: 'company_id', label: 'Enrichment lookups' },
  { table: 'contact_possible_matches', column: 'company_id', label: 'Possible matches' },
  { table: 'tableau_rows', column: 'company_id', label: 'Tableau rows' },
  { table: 'tableau_key_links', column: 'company_id', label: 'Tableau links' },
  {
    table: 'client_facts',
    column: 'company_id',
    label: 'Tableau figures',
    key: ['feed_id', 'row_key', 'column_key'],
  },
  {
    table: 'custom_values',
    column: 'record_id',
    label: 'Custom field values',
    key: ['field_id'],
    where: "object = 'company'",
  },
  {
    table: 'record_folders',
    column: 'record_id',
    label: 'Linked folders',
    where: "object = 'company'",
  },
  {
    table: 'source_records',
    column: 'record_id',
    label: 'Imported rows',
    where: "record_type = 'company'",
  },
  { table: 'favorites', column: 'record_id', label: 'Stars', where: "record_type = 'company'" },
];

export const CONTACT_MOVES: readonly Move[] = [
  { table: 'contact_methods', column: 'contact_id', label: 'Emails and phones' },
  { table: 'company_contacts', column: 'contact_id', label: 'Company roles' },
  { table: 'deal_contacts', column: 'contact_id', label: 'Deal roles', key: ['deal_id', 'role'] },
  { table: 'deals', column: 'primary_contact_id', label: 'Deals as primary contact' },
  { table: 'deal_vendors', column: 'contact_id', label: 'Vendor orders' },
  { table: 'loan_guarantors', column: 'contact_id', label: 'Guarantees' },
  { table: 'memberships', column: 'contact_id', label: 'Memberships' },
  { table: 'activity_links', column: 'contact_id', label: 'Notes, calls and emails' },
  { table: 'tasks', column: 'contact_id', label: 'Tasks' },
  { table: 'referral_sources', column: 'contact_id', label: 'Referral sources' },
  { table: 'prospect_entries', column: 'contact_id', label: 'Prospect list entries' },
  { table: 'sequence_enrollments', column: 'contact_id', label: 'Sequence enrollments' },
  { table: 'contact_possible_matches', column: 'contact_id', label: 'Possible matches' },
  {
    table: 'custom_values',
    column: 'record_id',
    label: 'Custom field values',
    key: ['field_id'],
    where: "object = 'contact'",
  },
  {
    table: 'record_folders',
    column: 'record_id',
    label: 'Linked folders',
    where: "object = 'contact'",
  },
  {
    table: 'source_records',
    column: 'record_id',
    label: 'Imported rows',
    where: "record_type = 'contact'",
  },
  { table: 'favorites', column: 'record_id', label: 'Stars', where: "record_type = 'contact'" },
];

export const moveName = (move: Move): string => `${move.table}.${move.column}`;
const keyOf = (move: Move): readonly string[] => move.key ?? ['id'];
const extra = (move: Move): string => (move.where ? ` AND ${move.where}` : '');

/** The rows linked to `id`, per move. */
export function countLinks(
  db: DatabaseSync,
  moves: readonly Move[],
  id: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const move of moves) {
    const sql = `SELECT ${SIGHT_CHECKED} count(*) AS n FROM ${move.table} WHERE ${move.column} = ?${extra(move)}`;
    counts[moveName(move)] = (db.prepare(sql).get(id) as { n: number }).n;
  }
  return counts;
}

/** Whether any row linked to `id` belongs to work the viewer cannot see. */
export function hasHiddenLinks(
  db: DatabaseSync,
  sight: Sight,
  moves: readonly Move[],
  id: string,
): boolean {
  if (sight.all) {
    return false;
  }
  return moves.some((move) => {
    if (!isScoped(move.table)) {
      return false;
    }
    const sql = `SELECT 1 FROM ${move.table} link WHERE link.${move.column} = ?${extra(move)}
      AND NOT (${visibleSql(sight, move.table, 'link')}) LIMIT 1`;
    return db.prepare(sql).get(id) !== undefined;
  });
}

function isUnique(error: unknown): boolean {
  return UNIQUE_CODES.includes((error as { errcode?: number }).errcode ?? 0);
}

function moveOne(db: DatabaseSync, move: Move, ids: { from: string; to: string }): Moved[string] {
  const keys = keyOf(move);
  const select = keys.length ? keys.join(', ') : '1 AS only_row';
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} ${select} FROM ${move.table} WHERE ${move.column} = ?${extra(move)}`,
    )
    .all(ids.from) as Record<string, string>[];
  const test = [`${move.column} = ?`, ...keys.map((key) => `${key} = ?`)].join(' AND ');
  const update = db.prepare(
    `UPDATE ${SIGHT_CHECKED} ${move.table} SET ${move.column} = ? WHERE ${test}${extra(move)}`,
  );
  const moved: Moved[string] = [];
  for (const row of rows) {
    const values = keys.map((key) => String(row[key]));
    try {
      update.run(ids.to, ids.from, ...values);
      moved.push(values.length === 1 ? (values[0] ?? '') : values);
    } catch (error) {
      if (!isUnique(error)) {
        throw error;
      }
      // The survivor already holds the same thing (the same role, member number, fact); it stays put.
    }
  }
  return moved;
}

/** Points the loser's rows at the survivor, one row at a time; a row that would duplicate one stays. */
export function moveLinks(
  db: DatabaseSync,
  moves: readonly Move[],
  ids: { from: string; to: string },
  skip: readonly string[] = [],
): Moved {
  const moved: Moved = {};
  for (const move of moves) {
    if (!skip.includes(moveName(move))) {
      moved[moveName(move)] = moveOne(db, move, ids);
    }
  }
  return moved;
}

/** Undo: the recorded rows go back from the survivor to the loser. */
export function moveBack(
  db: DatabaseSync,
  moves: readonly Move[],
  moved: Moved,
  ids: { from: string; to: string },
): void {
  for (const move of moves) {
    const keys = keyOf(move);
    const test = [`${move.column} = ?`, ...keys.map((key) => `${key} = ?`)].join(' AND ');
    const update = db.prepare(
      `UPDATE ${SIGHT_CHECKED} ${move.table} SET ${move.column} = ? WHERE ${test}${extra(move)}`,
    );
    for (const entry of moved[moveName(move)] ?? []) {
      update.run(ids.to, ids.from, ...(Array.isArray(entry) ? entry : [entry]));
    }
  }
}
