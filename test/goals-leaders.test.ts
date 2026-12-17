import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecastChart } from '../src/charts/forecast-chart.ts';
import { stageChart } from '../src/charts/stage-chart.ts';
import { activityTrendChart } from '../src/charts/weeks.ts';
import { sightOf } from '../src/auth/sight.ts';
import { chartFigure, niceMax } from '../src/http/chart-svg.ts';
import { formatWholeDollars } from '../src/money.ts';
import { forecastSections } from '../src/reports/forecast.ts';
import { reportFilters } from '../src/reports/filters.ts';
import { pipelineSections } from '../src/reports/pipeline.ts';
import { ADMIN, BANKER, count, run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const TODAY = '2026-12-10';
const MONTH = '2026-12-01';

function gridCell(ownerId: string, metric: string, target: number, expectedVersion?: number) {
  return { ownerType: 'user', ownerId, metric, target, expectedVersion };
}

function goalRows(db: ReturnType<typeof buildTeams>['db'], start: string): number {
  return count(db, `goals WHERE period_start = '${start}'`);
}

test('the grid saves every changed cell in one transaction and skips unchanged ones', () => {
  const { db, actors } = buildTeams();
  const save = (cells: unknown[], version?: number) =>
    run(
      db,
      actors.northManager,
      'goal.saveGrid',
      { period: 'month', periodStart: '2026-12-15', cells },
      version,
    );
  const first = save([
    gridCell(actors.northBanker.id, 'booked_amount', 5_000_000),
    gridCell(actors.northBanker.id, 'calls', 40),
  ]);
  assert.equal((first as unknown as { changed: number }).changed, 2);
  assert.equal(goalRows(db, MONTH), 2);
  // Same numbers again change nothing and are refused as "nothing to save".
  assert.equal(
    statusOf(() => save([gridCell(actors.northBanker.id, 'calls', 40, 1)])),
    400,
  );
  // One changed cell among unchanged ones: only that cell writes, and its version bumps.
  const second = save([
    gridCell(actors.northBanker.id, 'calls', 40, 1),
    gridCell(actors.northBanker.id, 'booked_amount', 6_000_000, 1),
  ]);
  assert.equal((second as unknown as { changed: number }).changed, 1);
  const booked = db
    .prepare("SELECT target, version FROM goals WHERE metric = 'booked_amount'")
    .get();
  assert.deepEqual({ ...booked }, { target: 6_000_000, version: 2 });
});

test('one stale or out-of-line cell undoes the whole grid save', () => {
  const { db, actors } = buildTeams();
  const input = (cells: unknown[]) => ({ period: 'month', periodStart: MONTH, cells });
  run(
    db,
    actors.northManager,
    'goal.saveGrid',
    input([gridCell(actors.northBanker.id, 'calls', 10)]),
  );
  const stale = input([
    gridCell(actors.northBanker.id, 'meetings', 5),
    gridCell(actors.northBanker.id, 'calls', 20, 7),
  ]);
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'goal.saveGrid', stale)),
    409,
  );
  assert.equal(goalRows(db, MONTH), 1, 'the meetings cell was rolled back');
  const outside = input([
    gridCell(actors.northBanker.id, 'meetings', 5),
    gridCell(actors.eastBanker.id, 'calls', 20),
  ]);
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'goal.saveGrid', outside)),
    403,
  );
  assert.equal(goalRows(db, MONTH), 1, 'a manager cannot reach another team and nothing was kept');
  assert.equal(
    statusOf(() => run(db, BANKER, 'goal.saveGrid', input([gridCell('x', 'calls', 1)]))),
    403,
  );
});

test('copy to next period copies only the manager line and never overwrites', () => {
  const { db, actors } = buildTeams();
  run(db, actors.northManager, 'goal.saveGrid', {
    period: 'month',
    periodStart: MONTH,
    cells: [
      gridCell(actors.northBanker.id, 'calls', 10),
      gridCell(actors.northBanker.id, 'meetings', 4),
    ],
  });
  run(db, actors.eastManager, 'goal.saveGrid', {
    period: 'month',
    periodStart: MONTH,
    cells: [gridCell(actors.eastBanker.id, 'calls', 99)],
  });
  run(db, actors.northManager, 'goal.saveGrid', {
    period: 'month',
    periodStart: '2027-01-01',
    cells: [gridCell(actors.northBanker.id, 'calls', 12)],
  });
  const copied = run(db, actors.northManager, 'goal.copyForward', {
    period: 'month',
    periodStart: MONTH,
  });
  assert.equal((copied as unknown as { changed: number }).changed, 1, 'only meetings was missing');
  const january = db
    .prepare(
      "SELECT owner_id, metric, target FROM goals WHERE period_start = '2027-01-01' ORDER BY metric",
    )
    .all();
  assert.deepEqual(
    january.map((row) => `${row.metric}:${row.target}`),
    ['calls:12', 'meetings:4'],
  );
  assert.equal(
    statusOf(() =>
      run(db, actors.northManager, 'goal.copyForward', { period: 'month', periodStart: MONTH }),
    ),
    400,
  );
});

test('the goals grid page lists only bankers in the manager line, and bankers cannot open it', async () => {
  const { db, actors } = buildTeams();
  const path = `/goals/grid?period=month&start=${MONTH}`;
  const north = await crawl(db, actors.northManager, [path]);
  assert.equal(north[path]?.status, 200);
  assert.match(bodyOf(north, path), /north-banker/);
  assert.doesNotMatch(bodyOf(north, path), /east-banker|south-banker/);
  assert.match(bodyOf(north, path), /name="cell\|user:test-north-banker\|calls"/);
  assert.equal((await crawl(db, actors.northBanker, [path]))[path]?.status, 403);
  const admin = await crawl(db, ADMIN, [path]);
  assert.match(bodyOf(admin, path), /east-banker/);
});

test('goal progress shows as a bar with the percentage written out', async () => {
  const { db, actors } = buildTeams();
  run(db, actors.northManager, 'goal.saveGrid', {
    period: 'month',
    periodStart: MONTH,
    cells: [gridCell(actors.northBanker.id, 'calls', 10)],
  });
  const page = (await crawl(db, actors.northManager, [`/goals?period=month&start=${MONTH}`]))[
    `/goals?period=month&start=${MONTH}`
  ];
  assert.match(page?.text ?? '', /role="progressbar"/);
  assert.match(page?.text ?? '', /<span class="muted">0%<\/span>/);
});

/** Whether the chart's table has a cell with exactly this text. */
function cell(figure: string, text: string): boolean {
  return new RegExp(`<td[^>]*>${text.replace(/[$.]/g, '\\$&')}</td>`).test(figure);
}

/** The body of one crawled page ('' when the page is missing). */
function bodyOf(pages: Record<string, { text: string } | undefined>, path: string): string {
  return pages[path]?.text ?? '';
}

function chartWorld() {
  const world = buildTeams();
  const params = new URLSearchParams();
  const sections = forecastSections({
    db: world.db,
    actor: ADMIN,
    today: TODAY,
    params,
    filters: reportFilters(params, TODAY, ADMIN.id),
  });
  return { world, sections };
}

test('each chart is accessible SVG and its table repeats the same numbers', () => {
  const { world, sections } = chartWorld();
  run(world.db, ADMIN, 'goal.set', {
    ownerType: 'unit',
    ownerId: world.units.root,
    period: 'quarter',
    periodStart: '2026-10-01',
    metric: 'booked_amount',
    target: 30_000_000,
  });
  const params = new URLSearchParams();
  const again = forecastSections({
    db: world.db,
    actor: ADMIN,
    today: TODAY,
    params,
    filters: reportFilters(params, TODAY, ADMIN.id),
  });
  const forecast = forecastChart(again[0]!.rows);
  const pipeline = stageChart(
    pipelineSections({
      db: world.db,
      actor: ADMIN,
      today: TODAY,
      params,
      filters: reportFilters(params, TODAY, ADMIN.id),
    })[0]!.rows,
  );
  const trend = activityTrendChart(world.db, { sight: sightOf(world.db, ADMIN), today: TODAY });
  assert.ok(sections[0]?.chart, 'the report carries its chart');
  for (const chart of [forecast, pipeline, trend]) {
    const figure = chartFigure(chart).value;
    assert.match(
      figure,
      /<svg[^>]*role="img"[^>]*aria-labelledby="chart-[a-z0-9-]+-title chart-[a-z0-9-]+-desc"/,
    );
    assert.match(figure, new RegExp(`<title id="chart-[a-z0-9-]+-title">${chart.title}</title>`));
    assert.match(figure, /<desc id="chart-[a-z0-9-]+-desc">[^<]+<\/desc>/);
    assert.match(figure, /<details class="chart-data">/);
    const money = chart.unit === 'dollars';
    chart.series.forEach((series) => {
      const heading = new RegExp(
        `<th[^>]*>(<span class="tip"><span class="tip-label">)?${series.name}</`,
      );
      assert.match(figure, heading, `column ${series.name}`);
      series.values.forEach((value) => {
        assert.ok(cell(figure, money ? formatWholeDollars(value ?? 0) : String(value)));
      });
    });
    chart.goal?.forEach((goal) => {
      assert.ok(goal === null || cell(figure, formatWholeDollars(goal)));
    });
  }
  assert.equal(forecast.categories.length, 4);
  assert.equal(forecast.goal?.[0], 30_000_000);
  assert.equal(trend.categories.length, 12);
  assert.equal(niceMax(7_300_000), 10_000_000);
});

test('the pipeline, forecast and activity reports draw their chart above the table', async () => {
  const { world } = chartWorld();
  const paths = ['/reports/pipeline', '/reports/forecast', '/reports/activity'];
  const pages = await crawl(world.db, ADMIN, paths);
  for (const path of paths) {
    const text = pages[path]?.text ?? '';
    assert.equal(pages[path]?.status, 200, path);
    assert.ok(text.indexOf('<svg') > -1 && text.indexOf('<svg') < text.indexOf('<table'), path);
  }
});

test('the summary is for managers and admins and counts only what the viewer sees', async () => {
  const { db, actors, units } = buildTeams();
  const commit = "forecast_category = 'commit', expected_close_on = '2026-12-20'";
  db.prepare(`UPDATE deals SET amount_cents = 7777700, ${commit} WHERE name = 'East deal'`).run();
  db.prepare(`UPDATE deals SET amount_cents = 1234500, ${commit} WHERE name = 'North deal'`).run();
  db.prepare("UPDATE deals SET created_at = '2020-01-01T00:00:00.000Z'").run();
  const path = '/reports/summary';
  const stuck = (text: string) =>
    Number(/What is Stuck deals\?[\s\S]*?<div class="value">(\d+)/.exec(text)?.[1]);
  // Every team, and a walled team asked for by id, still show only what the manager sees.
  const asked = [
    path,
    `${path}?team=`,
    `${path}?team=${units.east}`,
    `${path}?team=${units.north}`,
  ];
  const north = (await crawl(db, actors.northManager, asked))!;
  for (const key of asked) {
    const text = bodyOf(north, key);
    assert.equal(north[key]?.status, 200);
    assert.match(text, /North deal/);
    assert.doesNotMatch(text, /East deal|77,777|\$78K/);
    assert.doesNotMatch(
      text,
      new RegExp(`<option value="${units.east}"`),
      'no walled team offered',
    );
    assert.doesNotMatch(text, new RegExp(`team=${units.east}`), 'no tile links to a walled team');
  }
  const admin = (await crawl(db, ADMIN, [path]))!;
  assert.match(bodyOf(admin, path), /East deal/);
  assert.match(bodyOf(admin, path), new RegExp(`<option value="${units.east}"`));
  assert.match(bodyOf(admin, path), /<svg/);
  assert.ok(stuck(bodyOf(admin, path)) > stuck(bodyOf(north, path)), 'stuck count follows sight');
  for (const actor of [actors.northBanker, actors.northAnalyst]) {
    assert.equal((await crawl(db, actor, [path]))[path]?.status, 403);
  }
});
