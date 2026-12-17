import type { Actor } from '../../auth/actor.ts';
import type { DatabaseSync } from 'node:sqlite';
import { homeUnitOf, sightOf } from '../../auth/sight.ts';
import {
  METRIC_LABELS,
  forecastBuckets,
  mondayOf,
  periodEndOf,
  periodStartOf,
} from '../../domain/forecast.ts';
import type { Bucket, GoalMetric } from '../../domain/forecast.ts';
import { addDays } from '../../domain/key-dates.ts';
import { goalOwnerName, partialGoalNote, periodGoal } from '../../goals/period-goal.ts';
import { measure, visibleGoals } from '../../goals/progress.ts';
import { bookedGoalsByOwner } from '../../reports/forecast-data.ts';
import type { GoalRow, Owner } from '../../goals/progress.ts';
import { formatTileDollars } from '../../money.ts';
import { percentOf } from './goal-bar.ts';
import { tileMoney } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { MINE_VIEW } from './today-scope.ts';
import type { TodayView } from './today-scope.ts';

const DAY_MS = 86_400_000;

const BOOKED_HINT = 'Closed amount of deals won in the period, against the goal set on Goals.';

function percent(actual: number, target: number): string {
  return target === 0 ? '' : ` (${Math.round((actual * 100) / target)}%)`;
}

/** Booked so far in the month or quarter against its goal, by the rule the summary and forecast use. */
function bookedTile(
  db: DatabaseSync,
  sight: ReturnType<typeof sightOf>,
  owner: Owner,
  bucket: Bucket,
): StatTile[] {
  const goal = periodGoal(
    bookedGoalsByOwner(db, sight).get(`${owner.type}:${owner.id}`) ?? [],
    bucket,
  );
  if (goal.cents === null) {
    return [];
  }
  const window = { from: bucket.start, to: bucket.end };
  const actual = measure(db, sight, owner, { metric: 'booked_amount', product: null }, window);
  const whose = goalOwnerName(db, `${owner.type}:${owner.id}`);
  const partial = partialGoalNote(goal);
  return [
    {
      label: bucket.kind === 'month' ? 'Booked this month' : 'Booked this quarter',
      ...tileMoney(actual),
      note: `of ${formatTileDollars(goal.cents)} goal for ${whose}${percent(actual, goal.cents)}${partial ? ` ${partial}` : ''}`,
      progress: goal.cents === 0 ? undefined : percentOf(actual, goal.cents),
      hint: BOOKED_HINT,
      href: '/goals',
    },
  ];
}

/** A calls or meetings target spread evenly over its period, as a count per week. */
function weeklyPace(goal: GoalRow): number {
  const end = periodEndOf(goal.period, goal.period_start);
  const days = Math.round((Date.parse(end) - Date.parse(goal.period_start)) / DAY_MS);
  return Math.ceil((goal.target * 7) / days);
}

function activityTile(
  db: DatabaseSync,
  goal: GoalRow,
  owner: Owner,
  today: string,
  sight: ReturnType<typeof sightOf>,
): StatTile {
  const monday = mondayOf(today);
  const done = measure(db, sight, owner, goal, { from: monday, to: addDays(monday, 7) });
  const label = METRIC_LABELS[goal.metric as GoalMetric];
  return {
    label: `${label} this week`,
    value: done,
    note: `weekly pace ${weeklyPace(goal)}`,
    href: '/goals',
  };
}

/**
 * Calls and meetings this week, once each. A month's goal and a quarter's can both exist for the
 * same activity, and both would read "Calls this week"; the month's goal sets the weekly pace.
 */
function activityTiles(
  db: DatabaseSync,
  goals: GoalRow[],
  owner: Owner,
  today: string,
  sight: ReturnType<typeof sightOf>,
): StatTile[] {
  const monthFirst = [...goals].sort(
    (left, right) => Number(right.period === 'month') - Number(left.period === 'month'),
  );
  return ['calls', 'meetings'].flatMap((metric) => {
    const goal = monthFirst.find((candidate) => candidate.metric === metric);
    return goal ? [activityTile(db, goal, owner, today, sight)] : [];
  });
}

/**
 * The viewer's own targets (a banker's) or their team's (a manager's) as tiles: booked so far, the
 * quarter before the month, then activity this week. Today places them in its tile row and strip.
 */
export function goalTiles(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view: TodayView = MINE_VIEW,
): StatTile[] {
  const sight = sightOf(db, actor);
  const manager = actor.role === 'manager' || actor.role === 'admin';
  const owner: Owner = manager
    ? { type: 'unit', id: homeUnitOf(db, actor.id) }
    : { type: 'user', id: actor.id };
  const month = periodStartOf('month', today);
  const quarter = periodStartOf('quarter', today);
  const mine = visibleGoals(db, sight).filter(
    (goal) =>
      goal.owner_type === owner.type &&
      goal.owner_id === owner.id &&
      goal.product === null &&
      (goal.period === 'month' ? goal.period_start === month : goal.period_start === quarter),
  );
  const buckets = forecastBuckets(today);
  const booked = ['q0', 'm0'].map((key) => buckets.find((bucket) => bucket.key === key) as Bucket);
  return [
    ...booked.flatMap((bucket) => bookedTile(db, sight, owner, bucket)),
    ...(view.scope === 'team' && manager ? [] : activityTiles(db, mine, owner, today, sight)),
  ];
}
