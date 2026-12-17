/**
 * Demo forecast: a category on each open deal, goals for the bankers and teams, and four weeks of
 * snapshots that differ a little from today's deals, so the forecast comparison has changes to show.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { mondayOf, periodStartOf } from '../domain/forecast.ts';
import { addDays } from '../domain/key-dates.ts';
import { snapshotOpenDeals } from '../forecast/snapshot-runner.ts';
import { addMonths } from '../dates.ts';
import type { DemoUserKey } from './seed-data.ts';

type Owner = { type: 'user'; key: DemoUserKey } | { type: 'unit'; name: string };
type Target = { owner: Owner; metric: string; month: number; quarter: number };

const DOLLARS = 100;
const TARGETS: readonly Target[] = [
  {
    owner: { type: 'user', key: 'priya' },
    metric: 'booked_amount',
    month: 500_000,
    quarter: 1_500_000,
  },
  {
    owner: { type: 'user', key: 'tom' },
    metric: 'booked_amount',
    month: 400_000,
    quarter: 1_200_000,
  },
  {
    owner: { type: 'user', key: 'renee' },
    metric: 'booked_amount',
    month: 300_000,
    quarter: 900_000,
  },
  { owner: { type: 'user', key: 'priya' }, metric: 'calls', month: 40, quarter: 120 },
  { owner: { type: 'user', key: 'tom' }, metric: 'calls', month: 40, quarter: 120 },
  { owner: { type: 'user', key: 'priya' }, metric: 'meetings', month: 12, quarter: 36 },
  { owner: { type: 'user', key: 'priya' }, metric: 'referrals_sent', month: 4, quarter: 12 },
  { owner: { type: 'user', key: 'tom' }, metric: 'referrals_sent', month: 3, quarter: 9 },
  {
    owner: { type: 'unit', name: 'Business Banking' },
    metric: 'booked_amount',
    month: 1_200_000,
    quarter: 3_600_000,
  },
  {
    owner: { type: 'unit', name: 'All teams' },
    metric: 'booked_amount',
    month: 1_500_000,
    quarter: 4_500_000,
  },
];

type Run = { db: DatabaseSync; admin: Actor };

function exec(run: Run, command: string, input: Record<string, unknown>, version?: number) {
  return runCommand(run.db, run.admin, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion: version,
  });
}

type OpenDeal = { id: string; version: number };

function openDeals(db: DatabaseSync): OpenDeal[] {
  return db
    .prepare("SELECT id, version FROM deals WHERE status = 'open' ORDER BY rowid")
    .all() as OpenDeal[];
}

function setCategories(run: Run): void {
  const categories = ['commit', 'best_case', 'pipeline', 'pipeline'];
  openDeals(run.db).forEach((deal, index) => {
    const category = index % 11 === 10 ? 'omitted' : (categories[index % 4] as string);
    if (category !== 'pipeline') {
      exec(run, 'deal.setForecast', { id: deal.id, forecastCategory: category }, deal.version);
    }
  });
}

function ownerId(run: Run, owner: Owner, people: Map<DemoUserKey, Actor>): string {
  if (owner.type === 'user') {
    return (people.get(owner.key) as Actor).id;
  }
  const row = run.db.prepare('SELECT id FROM units WHERE name = ?').get(owner.name) as {
    id: string;
  };
  return row.id;
}

function setGoals(run: Run, people: Map<DemoUserKey, Actor>, today: string): void {
  const month = periodStartOf('month', today);
  const quarter = periodStartOf('quarter', today);
  for (const target of TARGETS) {
    const id = ownerId(run, target.owner, people);
    const money = target.metric === 'booked_amount';
    const scale = money ? DOLLARS : 1;
    const common = { ownerType: target.owner.type, ownerId: id, metric: target.metric };
    exec(run, 'goal.set', {
      ...common,
      period: 'month',
      periodStart: month,
      target: target.month * scale,
    });
    exec(run, 'goal.set', {
      ...common,
      period: 'quarter',
      periodStart: quarter,
      target: target.quarter * scale,
    });
    if (money) {
      const next = addMonths(month, 1);
      exec(run, 'goal.set', {
        ...common,
        period: 'month',
        periodStart: next,
        target: target.month * scale,
      });
    }
  }
}

type Deal = {
  id: string;
  unit_id: string;
  owner_id: string | null;
  stage_id: string;
  status: string;
  amount_cents: number | null;
  closed_amount_cents: number | null;
  probability_bps: number;
  forecast_category: string;
  expected_close_on: string | null;
  closed_on: string | null;
};

/** What a deal looked like a few weeks back: a smaller amount, a softer call, a later date. */
function wasEarlier(deal: Deal, index: number, weeksAgo: number, amount: number | null): Deal {
  const smaller = index % 3 === 0 && weeksAgo >= 2 && amount !== null;
  const softer = deal.forecast_category === 'commit' && weeksAgo >= 2;
  const moved = index % 5 === 0 && weeksAgo >= 3 && deal.expected_close_on !== null;
  return {
    ...deal,
    amount_cents: smaller ? Math.round(amount * 0.9) : amount,
    forecast_category: softer ? 'best_case' : deal.forecast_category,
    expected_close_on: moved
      ? addDays(deal.expected_close_on as string, -45)
      : (deal.expected_close_on ?? deal.closed_on),
  };
}

/** The deal as it stood `weeksAgo` weeks back, or null when it was not yet in the pipeline. */
function earlier(deal: Deal, index: number, weeksAgo: number, monday: string): Deal | null {
  const closedSince = deal.closed_on !== null && deal.closed_on >= monday;
  if ((deal.status !== 'open' && !closedSince) || index % 7 === weeksAgo) {
    return null;
  }
  const amount = deal.status === 'won' ? deal.closed_amount_cents : deal.amount_cents;
  return wasEarlier(deal, index, weeksAgo, amount);
}

function seedHistory(db: DatabaseSync, today: string): void {
  const deals = db
    .prepare(
      `SELECT id, unit_id, owner_id, stage_id, status, amount_cents, closed_amount_cents,
              probability_bps, forecast_category, expected_close_on, closed_on
       FROM deals ORDER BY rowid`,
    )
    .all() as Deal[];
  const insert = db.prepare(
    `INSERT OR IGNORE INTO deal_snapshots
       (week_of, deal_id, unit_id, owner_id, stage_id, amount_cents, probability_bps,
        forecast_category, expected_close_on, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let weeksAgo = 1; weeksAgo <= 4; weeksAgo += 1) {
    const monday = addDays(mondayOf(today), -7 * weeksAgo);
    deals.forEach((deal, index) => {
      const then = earlier(deal, index, weeksAgo, monday);
      if (then) {
        insert.run(
          monday,
          then.id,
          then.unit_id,
          then.owner_id,
          then.stage_id,
          then.amount_cents,
          then.probability_bps,
          then.forecast_category,
          then.expected_close_on,
          `${monday}T07:00:00.000Z`,
        );
      }
    });
  }
}

/** Run last, once the deals, people and teams exist. */
export function seedGoals(
  db: DatabaseSync,
  admin: Actor,
  people: Map<DemoUserKey, Actor>,
  today: string,
): void {
  const run = { db, admin };
  setCategories(run);
  setGoals(run, people, today);
  seedHistory(db, today);
  snapshotOpenDeals(db, today);
}
