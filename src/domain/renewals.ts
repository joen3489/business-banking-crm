import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';

/**
 * Where a maturing loan's renewal stands. A renewal deal the viewer cannot see is reported only as
 * "in progress": no stage, link or amount.
 */
export type Renewal =
  | { state: 'none' }
  | { state: 'hidden' }
  | { state: 'open' | 'won'; dealId: string; stage: string };

type RenewalRow = {
  loan_id: string;
  deal_id: string;
  status: 'open' | 'won';
  stage: string;
  seen: number;
};

/** Visible open deals first, then visible won ones, then any the viewer cannot see. */
function rank(row: RenewalRow): number {
  if (!row.seen) {
    return 2;
  }
  return row.status === 'open' ? 0 : 1;
}

/** The renewal of each loan: open or won deals that name it; lost and archived deals do not count. */
export function renewalsOf(
  db: DatabaseSync,
  sight: Sight,
  loanIds: readonly string[],
): Map<string, Renewal> {
  const found = new Map<string, Renewal>();
  if (loanIds.length === 0) {
    return found;
  }
  // Whether some renewal exists is shared on purpose; its stage and link follow the deal's wall.
  const rows = db
    .prepare(
      `SELECT d.renews_loan_id AS loan_id, d.id AS deal_id, d.status, s.name AS stage,
              CASE WHEN ${visibleSql(sight, 'deals', 'd')} THEN 1 ELSE 0 END AS seen
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.renews_loan_id IN (SELECT value FROM json_each(?))
         AND d.status IN ('open', 'won') AND d.archived_at IS NULL
       ORDER BY d.created_at, d.id`,
    )
    .all(JSON.stringify(loanIds)) as RenewalRow[];
  const best = new Map<string, RenewalRow>();
  for (const row of rows) {
    const held = best.get(row.loan_id);
    if (!held || rank(row) < rank(held)) {
      best.set(row.loan_id, row);
    }
  }
  for (const [loanId, row] of best) {
    found.set(
      loanId,
      row.seen ? { state: row.status, dealId: row.deal_id, stage: row.stage } : { state: 'hidden' },
    );
  }
  return found;
}

/** "Renewal in progress: Underwriting", "Renewal won", "Renewal in progress" or "No renewal started". */
export function renewalText(renewal: Renewal | undefined): string {
  if (!renewal || renewal.state === 'none') {
    return 'No renewal started';
  }
  if (renewal.state === 'hidden') {
    return 'Renewal in progress';
  }
  return renewal.state === 'won' ? 'Renewal won' : `Renewal in progress: ${renewal.stage}`;
}

/** Days ahead that Today warns about maturities with no renewal started (default 120). */
export function renewalLookaheadDays(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT renewal_lookahead_days AS days FROM loan_settings WHERE id = 'main'")
    .get() as { days: number } | undefined;
  return row?.days ?? 120;
}
