import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { loanWallSql } from '../tableau/facts-sql.ts';

/**
 * Product holdings: what a company already has with the credit union, by product family. A family
 * is held when an admin-mapped Tableau column (`holding_columns`) has a value other than empty or
 * zero for the company, or when the company has a booked loan, that the viewer sees, whose product is
 * in the family. Loan-keyed Tableau facts follow their loan's wall (`loanWallSql`).
 */
export type Holding = {
  company_id: string;
  family: string;
  /** What shows it: the Tableau column's label, or "Booked loan 1234". */
  label: string;
  value: string;
  /** The Tableau feed's name, or "CRM loans". */
  source: string;
  /** When the value was true: the fact's as-of, or the loan's balance date or origination. */
  as_of: string | null;
};

/** One company's holdings, or with no company every company's: Tableau facts and booked loans. */
function holdingsSql(sight: Sight, oneCompany: boolean): string {
  const company = (column: string) => (oneCompany ? `AND ${column} = ?` : '');
  return `SELECT f.company_id, h.family, c.label, f.value_text AS value, d.name AS source,
                 f.as_of AS as_of
    FROM holding_columns h
    JOIN tableau_columns c ON c.feed_id = h.feed_id AND c.column_key = h.column_key
    JOIN tableau_feeds d ON d.id = c.feed_id
    JOIN client_facts f ON f.feed_id = c.feed_id AND f.column_key = c.column_key
    JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
    WHERE r.stale_at IS NULL AND trim(f.value_text) <> '' AND coalesce(f.sort_value, 1) <> 0
      ${company('f.company_id')} AND ${loanWallSql('f', 'd.key_kind', sight)}
  UNION ALL
  SELECT l.borrower_company_id, pr.family, 'Booked loan ' || coalesce(l.loan_number, ''),
         pr.label, 'CRM loans', coalesce(l.balance_as_of, l.originated_on)
    FROM loans l JOIN products pr ON pr.key = l.product
    WHERE l.status = 'booked' AND l.archived_at IS NULL AND l.borrower_company_id IS NOT NULL
      ${company('l.borrower_company_id')} AND ${visibleSql(sight, 'loans', 'l')}`;
}

/** The company's holdings the viewer may see, grouped by family. */
export function holdingsOf(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): Map<string, Holding[]> {
  const rows = db
    .prepare(`${holdingsSql(sight, true)} ORDER BY 2, 3`)
    .all(companyId, companyId) as Holding[];
  return groupBy(rows, (row) => row.family);
}

/** Every company's held families the viewer may see: company id to the set of family keys. */
export function heldFamiliesByCompany(db: DatabaseSync, sight: Sight): Map<string, Set<string>> {
  const rows = db
    .prepare(`SELECT DISTINCT company_id, family FROM (${holdingsSql(sight, false)})`)
    .all() as { company_id: string; family: string }[];
  const held = new Map<string, Set<string>>();
  rows.forEach((row) =>
    held.set(row.company_id, (held.get(row.company_id) ?? new Set()).add(row.family)),
  );
  return held;
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  rows.forEach((row) => groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]));
  return groups;
}

/** The families that count as treasury products for the prep-sheet rule "No treasury products". */
export const TREASURY_FAMILY = 'treasury';
