import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { ROOT_UNIT_ID, homeUnitOf, sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { activityTrendChart } from '../charts/weeks.ts';
import { forecastChart } from '../charts/forecast-chart.ts';
import type { Chart } from '../charts/types.ts';
import { forecastBuckets, periodEndOf, periodStartOf } from '../domain/forecast.ts';
import type { Bucket } from '../domain/forecast.ts';
import { stuckDealCount } from '../http/pages/today-attention.ts';
import { tableauTotals } from './book-of-business.ts';
import { goalOwnerName, partialGoalNote, periodGoal } from '../goals/period-goal.ts';
import { bookedGoalsByOwner, forecastDeals, totalsFor } from './forecast-data.ts';
import type { Totals } from './forecast-data.ts';
import { periodRowsFor } from './forecast.ts';
import { teamClause } from './team.ts';
import type { Cell } from './table.ts';

export type OpenDeal = {
  id: string;
  name: string;
  company_id: string;
  company_name: string;
  owner_name: string | null;
  stage_name: string;
  amount_cents: number | null;
  expected_close_on: string | null;
};

export type Outcome = { count: number; cents: number };

export type Summary = {
  teamId: string;
  scopeName: string;
  /** Whether the viewer may switch between their team and everything. */
  canSeeAll: boolean;
  showingAll: boolean;
  quarter: Bucket;
  goal: number | null;
  /** The team the goal belongs to, and "(targets set for 2 of 3 months)" when partly set. */
  goalOwner: string;
  goalNote: string;
  totals: Totals;
  forecast: Chart;
  topDeals: OpenDeal[];
  won: Outcome;
  lost: Outcome;
  trend: Chart;
  tableau: { rows: Cell[][]; note: string };
  stuck: number;
};

const TOP_DEALS = 10;

function topOpenDeals(db: DatabaseSync, sight: Sight, teamId: string): OpenDeal[] {
  const team = teamClause(db, teamId, 'd');
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name AS company_name, u.display_name AS owner_name,
              s.name AS stage_name, d.amount_cents, d.expected_close_on
       FROM deals d JOIN companies c ON c.id = d.company_id
       JOIN pipeline_stages s ON s.pipeline_id = d.pipeline_id AND s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')} ${team ? `AND ${team}` : ''}
       ORDER BY COALESCE(d.amount_cents, 0) DESC, d.name COLLATE NOCASE, d.id LIMIT ${TOP_DEALS}`,
    )
    .all() as OpenDeal[];
}

/** Deals won or lost with a close date in the month, as the viewer sees them; amounts are the closed amount, else the deal's. */
function monthOutcome(
  db: DatabaseSync,
  sight: Sight,
  teamId: string,
  status: 'won' | 'lost',
  today: string,
): Outcome {
  const team = teamClause(db, teamId, 'd');
  const start = periodStartOf('month', today);
  return db
    .prepare(
      `SELECT count(*) AS count, COALESCE(sum(COALESCE(d.closed_amount_cents, d.amount_cents)), 0) AS cents
       FROM deals d
       WHERE d.status = ? AND d.closed_on >= ? AND d.closed_on < ?
         AND ${visibleSql(sight, 'deals', 'd')} ${team ? `AND ${team}` : ''}`,
    )
    .get(status, start, periodEndOf('month', start)) as Outcome;
}

function scopeNameOf(db: DatabaseSync, teamId: string, all: boolean): string {
  if (all) {
    return 'Everything you can see';
  }
  const row = db.prepare('SELECT name FROM units WHERE id = ?').get(teamId) as
    { name: string } | undefined;
  return row?.name ?? 'Your team';
}

/**
 * The leadership page's figures for this quarter. "All" needs sight of every team and otherwise
 * falls back to the viewer's own team; every query goes through the viewer's sight.
 */
export function buildSummary(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  wantsAll: boolean | null,
): Summary {
  const sight = sightOf(db, actor);
  const canSeeAll = sight.all;
  const showingAll = canSeeAll && (wantsAll ?? true);
  const teamId = showingAll ? '' : homeUnitOf(db, actor.id);
  const buckets = forecastBuckets(today);
  const quarter = buckets[4] as Bucket;
  const deals = forecastDeals(db, sight, teamId);
  const goals = bookedGoalsByOwner(db, sight);
  const ownerKey = `unit:${teamId || ROOT_UNIT_ID}`;
  const goal = periodGoal(goals.get(ownerKey) ?? [], quarter);
  return {
    teamId,
    scopeName: scopeNameOf(db, teamId, showingAll),
    canSeeAll,
    showingAll,
    quarter,
    goal: goal.cents,
    goalOwner: goalOwnerName(db, ownerKey),
    goalNote: partialGoalNote(goal),
    totals: totalsFor(deals, quarter),
    forecast: forecastChart(periodRowsFor(deals, goals, buckets, ownerKey)),
    topDeals: topOpenDeals(db, sight, teamId),
    won: monthOutcome(db, sight, teamId, 'won', today),
    lost: monthOutcome(db, sight, teamId, 'lost', today),
    trend: activityTrendChart(db, { sight, today, teamId }),
    tableau: tableauTotals(db, sight),
    stuck: stuckDealCount(db, sight, teamId, today),
  };
}
