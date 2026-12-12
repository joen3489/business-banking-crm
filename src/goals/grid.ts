import type { DatabaseSync } from 'node:sqlite';
import type { Sight } from '../auth/sight.ts';
import { GOAL_METRICS, isMoneyMetric, periodEndOf, periodStartOf } from '../domain/forecast.ts';
import type { GoalMetric, PeriodKind } from '../domain/forecast.ts';
import { formatWholeDollars } from '../money.ts';
import { actualOf, visibleGoals } from './progress.ts';
import type { GoalRow } from './progress.ts';

export type GridCell = { goal: GoalRow; actual: number };
export type GridRow = {
  ownerType: 'user' | 'unit';
  ownerName: string;
  product: string | null;
  cells: Map<string, GridCell>;
};

function ownerNames(db: DatabaseSync): Map<string, string> {
  const names = new Map<string, string>();
  const users = db.prepare('SELECT id, display_name FROM users').all() as Array<{
    id: string;
    display_name: string;
  }>;
  const units = db.prepare('SELECT id, name FROM units').all() as Array<{
    id: string;
    name: string;
  }>;
  users.forEach((user) => names.set(`user:${user.id}`, user.display_name));
  units.forEach((unit) => names.set(`unit:${unit.id}`, unit.name));
  return names;
}

/** The first day of the period `start` falls in, for a bad or missing date the one holding `today`. */
export function gridStart(kind: PeriodKind, start: string, today: string): string {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(start) && !Number.isNaN(Date.parse(start));
  return periodStartOf(kind, valid ? start : today);
}

/** Targets of one period as rows (a banker or team, per product) by metric, with progress so far. */
export function goalGrid(
  db: DatabaseSync,
  sight: Sight,
  kind: PeriodKind,
  start: string,
): GridRow[] {
  const names = ownerNames(db);
  const rows = new Map<string, GridRow>();
  const goals = visibleGoals(db, sight).filter(
    (goal) => goal.period === kind && goal.period_start === start,
  );
  for (const goal of goals) {
    const key = `${goal.owner_type}:${goal.owner_id}:${goal.product ?? ''}`;
    const row = rows.get(key) ?? {
      ownerType: goal.owner_type,
      ownerName: names.get(`${goal.owner_type}:${goal.owner_id}`) ?? goal.owner_id,
      product: goal.product,
      cells: new Map<string, GridCell>(),
    };
    row.cells.set(goal.metric, { goal, actual: actualOf(db, sight, goal) });
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (left, right) =>
      left.ownerType.localeCompare(right.ownerType) ||
      left.ownerName.localeCompare(right.ownerName) ||
      (left.product ?? '').localeCompare(right.product ?? ''),
  );
}

/** "actual of target": money in dollars, the rest as counts. */
export function progressText(metric: string, actual: number, target: number): string {
  return isMoneyMetric(metric)
    ? `${formatWholeDollars(actual)} of ${formatWholeDollars(target)}`
    : `${actual} of ${target}`;
}

export function metricColumns(): readonly GoalMetric[] {
  return GOAL_METRICS;
}

/** The previous or next period's first day. */
export function shiftPeriod(kind: PeriodKind, start: string, direction: 1 | -1): string {
  if (direction === 1) {
    return periodEndOf(kind, start);
  }
  const before = new Date(`${start}T12:00:00Z`);
  before.setUTCDate(0);
  return periodStartOf(kind, before.toISOString().slice(0, 10));
}
