import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { ROOT_UNIT_ID, homeUnitOf, sightOf, unitVisible } from '../auth/sight.ts';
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
import { teamClause, teamOptions } from './team.ts';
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
  /** The chosen team ('' for every team the viewer sees), named in `scopeName`. */
  teamId: string;
  scopeName: string;
  /** The teams the picker offers: only units the viewer sees. */
  teams: Array<readonly [string, string]>;
  /** The chosen forecast period (this quarter unless another is picked), and the choices. */
  period: Bucket;
  periods: Bucket[];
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

function scopeNameOf(db: DatabaseSync, teamId: string): string {
  if (!teamId) {
    return 'All teams you can see';
  }
  const row = db.prepare('SELECT name FROM units WHERE id = ?').get(teamId) as
    { name: string } | undefined;
  return row?.name ?? 'Your team';
}

/** What the picker asked for: a period key and a team id ('' for all teams); absent for the defaults. */
export type SummaryChoice = { period?: string | null; team?: string | null };

/** The chosen team when the viewer sees it, else the viewer's own team. */
function chosenTeam(db: DatabaseSync, sight: Sight, actor: Actor, team?: string | null): string {
  if (team === '') {
    return '';
  }
  return team && unitVisible(sight, team) ? team : homeUnitOf(db, actor.id);
}

/**
 * The leadership page's figures for one period (this quarter by default) and one team (the
 * viewer's own by default, or every team they see). A team the viewer cannot see falls back to
 * their own, and every query goes through the viewer's sight.
 */
export function buildSummary(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  choice: SummaryChoice = {},
): Summary {
  const sight = sightOf(db, actor);
  const teamId = chosenTeam(db, sight, actor, choice.team);
  const buckets = forecastBuckets(today);
  const period = buckets.find((bucket) => bucket.key === choice.period) ?? (buckets[4] as Bucket);
  const deals = forecastDeals(db, sight, teamId);
  const goals = bookedGoalsByOwner(db, sight);
  const ownerKey = `unit:${teamId || ROOT_UNIT_ID}`;
  const goal = periodGoal(goals.get(ownerKey) ?? [], period);
  return {
    teamId,
    scopeName: scopeNameOf(db, teamId),
    teams: teamOptions(db, sight),
    period,
    periods: buckets,
    goal: goal.cents,
    goalOwner: goalOwnerName(db, ownerKey),
    goalNote: partialGoalNote(goal),
    totals: totalsFor(deals, period),
    forecast: forecastChart(periodRowsFor(deals, goals, buckets, ownerKey)),
    topDeals: topOpenDeals(db, sight, teamId),
    won: monthOutcome(db, sight, teamId, 'won', today),
    lost: monthOutcome(db, sight, teamId, 'lost', today),
    trend: activityTrendChart(db, { sight, today, teamId }),
    tableau: tableauTotals(db, sight),
    stuck: stuckDealCount(db, sight, teamId, today),
  };
}
