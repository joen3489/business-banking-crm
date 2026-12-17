import type { DatabaseSync } from 'node:sqlite';
import { productDealSql, referralOutDealSql } from '../domain/relationships.ts';
import { visibleSql } from '../auth/scope.ts';
import { unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { periodEndOf } from '../domain/forecast.ts';
import type { PeriodKind } from '../domain/forecast.ts';
import { teamClause } from '../reports/team.ts';

export type GoalRow = {
  id: string;
  version: number;
  unit_id: string;
  owner_type: 'user' | 'unit';
  owner_id: string;
  period: PeriodKind;
  period_start: string;
  metric: string;
  product: string | null;
  target: number;
};

export type Owner = { type: 'user' | 'unit'; id: string };

/** Goals whose owner's team the viewer sees, oldest period first. */
export function visibleGoals(db: DatabaseSync, sight: Sight): GoalRow[] {
  const rows = db
    .prepare('SELECT * FROM goals ORDER BY period_start, owner_type, owner_id, metric, product')
    .all() as GoalRow[];
  return rows.filter((goal) => unitVisible(sight, goal.unit_id));
}

/** `column` belongs to the owner: a banker's own work, or a team's and its sub-teams'. */
function ownerSql(db: DatabaseSync, owner: Owner, userColumn: string, unitAlias: string) {
  if (owner.type === 'user') {
    return { sql: `${userColumn} = ?`, params: [owner.id] };
  }
  return { sql: teamClause(db, owner.id, unitAlias) || '0 = 1', params: [] as string[] };
}

type Window = { from: string; to: string };

function dealMeasure(
  db: DatabaseSync,
  sight: Sight,
  owner: Owner,
  goal: { metric: string; product: string | null },
  window: Window,
): number {
  const who = ownerSql(db, owner, 'd.owner_id', 'd');
  const won = goal.metric !== 'new_pipeline_amount';
  const dateColumn = won ? 'd.closed_on' : 'substr(d.created_at, 1, 10)';
  const amount = won
    ? 'd.closed_amount_cents'
    : 'COALESCE(d.requested_amount_cents, d.amount_cents)';
  const product = goal.product ? 'AND d.product = ?' : '';
  const params = [...who.params, window.from, window.to, ...(goal.product ? [goal.product] : [])];
  const value = goal.metric === 'deals_won' ? 'count(*)' : `COALESCE(sum(${amount}), 0)`;
  const row = db
    .prepare(
      `SELECT ${value} AS n FROM deals d
       WHERE ${visibleSql(sight, 'deals', 'd')} AND ${productDealSql('d')}
         AND ${who.sql} ${won ? "AND d.status = 'won'" : ''}
         AND ${dateColumn} >= ? AND ${dateColumn} < ? ${product}`,
    )
    .get(...params) as { n: number };
  return row.n;
}

function activityMeasure(
  db: DatabaseSync,
  sight: Sight,
  owner: Owner,
  kind: string,
  window: Window,
): number {
  const who = ownerSql(db, owner, 'a.created_by', 'a');
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM activities a
       WHERE ${visibleSql(sight, 'activities', 'a')} AND ${who.sql} AND a.hidden_at IS NULL
         AND a.kind = ? AND substr(a.occurred_at, 1, 10) >= ? AND substr(a.occurred_at, 1, 10) < ?`,
    )
    .get(...who.params, kind, window.from, window.to) as { n: number };
  return row.n;
}

/** Referrals out the owner sent (created) over `window`, optionally to one department. */
function referralMeasure(
  db: DatabaseSync,
  sight: Sight,
  owner: Owner,
  product: string | null,
  window: Window,
): number {
  const who = ownerSql(db, owner, 'd.created_by', 'd');
  const department = product ? 'AND d.product = ?' : '';
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM deals d
       WHERE ${visibleSql(sight, 'deals', 'd')} AND ${referralOutDealSql('d')} AND ${who.sql}
         AND substr(d.created_at, 1, 10) >= ? AND substr(d.created_at, 1, 10) < ? ${department}`,
    )
    .get(...who.params, window.from, window.to, ...(product ? [product] : [])) as { n: number };
  return row.n;
}

/** What the owner has done over `window` (the end day excluded), counting only what the viewer sees. */
export function measure(
  db: DatabaseSync,
  sight: Sight,
  owner: Owner,
  goal: { metric: string; product: string | null },
  window: Window,
): number {
  if (goal.metric === 'calls') {
    return activityMeasure(db, sight, owner, 'call', window);
  }
  if (goal.metric === 'meetings') {
    return activityMeasure(db, sight, owner, 'meeting', window);
  }
  if (goal.metric === 'referrals_sent') {
    return referralMeasure(db, sight, owner, goal.product, window);
  }
  return dealMeasure(db, sight, owner, goal, window);
}

/** What a goal's owner has reached over the goal's own period. */
export function actualOf(db: DatabaseSync, sight: Sight, goal: GoalRow): number {
  const window = { from: goal.period_start, to: periodEndOf(goal.period, goal.period_start) };
  return measure(db, sight, { type: goal.owner_type, id: goal.owner_id }, goal, window);
}
