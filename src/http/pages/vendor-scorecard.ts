import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { addMonths } from '../../dates.ts';
import { OVERDUE_AFTER_DAYS } from '../../domain/vendors.ts';
import { formatWholeDollars } from '../../money.ts';

export type Scorecard = {
  engagements: number;
  received: number;
  onTime: number;
  averageDays: number | null;
  medianDays: number | null;
  averageFeeCents: number | null;
  cancelled: number;
};

type ScorecardRow = Scorecard & { vendor_id: string };

/** Engagements ordered in this many months count toward the scorecard. */
export const SCORECARD_MONTHS = 12;

/**
 * One scorecard per vendor over engagements ordered in the last 12 months, all computed in SQL.
 * "On time" is received within 21 days of the order. The median averages the two middle values
 * of an even count.
 */
export function scorecards(
  db: DatabaseSync,
  sight: Sight,
  today: string,
  vendorId: string | null = null,
): Map<string, Scorecard> {
  const rows = db
    .prepare(
      `WITH recent AS (
         SELECT * FROM deal_vendors dv
         WHERE dv.ordered_on >= ?1 AND dv.ordered_on <= ?2 AND (?3 IS NULL OR dv.vendor_id = ?3)
           AND ${visibleSql(sight, 'deal_vendors', 'dv')}
       ),
       turnaround AS (
         SELECT vendor_id, julianday(received_on) - julianday(ordered_on) AS days
         FROM recent WHERE status = 'received'
       ),
       ranked AS (
         SELECT vendor_id, days,
                ROW_NUMBER() OVER (PARTITION BY vendor_id ORDER BY days) AS position,
                COUNT(*) OVER (PARTITION BY vendor_id) AS total
         FROM turnaround
       ),
       middle AS (
         SELECT vendor_id, AVG(days) AS median_days FROM ranked
         WHERE position IN ((total + 1) / 2, (total + 2) / 2) GROUP BY vendor_id
       )
       SELECT r.vendor_id,
              count(*) AS engagements,
              sum(r.status = 'received') AS received,
              sum(r.status = 'received'
                  AND julianday(r.received_on) - julianday(r.ordered_on) <= ?4) AS onTime,
              (SELECT AVG(days) FROM turnaround t WHERE t.vendor_id = r.vendor_id) AS averageDays,
              (SELECT median_days FROM middle m WHERE m.vendor_id = r.vendor_id) AS medianDays,
              AVG(CASE WHEN r.status <> 'cancelled' THEN r.fee_cents END) AS averageFeeCents,
              sum(r.status = 'cancelled') AS cancelled
       FROM recent r GROUP BY r.vendor_id`,
    )
    .all(
      addMonths(today, -SCORECARD_MONTHS),
      today,
      vendorId,
      OVERDUE_AFTER_DAYS,
    ) as unknown as ScorecardRow[];
  return new Map(rows.map((row) => [row.vendor_id, { ...row }]));
}

export const EMPTY_SCORECARD: Scorecard = {
  engagements: 0,
  received: 0,
  onTime: 0,
  averageDays: null,
  medianDays: null,
  averageFeeCents: null,
  cancelled: 0,
};

export function scorecardOf(
  db: DatabaseSync,
  sight: Sight,
  today: string,
  vendorId: string,
): Scorecard {
  return scorecards(db, sight, today, vendorId).get(vendorId) ?? EMPTY_SCORECARD;
}

const DASH = '—';

/** Percent received on time, or a dash when nothing was received. */
export function onTimeText(card: Scorecard): string {
  return card.received === 0 ? DASH : `${Math.round((card.onTime / card.received) * 100)}%`;
}

export function daysText(days: number | null): string {
  return days === null ? DASH : `${(Math.round(days * 10) / 10).toFixed(1)} days`;
}

export function feeText(cents: number | null): string {
  return cents === null ? DASH : formatWholeDollars(Math.round(cents));
}
