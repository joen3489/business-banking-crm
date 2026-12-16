import type { DatabaseSync } from 'node:sqlite';
import { ROOT_UNIT_ID, sightOf, unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { forecastBuckets } from '../domain/forecast.ts';
import type { Bucket } from '../domain/forecast.ts';
import type { GoalRow } from '../goals/progress.ts';
import { forecastChart } from '../charts/forecast-chart.ts';
import { compareSection } from './forecast-compare.ts';
import { goalOwnerName, partialGoalNote, periodGoal } from '../goals/period-goal.ts';
import { bookedGoalsByOwner, bucketGoal, forecastDeals, totalsFor } from './forecast-data.ts';
import type { ForecastDeal, Totals } from './forecast-data.ts';
import type { ReportFilters } from './filters.ts';
import { matchesRenewal, renewalChoice } from './filters.ts';
import type { Cell, ReportContext, Section } from './table.ts';

const HEADERS = [
  'Closed won',
  'Commit',
  'Best case',
  'Pipeline',
  'Weighted pipeline',
  'Goal',
  'Gap to goal',
  'Coverage',
];

/** Open forecast (commit, best case and pipeline) over what is left of the goal, as "2.5x". */
function coverage(totals: Totals, goal: number | null): string {
  const remaining = (goal ?? 0) - totals.won;
  if (goal === null || remaining <= 0) {
    return '';
  }
  const open = totals.commit + totals.bestCase + totals.pipeline;
  return `${(Math.round((open * 10) / remaining) / 10).toFixed(1)}x`;
}

function figures(totals: Totals, goal: number | null): Cell[] {
  return [
    { cents: totals.won },
    { cents: totals.commit },
    { cents: totals.bestCase },
    { cents: totals.pipeline },
    { cents: totals.weighted },
    goal === null ? null : { cents: goal },
    goal === null ? null : { cents: goal - totals.won },
    coverage(totals, goal),
  ];
}

function isEmpty(totals: Totals, goal: number | null): boolean {
  return goal === null && Object.values(totals).every((value) => value === 0);
}

function goalsOf(goals: Map<string, GoalRow[]>, key: string): GoalRow[] {
  return goals.get(key) ?? [];
}

/** Whose goal the By period rows show: the chosen banker's, else the chosen team's (all: the top team's). */
function goalOwnerKey(filters: ReportFilters): string {
  return filters.ownerId ? `user:${filters.ownerId}` : `unit:${filters.teamId || ROOT_UNIT_ID}`;
}

/** The By period rows for the goals of one owner key (`user:<id>` or `unit:<id>`). */
export function periodRowsFor(
  deals: ForecastDeal[],
  goals: Map<string, GoalRow[]>,
  buckets: Bucket[],
  ownerKey: string,
): Cell[][] {
  const owner = goalsOf(goals, ownerKey);
  return buckets.map((bucket): Cell[] => {
    const goal = periodGoal(owner, bucket);
    const note = partialGoalNote(goal);
    return [
      note ? `${bucket.label} ${note}` : bucket.label,
      ...figures(totalsFor(deals, bucket), goal.cents),
    ];
  });
}

function bankerSection(
  db: DatabaseSync,
  deals: ForecastDeal[],
  goals: Map<string, GoalRow[]>,
  bucket: Bucket,
  sight: Sight,
  filters: ReportFilters,
): Section {
  const names = new Map(
    (
      db.prepare('SELECT id, display_name, unit_id FROM users').all() as Array<{
        id: string;
        display_name: string;
        unit_id: string;
      }>
    ).map((user) => [user.id, user]),
  );
  const owners = new Set<string>(deals.map((deal) => deal.owner_id ?? ''));
  for (const key of goals.keys()) {
    const user = names.get(key.slice(5));
    if (key.startsWith('user:') && user && unitVisible(sight, user.unit_id)) {
      owners.add(key.slice(5));
    }
  }
  const rows = [...owners]
    .map((id) => {
      const mine = deals.filter((deal) => (deal.owner_id ?? '') === id);
      const totals = totalsFor(mine, bucket);
      const goal = bucketGoal(goalsOf(goals, `user:${id}`), bucket);
      return { id, name: names.get(id)?.display_name ?? 'Unassigned', totals, goal };
    })
    .filter((row) => !isEmpty(row.totals, row.goal))
    .filter((row) => !filters.ownerId || row.id === filters.ownerId)
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((row): Cell[] => [row.name, ...figures(row.totals, row.goal)]);
  return {
    slug: 'forecast-bankers',
    title: `By banker, ${bucket.label}`,
    headers: ['Banker', ...HEADERS],
    rows,
    numeric: [2, 3, 4, 5, 6, 7, 8, 9],
    empty: 'No deals or goals for this period.',
  };
}

type UnitInfo = { id: string; name: string; parent_id: string | null };

function teamSection(
  db: DatabaseSync,
  deals: ForecastDeal[],
  goals: Map<string, GoalRow[]>,
  bucket: Bucket,
  sight: Sight,
): Section {
  const units = db
    .prepare('SELECT id, name, parent_id FROM units WHERE archived_at IS NULL ORDER BY name')
    .all() as UnitInfo[];
  const parent = new Map(units.map((unit) => [unit.id, unit.parent_id]));
  const within = (deal: ForecastDeal, unitId: string): boolean => {
    for (let at: string | null | undefined = deal.unit_id; at; at = parent.get(at)) {
      if (at === unitId) {
        return true;
      }
    }
    return false;
  };
  const rows = units
    .filter((unit) => unitVisible(sight, unit.id))
    .map((unit) => {
      const totals = totalsFor(
        deals.filter((deal) => within(deal, unit.id)),
        bucket,
      );
      return {
        name: unit.name,
        totals,
        goal: bucketGoal(goalsOf(goals, `unit:${unit.id}`), bucket),
      };
    })
    .filter((row) => !isEmpty(row.totals, row.goal))
    .map((row): Cell[] => [row.name, ...figures(row.totals, row.goal)]);
  return {
    slug: 'forecast-teams',
    title: `By team, ${bucket.label}`,
    headers: ['Team', ...HEADERS],
    rows,
    numeric: [2, 3, 4, 5, 6, 7, 8, 9],
    empty: 'No deals or goals for this period.',
  };
}

/** Whether the deal belongs to the owner the report was opened on; every deal when none is chosen. */
function ownedBy(deal: ForecastDeal, filters: ReportFilters): boolean {
  if (filters.owner === 'unassigned') {
    return deal.owner_id === null;
  }
  return !filters.ownerId || deal.owner_id === filters.ownerId;
}

function productFiltersOf(params: URLSearchParams): { product: string; family: string } {
  return { product: params.get('product') ?? '', family: params.get('family') ?? '' };
}

/** The `product`, `family` and `renewal` filters; goals are not by product, so they stay whole. */
function productMatcher(params: URLSearchParams): (deal: ForecastDeal) => boolean {
  const { product, family } = productFiltersOf(params);
  const choice = renewalChoice(params);
  return (deal) =>
    (!product || deal.product === product) &&
    (!family || deal.product_family === family) &&
    matchesRenewal(choice, deal.renews_loan_id);
}

/** The bucket the `period` parameter names; this quarter when missing or unknown. */
export function chosenBucket(buckets: Bucket[], key: string): Bucket {
  return buckets.find((bucket) => bucket.key === key) ?? (buckets[4] as Bucket);
}

/** Closed plus forecast against goal by period, banker and team, and changes since a saved week. */
export function forecastSections(context: ReportContext): Section[] {
  const { db, actor, today, params, filters } = context;
  const sight = sightOf(db, actor);
  const buckets = forecastBuckets(today);
  const bucket = chosenBucket(buckets, params.get('period') ?? '');
  const everyDeal = forecastDeals(db, sight, filters.teamId).filter(productMatcher(params));
  const deals = everyDeal.filter((deal) => ownedBy(deal, filters));
  const goals = bookedGoalsByOwner(db, sight);
  const ownerKey = goalOwnerKey(filters);
  const byPeriod = periodRowsFor(deals, goals, buckets, ownerKey);
  const sections: Section[] = [
    {
      slug: 'forecast-periods',
      title: `By period, goal for ${goalOwnerName(db, ownerKey)}`,
      chart: forecastChart(byPeriod),
      headers: ['Period', ...HEADERS],
      rows: byPeriod,
      numeric: [2, 3, 4, 5, 6, 7, 8, 9],
      empty: 'Nothing to forecast.',
    },
    bankerSection(db, deals, goals, bucket, sight, filters),
    teamSection(db, everyDeal, goals, bucket, sight),
  ];
  const week = params.get('compare') ?? '';
  return week
    ? [...sections, compareSection(db, sight, week, bucket, filters, productFiltersOf(params))]
    : sections;
}
