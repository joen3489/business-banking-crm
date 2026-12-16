import type { DatabaseSync } from 'node:sqlite';
import type { Bucket } from '../domain/forecast.ts';
import type { GoalRow } from './progress.ts';

/** A booked-amount goal over a period: the target, and how many of its months have one. */
export type PeriodGoal = { cents: number | null; monthsSet: number; months: number };

const MONTHS_IN = { month: 1, quarter: 3, year: 12 } as const;

function inside(goal: GoalRow, bucket: Bucket): boolean {
  return goal.period_start >= bucket.start && goal.period_start < bucket.end;
}

/**
 * The one rule for a period's goal, used by Today, the Executive summary and the Forecast. A month
 * uses its month goal. A quarter or a year uses quarter goals, else month goals; `monthsSet` says
 * how many of its months those goals cover, so a partly set period is never shown as whole.
 */
export function periodGoal(goals: GoalRow[], bucket: Bucket): PeriodGoal {
  const own = goals.filter((goal) => inside(goal, bucket));
  const ofKind = (period: string) => own.filter((goal) => goal.period === period);
  const quarters = bucket.kind === 'month' ? [] : ofKind('quarter');
  const used = quarters.length > 0 ? quarters : ofKind('month');
  const starts = new Set(used.map((goal) => goal.period_start));
  return {
    cents: used.length === 0 ? null : used.reduce((sum, goal) => sum + goal.target, 0),
    monthsSet: starts.size * (quarters.length > 0 ? 3 : 1),
    months: MONTHS_IN[bucket.kind],
  };
}

/** "(targets set for 2 of 3 months)" when only some months of the period have a target; else ''. */
export function partialGoalNote(goal: PeriodGoal): string {
  if (goal.cents === null || goal.monthsSet >= goal.months) {
    return '';
  }
  return `(targets set for ${goal.monthsSet} of ${goal.months} months)`;
}

/** The team or banker a goal owner key (`unit:<id>` or `user:<id>`) names. */
export function goalOwnerName(db: DatabaseSync, ownerKey: string): string {
  const [type, id] = [ownerKey.slice(0, 4), ownerKey.slice(5)];
  const row = (
    type === 'unit'
      ? db.prepare('SELECT name FROM units WHERE id = ?').get(id)
      : db.prepare('SELECT display_name AS name FROM users WHERE id = ?').get(id)
  ) as { name: string } | undefined;
  return row?.name ?? 'Unknown';
}
