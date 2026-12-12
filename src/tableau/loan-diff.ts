import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/** A balance differs when it is off by more than this many cents, or by more than this share of the CRM balance. */
export const BALANCE_TOLERANCE_CENTS = 100;
export const BALANCE_TOLERANCE_BPS = 50;

export type LoanDifference = {
  loanId: string;
  loanNumber: string;
  borrowerId: string | null;
  borrowerName: string | null;
  feed: string;
  /** The date Tableau's report last listed the loan. */
  seenOn: string;
  balance: { crmCents: number; crmAsOf: string | null; tableauCents: number } | null;
  maturity: { crmOn: string; tableauOn: string } | null;
};

type Found = {
  id: string;
  loan_number: string;
  borrower_company_id: string | null;
  legal_name: string | null;
  feed: string;
  seen_at: string;
  crm_balance: number | null;
  balance_as_of: string | null;
  crm_maturity: string | null;
  tableau_balance: number | null;
  tableau_maturity: string | null;
};

/** The Tableau kept column of the loan's row whose label holds `word`, of the given kind, as `field`. */
function factOf(field: 'sort_value' | 'value_text', kind: 'money' | 'date', word: string): string {
  return `(SELECT f.${field} FROM client_facts f
    JOIN tableau_columns k ON k.feed_id = f.feed_id AND k.column_key = f.column_key
    WHERE f.feed_id = r.feed_id AND f.row_key = r.key_text AND k.kind = '${kind}'
      AND lower(k.label) LIKE '%${word}%' ORDER BY k.position LIMIT 1)`;
}

/** Whether the CRM and Tableau balances are far enough apart to flag. */
export function balanceDiffers(crmCents: number, tableauCents: number): boolean {
  const gap = Math.abs(crmCents - tableauCents);
  const share = (Math.max(crmCents, tableauCents) * BALANCE_TOLERANCE_BPS) / 10_000;
  return gap > BALANCE_TOLERANCE_CENTS && gap > share;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function differenceOf(row: Found): LoanDifference | null {
  const balance =
    row.crm_balance !== null &&
    row.tableau_balance !== null &&
    balanceDiffers(row.crm_balance, Math.round(row.tableau_balance))
      ? {
          crmCents: row.crm_balance,
          crmAsOf: row.balance_as_of,
          tableauCents: Math.round(row.tableau_balance),
        }
      : null;
  const maturity =
    row.crm_maturity !== null &&
    row.tableau_maturity !== null &&
    ISO_DATE.test(row.tableau_maturity) &&
    row.crm_maturity !== row.tableau_maturity
      ? { crmOn: row.crm_maturity, tableauOn: row.tableau_maturity }
      : null;
  if (!balance && !maturity) {
    return null;
  }
  return {
    loanId: row.id,
    loanNumber: row.loan_number,
    borrowerId: row.borrower_company_id,
    borrowerName: row.legal_name,
    feed: row.feed,
    seenOn: row.seen_at.slice(0, 10),
    balance,
    maturity,
  };
}

/**
 * Open CRM loans the viewer may see whose loan number a live row of a loan-keyed Tableau feed lists,
 * where the outstanding balance or the maturity date differs. `only` narrows the answer to the loans with those ids or loan numbers.
 */
export function loanDifferences(
  db: DatabaseSync,
  sight: Sight,
  only?: { by: 'id' | 'loan_number'; values: readonly string[] },
): LoanDifference[] {
  if (only && only.values.length === 0) {
    return [];
  }
  const narrow = only ? `AND l.${only.by} IN (${only.values.map(() => '?').join(', ')})` : '';
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, l.borrower_company_id, c.legal_name, d.name AS feed,
         r.last_seen_at AS seen_at, l.current_balance_cents AS crm_balance, l.balance_as_of,
         l.maturity_on AS crm_maturity, ${factOf('sort_value', 'money', 'balance')} AS tableau_balance,
         ${factOf('value_text', 'date', 'matur')} AS tableau_maturity
       FROM loans l JOIN tableau_rows r ON r.key_text = l.loan_number AND r.stale_at IS NULL
       JOIN tableau_feeds d ON d.id = r.feed_id AND d.key_kind = 'loan_number'
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       WHERE l.closed_on IS NULL AND ${visibleSql(sight, 'loans', 'l')} ${narrow}
       ORDER BY c.legal_name COLLATE NOCASE, l.loan_number, l.id`,
    )
    .all(...(only?.values ?? [])) as Found[];
  return rows.flatMap((row) => differenceOf(row) ?? []);
}

export type NotAMember = {
  companyId: string;
  companyName: string;
  memberNumber: string;
  feed: string;
  seenOn: string;
  why: string;
};

/**
 * Companies a member-number feed lists whose CRM record is a Prospect or holds no open membership.
 * Directory data: a company the viewer can see in any team is listed, with no loan figure in it.
 */
export function membersInTableauOnly(db: DatabaseSync): NotAMember[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name, r.key_text AS member_number, d.name AS feed, r.last_seen_at AS seen_at,
         EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = c.id AND m.closed_on IS NULL
           AND m.archived_at IS NULL) AS open_member
       FROM tableau_rows r JOIN tableau_feeds d ON d.id = r.feed_id AND d.key_kind = 'member_number'
       JOIN companies c ON c.id = r.company_id
       WHERE r.stale_at IS NULL AND c.archived_at IS NULL
         AND (c.lifecycle = 'prospect' OR NOT EXISTS (
           SELECT 1 FROM memberships m WHERE m.company_id = c.id AND m.closed_on IS NULL
             AND m.archived_at IS NULL))
       ORDER BY c.legal_name COLLATE NOCASE, r.key_text`,
    )
    .all() as Array<{
    id: string;
    legal_name: string;
    member_number: string;
    feed: string;
    seen_at: string;
    open_member: number;
  }>;
  return rows.map((row) => ({
    companyId: row.id,
    companyName: row.legal_name,
    memberNumber: row.member_number,
    feed: row.feed,
    seenOn: row.seen_at.slice(0, 10),
    why: row.open_member === 0 ? 'No open membership in the CRM' : 'Prospect in the CRM',
  }));
}
