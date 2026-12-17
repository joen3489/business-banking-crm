import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import type { DealRequestRow } from '../commands/deal-requests.ts';

export type RequestTally = { outstanding: number; total: number };

/**
 * A deal's requests in list order. Callers have already checked the deal is in the viewer's sight
 * (a record page, or a compose context built from visible deals only).
 */
export function dealRequests(db: DatabaseSync, dealId: string): DealRequestRow[] {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} * FROM deal_requests WHERE deal_id = ? ORDER BY position, created_at, id`,
    )
    .all(dealId) as DealRequestRow[];
}

/** "2 of 3 outstanding": waived items count toward neither figure. */
export function tallyOf(rows: DealRequestRow[]): RequestTally {
  const needed = rows.filter((row) => row.status !== 'waived');
  return {
    outstanding: needed.filter((row) => row.status === 'requested').length,
    total: needed.length,
  };
}

/** The `{{deal.outstanding_items}}` merge value: one line per outstanding item, or null for none. */
export function outstandingItemsText(db: DatabaseSync, dealId: string | null): string | null {
  if (!dealId) {
    return null;
  }
  const labels = dealRequests(db, dealId)
    .filter((row) => row.status === 'requested')
    .map((row) => `- ${row.label}`);
  return labels.length > 0 ? labels.join('\n') : null;
}
