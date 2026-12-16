import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import type { Bucket } from '../domain/forecast.ts';
import { visibleGoals } from '../goals/progress.ts';
import type { GoalRow } from '../goals/progress.ts';
import { teamClause } from './team.ts';

export type ForecastDeal = {
  id: string;
  name: string;
  owner_id: string | null;
  unit_id: string;
  status: 'open' | 'won';
  amount_cents: number | null;
  closed_amount_cents: number | null;
  probability_bps: number;
  expected_close_on: string | null;
  closed_on: string | null;
  forecast_category: string;
  product: string;
  product_family: string | null;
};

/** Open deals with an expected close and won deals with a close date, as the viewer sees them. */
export function forecastDeals(db: DatabaseSync, sight: Sight, teamId: string): ForecastDeal[] {
  const team = teamClause(db, teamId, 'd');
  return db
    .prepare(
      `SELECT d.id, d.name, d.owner_id, d.unit_id, d.status, d.amount_cents, d.closed_amount_cents,
              d.probability_bps, d.expected_close_on, d.closed_on, d.forecast_category, d.product,
              (SELECT pr.family FROM products pr WHERE pr.key = d.product) AS product_family
       FROM deals d
       WHERE ${visibleSql(sight, 'deals', 'd')} ${team ? `AND ${team}` : ''}
         AND ((d.status = 'open' AND d.expected_close_on IS NOT NULL)
           OR (d.status = 'won' AND d.closed_on IS NOT NULL))
       ORDER BY d.id`,
    )
    .all() as ForecastDeal[];
}

export type Totals = {
  won: number;
  commit: number;
  bestCase: number;
  pipeline: number;
  weighted: number;
};

export function emptyTotals(): Totals {
  return { won: 0, commit: 0, bestCase: 0, pipeline: 0, weighted: 0 };
}

function within(date: string | null, bucket: Bucket): boolean {
  return date !== null && date >= bucket.start && date < bucket.end;
}

/** Adds the deal to the totals when it falls in the bucket: won deals count closed, open ones by category. */
export function addDeal(totals: Totals, deal: ForecastDeal, bucket: Bucket): void {
  if (deal.status === 'won') {
    totals.won += within(deal.closed_on, bucket) ? (deal.closed_amount_cents ?? 0) : 0;
    return;
  }
  if (!within(deal.expected_close_on, bucket) || deal.forecast_category === 'omitted') {
    return;
  }
  const amount = deal.amount_cents ?? 0;
  if (deal.forecast_category === 'commit') {
    totals.commit += amount;
  } else if (deal.forecast_category === 'best_case') {
    totals.bestCase += amount;
  } else {
    totals.pipeline += amount;
    totals.weighted += Math.round((amount * deal.probability_bps) / 10_000);
  }
}

export function totalsFor(deals: ForecastDeal[], bucket: Bucket): Totals {
  const totals = emptyTotals();
  deals.forEach((deal) => addDeal(totals, deal, bucket));
  return totals;
}

function inside(goal: GoalRow, bucket: Bucket): boolean {
  return goal.period_start >= bucket.start && goal.period_start < bucket.end;
}

function sumTargets(goals: GoalRow[]): number | null {
  return goals.length === 0 ? null : goals.reduce((sum, goal) => sum + goal.target, 0);
}

/**
 * The booked-amount target (all products) for an owner over a bucket. A month or quarter bucket
 * uses a goal of its own kind, a quarter falling back to its months; the year uses its quarters,
 * else its months. Null when nothing is set.
 */
export function bucketGoal(goals: GoalRow[], bucket: Bucket): number | null {
  const own = goals.filter((goal) => inside(goal, bucket));
  const ofKind = (period: string) => own.filter((goal) => goal.period === period);
  if (bucket.kind === 'month') {
    return sumTargets(ofKind('month'));
  }
  return sumTargets(ofKind('quarter')) ?? sumTargets(ofKind('month'));
}

/** Booked-amount goals with no product, by owner key `user:<id>` or `unit:<id>`. */
export function bookedGoalsByOwner(db: DatabaseSync, sight: Sight): Map<string, GoalRow[]> {
  const byOwner = new Map<string, GoalRow[]>();
  for (const goal of visibleGoals(db, sight)) {
    if (goal.metric === 'booked_amount' && goal.product === null) {
      const key = `${goal.owner_type}:${goal.owner_id}`;
      byOwner.set(key, [...(byOwner.get(key) ?? []), goal]);
    }
  }
  return byOwner;
}
