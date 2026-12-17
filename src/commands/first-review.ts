import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { updateRow } from './shared.ts';

/**
 * A company's first relationship review: the earliest annual review date among its open loans
 * held outside a walled team (the rule migration 0071 used for existing companies). After that
 * each saved review moves it twelve months (`nextReviewAfter`). A walled loan's date never moves
 * onto the shared company, and a company that already has a date keeps it.
 */
export function seedFirstReview(db: DatabaseSync, companyId: string | null, now: string): void {
  if (companyId === null) {
    return;
  }
  const row = db
    .prepare(
      `${SIGHT_CHECKED}
       WITH RECURSIVE walled(id) AS (
         SELECT id FROM units WHERE segregated = 1
         UNION SELECT u.id FROM units u JOIN walled w ON u.parent_id = w.id
       )
       SELECT c.next_review_on AS current, (
         SELECT MIN(l.next_review_on) FROM loans l
         WHERE l.borrower_company_id = c.id AND l.closed_on IS NULL
           AND l.archived_at IS NULL AND l.next_review_on IS NOT NULL
           AND l.status NOT IN ('paid_off', 'charged_off')
           AND l.unit_id NOT IN (SELECT id FROM walled)
       ) AS earliest
       FROM companies c WHERE c.id = ? AND c.archived_at IS NULL`,
    )
    .get(companyId) as { current: string | null; earliest: string | null } | undefined;
  if (row && row.current === null && row.earliest !== null) {
    updateRow(db, 'companies', companyId, now, { next_review_on: row.earliest });
  }
}
