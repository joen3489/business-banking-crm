import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { periodStartOf } from '../src/domain/forecast.ts';
import { snapshotOpenDeals } from '../src/forecast/snapshot-runner.ts';
import { forecastSections } from '../src/reports/forecast.ts';
import { reportFilters } from '../src/reports/filters.ts';
import type { Section } from '../src/reports/table.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, count, run, statusOf } from './helpers.ts';
import { addDealFor, buildTeams, crawl } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import type { Actor } from '../src/auth/actor.ts';

const TODAY = '2026-12-10';

function setDeal(fixture: TeamsFixture, id: string, columns: string, ...values: unknown[]): void {
  fixture.db.prepare(`UPDATE deals SET ${columns} WHERE id = ?`).run(...(values as string[]), id);
}

/** North commit $10,000, South pipeline $20,000 at 25%, East best case $40,000, North won $30,000. */
function forecastWorld() {
  const world = buildTeams();
  const { db, deals, actors, companyId } = world;
  setDeal(
    world,
    deals.north,
    "amount_cents = 1000000, expected_close_on = '2026-12-20', forecast_category = 'commit'",
  );
  setDeal(
    world,
    deals.south,
    "amount_cents = 2000000, probability_bps = 2500, expected_close_on = '2026-12-15'",
  );
  setDeal(
    world,
    deals.east,
    "amount_cents = 4000000, expected_close_on = '2026-12-12', forecast_category = 'best_case'",
  );
  const won = addDealFor(db, companyId, actors.northBanker, 'North won');
  run(
    db,
    actors.northBanker,
    'deal.win',
    { id: won, closedAmountCents: 3000000, closedOn: '2026-12-05' },
    1,
  );
  return { ...world, won };
}

function sectionsFor(world: TeamsFixture, actor: Actor, query = ''): Section[] {
  const params = new URLSearchParams(query);
  return forecastSections({
    db: world.db,
    actor,
    today: TODAY,
    params,
    filters: reportFilters(params, TODAY, actor.id),
  });
}

const cents = (cell: unknown) => (cell as { cents: number }).cents;

test('forecast math in exact cents, and a walled team never reaches another team', () => {
  const world = forecastWorld();
  run(world.db, ADMIN, 'goal.set', {
    ownerType: 'unit',
    ownerId: ROOT_UNIT_ID,
    period: 'month',
    periodStart: '2026-12-01',
    metric: 'booked_amount',
    target: 20_000_000,
  });
  const [all] = sectionsFor(world, ADMIN);
  const month = all?.rows[0] ?? [];
  assert.equal(month[0], 'This month (December 2026)');
  assert.deepEqual(
    month.slice(1, 6).map(cents),
    [3_000_000, 1_000_000, 4_000_000, 2_000_000, 500_000],
  );
  assert.equal(cents(month[6]), 20_000_000);
  assert.equal(cents(month[7]), 17_000_000);
  assert.equal(month[8], '0.4x');
  const [north] = sectionsFor(world, world.actors.northManager);
  const northMonth = north?.rows[0] ?? [];
  assert.deepEqual(
    northMonth.slice(1, 6).map(cents),
    [3_000_000, 1_000_000, 0, 2_000_000, 500_000],
  );
  const quarter = sectionsFor(world, ADMIN)[0]?.rows[4] ?? [];
  assert.equal(quarter[0], 'This quarter (Q4 2026) (targets set for 1 of 3 months)');
  assert.equal(cents(quarter[1]), 3_000_000);
});

test('omitted deals are left out, and the team filter narrows what is already visible', () => {
  const world = forecastWorld();
  setDeal(world, world.deals.south, "forecast_category = 'omitted'");
  const [all] = sectionsFor(world, ADMIN);
  assert.equal(cents(all?.rows[0]?.[4]), 0);
  const [filtered] = sectionsFor(world, ADMIN, `team=${world.units.east}`);
  assert.deepEqual((filtered?.rows[0] ?? []).slice(1, 4).map(cents), [0, 0, 4_000_000]);
  const [hidden] = sectionsFor(world, world.actors.northManager, `team=${world.units.east}`);
  assert.deepEqual((hidden?.rows[0] ?? []).slice(1, 4).map(cents), [0, 0, 0]);
});

test('by banker and by team rows follow sight', () => {
  const world = forecastWorld();
  const names = (section: Section | undefined) => section?.rows.map((row) => row[0]);
  const admin = sectionsFor(world, ADMIN, 'period=m0');
  assert.ok(names(admin[1])?.includes('east-banker'));
  assert.ok(names(admin[2])?.includes('East'));
  const north = sectionsFor(world, world.actors.northManager, 'period=m0');
  assert.ok(!names(north[1])?.includes('east-banker'));
  assert.ok(!names(north[2])?.includes('East'));
  assert.ok(names(north[1])?.includes('north-banker'));
});

test('the weekly snapshot is saved once per week and left alone afterwards', () => {
  const world = forecastWorld();
  const { db } = world;
  assert.equal(snapshotOpenDeals(db, TODAY), true);
  assert.equal(count(db, "deal_snapshots WHERE week_of = '2026-12-07'"), 3);
  setDeal(world, world.deals.north, 'amount_cents = 5');
  assert.equal(snapshotOpenDeals(db, '2026-12-11'), false);
  const kept = db
    .prepare('SELECT amount_cents FROM deal_snapshots WHERE deal_id = ?')
    .get(world.deals.north);
  assert.equal(kept?.amount_cents, 1_000_000);
  assert.equal(snapshotOpenDeals(db, '2026-12-14'), true);
  assert.equal(count(db, 'deal_snapshots'), 6);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'forecast.snapshot', { today: TODAY })),
    403,
  );
});

test('comparing with an earlier week lists new, moved, amount, category, won and lost deals', () => {
  const world = forecastWorld();
  const { db, deals, actors, companyId } = world;
  snapshotOpenDeals(db, TODAY);
  setDeal(world, deals.north, "amount_cents = 1500000, forecast_category = 'best_case'");
  setDeal(world, deals.south, "expected_close_on = '2027-02-01'");
  const fresh = addDealFor(db, companyId, actors.southBanker, 'Brand new');
  setDeal(world, fresh, "amount_cents = 700000, expected_close_on = '2026-12-28'");
  run(
    db,
    actors.eastBanker,
    'deal.win',
    { id: deals.east, closedAmountCents: 4_100_000, closedOn: '2026-12-11' },
    1,
  );
  const section = sectionsFor(world, ADMIN, 'compare=2026-12-07&period=m0')[3];
  const found = section?.rows.map((row) => `${(row[0] as { text: string }).text}|${row[1]}`);
  assert.deepEqual(found, [
    'Brand new|New',
    'East deal|Won',
    'South deal|Moved out',
    'North deal|Amount',
    'North deal|Category',
  ]);
  const north = sectionsFor(world, actors.northManager, 'compare=2026-12-07&period=m0')[3];
  assert.ok(!north?.rows.some((row) => (row[0] as { text: string }).text === 'East deal'));
});

test('goal.set and goal.remove: managers within their line, upsert, and a refusal for the rest', () => {
  const world = buildTeams();
  const { db, actors, units } = world;
  const input = {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'quarter',
    periodStart: '2026-11-15',
    metric: 'booked_amount',
    target: 90_000_000,
  };
  for (const actor of [actors.northBanker, ANALYST, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'goal.set', input)),
      403,
    );
  }
  const goal = run(db, actors.northManager, 'goal.set', input);
  const stored = db.prepare('SELECT * FROM goals WHERE id = ?').get(goal.id);
  assert.equal(stored?.period_start, '2026-10-01');
  assert.equal(stored?.unit_id, units.north);
  const again = run(db, actors.northManager, 'goal.set', { ...input, target: 80_000_000 }, 1);
  assert.equal(again.id, goal.id);
  assert.equal(again.version, 2);
  assert.equal(count(db, 'goals'), 1);
  assert.equal(
    statusOf(() =>
      run(db, actors.northManager, 'goal.set', { ...input, ownerId: actors.eastBanker.id }),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, actors.northManager, 'goal.set', { ...input, metric: 'calls', product: 'term_loan' }),
    ),
    400,
  );
  assert.equal(
    statusOf(() => run(db, actors.southBanker, 'goal.remove', { id: goal.id })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, actors.eastManager, 'goal.remove', { id: goal.id }, 2)),
    404,
  );
  run(db, MANAGER, 'goal.remove', { id: goal.id }, 2);
  assert.equal(count(db, 'goals'), 0);
});

test('a walled team goal is hidden from other teams on the goals page and its CSV', async () => {
  const world = buildTeams();
  const { db, actors } = world;
  const month = periodStartOf('month', configuredToday());
  const base = { period: 'month', periodStart: month, metric: 'calls', target: 40 };
  run(db, actors.eastManager, 'goal.set', {
    ...base,
    ownerType: 'user',
    ownerId: actors.eastBanker.id,
  });
  run(db, actors.northManager, 'goal.set', {
    ...base,
    ownerType: 'user',
    ownerId: actors.northBanker.id,
  });
  const paths = ['/goals', '/goals.csv'];
  const north = await crawl(db, actors.northManager, paths);
  const east = await crawl(db, actors.eastManager, paths);
  for (const path of paths) {
    assert.equal(north[path]?.status, 200);
    assert.match(north[path]?.text ?? '', /north-banker/);
    assert.doesNotMatch(north[path]?.text ?? '', /east-banker/);
    assert.match(east[path]?.text ?? '', /east-banker/);
  }
});

test('the forecast report page and CSV open, and Today shows the banker goal tile', async () => {
  const world = forecastWorld();
  const { db, actors } = world;
  const month = periodStartOf('month', configuredToday());
  run(db, actors.northManager, 'goal.set', {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'month',
    periodStart: month,
    metric: 'booked_amount',
    target: 10_000_000,
  });
  run(db, actors.northManager, 'goal.set', {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'month',
    periodStart: month,
    metric: 'calls',
    target: 30,
  });
  snapshotOpenDeals(db);
  const pages = await crawl(db, actors.northBanker, [
    '/reports/forecast',
    '/reports/forecast?period=q1',
    '/reports/forecast.csv',
    '/reports/forecast.csv?section=forecast-teams',
    '/',
  ]);
  for (const [path, page] of Object.entries(pages)) {
    assert.equal(page.status, 200, path);
  }
  assert.match(pages['/']?.text ?? '', /Booked this month/);
  assert.match(pages['/']?.text ?? '', /Calls this week/);
  assert.match(pages['/reports/forecast']?.text ?? '', /Compare with week of/);
});

test('a deal takes its forecast category from the edit command and the quick command', () => {
  const world = forecastWorld();
  const { db, deals, actors } = world;
  const set = run(
    db,
    actors.northBanker,
    'deal.setForecast',
    { id: deals.north, forecastCategory: 'best_case' },
    1,
  );
  const row = db.prepare('SELECT forecast_category FROM deals WHERE id = ?').get(deals.north);
  assert.equal(row?.forecast_category, 'best_case');
  assert.equal(
    statusOf(() =>
      run(
        db,
        ANALYST,
        'deal.setForecast',
        { id: deals.north, forecastCategory: 'commit' },
        set.version,
      ),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        actors.northBanker,
        'deal.setForecast',
        { id: world.won, forecastCategory: 'commit' },
        2,
      ),
    ),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        actors.northBanker,
        'deal.setForecast',
        { id: deals.north, forecastCategory: 'sure_thing' },
        set.version,
      ),
    ),
    400,
  );
});

test('the deal edit command carries the forecast category', () => {
  const world = forecastWorld();
  const { db, deals, actors } = world;
  run(
    db,
    actors.northBanker,
    'deal.update',
    {
      id: deals.north,
      name: 'North deal',
      product: 'term_loan',
      amountCents: 1_000_000,
      forecastCategory: 'commit',
    },
    1,
  );
  assert.equal(
    db.prepare('SELECT forecast_category FROM deals WHERE id = ?').get(deals.north)
      ?.forecast_category,
    'commit',
  );
});
