import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { addMonths, configuredToday } from '../src/dates.ts';
import { periodStartOf } from '../src/domain/forecast.ts';
import { ADMIN, run } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const QUARTER = periodStartOf('quarter', configuredToday());

function setGoal(
  db: ReturnType<typeof buildTeams>['db'],
  owner: { ownerType: 'unit' | 'user'; ownerId: string },
  period: 'month' | 'quarter',
  periodStart: string,
  target: number,
) {
  run(db, ADMIN, 'goal.set', { ...owner, period, periodStart, metric: 'booked_amount', target });
}

/** North has month goals for two of the quarter's three months; the top team has a whole quarter. */
function setUp() {
  const fixture = buildTeams();
  const north = { ownerType: 'unit' as const, ownerId: fixture.units.north };
  setGoal(fixture.db, north, 'month', QUARTER, 150_000_000);
  setGoal(fixture.db, north, 'month', addMonths(QUARTER, 1), 210_000_000);
  setGoal(
    fixture.db,
    { ownerType: 'unit', ownerId: fixture.units.root },
    'quarter',
    QUARTER,
    450_000_000,
  );
  const banker = { ownerType: 'user' as const, ownerId: fixture.actors.northBanker.id };
  setGoal(fixture.db, banker, 'quarter', QUARTER, 50_000_000);
  return fixture;
}

async function pagesFor(fixture: ReturnType<typeof setUp>, actor: Actor, paths: string[]) {
  const pages = await crawl(fixture.db, actor, paths);
  for (const path of paths) {
    assert.equal(pages[path]?.status, 200, path);
  }
  return {
    today: pages['/']!.text,
    summary: pages['/reports/summary']?.text ?? '',
    forecast: pages['/reports/forecast']!.text,
  };
}

test('a manager sees one quarter goal, for their team, on Today, the summary and the forecast', async () => {
  const fixture = setUp();
  const { today, summary, forecast } = await pagesFor(fixture, fixture.actors.northManager, [
    '/',
    '/reports/summary',
    '/reports/forecast',
  ]);
  const partial = /\(targets set for 2 of 3 months\)/;
  assert.match(today, /of \$3\.6M goal for North/);
  assert.match(today, partial);
  assert.match(summary, /Goal for North/);
  assert.match(summary, /\$3\.6M/);
  assert.match(summary, partial);
  assert.match(forecast, /By period, goal for North/);
  assert.match(forecast, /\$3,600,000/);
  assert.match(forecast, /This quarter \([^)]+\) \(targets set for 2 of 3 months\)/);
  const byPeriod = forecast.slice(0, forecast.indexOf('By banker'));
  for (const page of [today, summary, byPeriod]) {
    assert.doesNotMatch(page, /\$4\.5M|\$4,500,000/, 'never the top team goal');
  }
});

test("a banker's Today and forecast show their own goal by name, and the team's on asking", async () => {
  const fixture = setUp();
  const { today, forecast } = await pagesFor(fixture, fixture.actors.northBanker, [
    '/',
    '/reports/forecast',
  ]);
  assert.match(today, /of \$500K goal for north-banker/);
  assert.match(forecast, /By period, goal for north-banker/);
  assert.match(forecast, /\$500,000/);
  const team = `/reports/forecast?team=${fixture.units.north}&owner=`;
  const teamForecast = (await crawl(fixture.db, fixture.actors.northBanker, [team]))[team]!.text;
  assert.match(teamForecast, /By period, goal for North/);
  assert.match(teamForecast, /\$3,600,000/);
});
