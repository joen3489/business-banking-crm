import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { configuredToday } from '../src/dates.ts';
import { starredRecords } from '../src/http/favorites.ts';
import { run, statusOf } from './helpers.ts';
import { addDealFor, buildTeams, crawl } from './sight-harness.ts';

function report(db: DatabaseSync, actor: Actor, name: string, definition: object, shared = true) {
  return run(db, actor, 'report.save', {
    name,
    shared,
    definition: { schemaVersion: 1, object: 'deals', limit: 1000, ...definition },
  }).id;
}

const OPEN_BY_STAGE = {
  columns: ['stage', 'amount'],
  filters: [{ field: 'status', op: 'eq', value: 'open' }],
  groupBy: 'stage',
};

/** Amounts by team, so a figure names whose deals it counts. */
function setAmounts(db: DatabaseSync, deals: Record<string, string>): void {
  const cents: Record<string, number> = { north: 111_000_00, south: 222_000_00, east: 987_654_00 };
  for (const [team, id] of Object.entries(deals)) {
    db.prepare('UPDATE deals SET amount_cents = ? WHERE id = ?').run(cents[team] ?? 0, id);
  }
}

function sbaDesk() {
  const fixture = buildTeams();
  const { db, actors, deals, units } = fixture;
  setAmounts(db, deals);
  const manager = actors.northManager;
  const won = addDealFor(db, fixture.companyId, actors.northBanker, 'North won deal');
  db.prepare(
    "UPDATE deals SET status = 'won', closed_amount_cents = 50000000, closed_on = ? WHERE id = ?",
  ).run(configuredToday(), won);
  const byStage = report(db, manager, 'Open deals by stage', OPEN_BY_STAGE);
  const wonByProduct = report(db, manager, 'Won this quarter by product', {
    columns: ['product', 'closed_amount'],
    filters: [
      { field: 'status', op: 'eq', value: 'won' },
      { field: 'closed_on', op: 'relative', value: 'this_quarter' },
    ],
    groupBy: 'product',
  });
  const mine = report(db, manager, 'My open deals', {
    columns: ['name', 'amount'],
    filters: [{ field: 'owner', op: 'eq', value: '@me' }],
  });
  const dashboard = run(db, manager, 'dashboard.create', { name: 'SBA desk' }).id;
  for (const [savedReportId, display] of [
    [byStage, 'bars'],
    [wonByProduct, 'bars'],
    [mine, 'number'],
  ]) {
    run(db, manager, 'dashboard.addTile', { dashboardId: dashboard, savedReportId, display });
  }
  const version = (
    db.prepare('SELECT version FROM dashboards WHERE id = ?').get(dashboard) as { version: number }
  ).version;
  run(db, manager, 'dashboard.share', { id: dashboard, sharedUnitId: units.root }, version);
  return { ...fixture, dashboard, reports: { byStage, wonByProduct, mine } };
}

test('a shared dashboard shows each viewer only the figures their own team may see', async () => {
  const { db, actors, dashboard } = sbaDesk();
  const path = `/dashboards/${dashboard}`;
  const north = (await crawl(db, actors.northBanker, [path]))[path]!;
  const east = (await crawl(db, actors.eastBanker, [path]))[path]!;
  assert.equal(north.status, 200);
  assert.equal(east.status, 200);
  assert.match(north.text, /SBA desk/);
  assert.match(north.text, /Open deals by stage/);
  assert.match(north.text, /\$333,000/, 'North and South open deals, the East wall left out');
  assert.match(north.text, /Won this quarter by product/);
  assert.match(north.text, /\$500,000/);
  assert.doesNotMatch(north.text, /987,654|1,320,654/);
  assert.match(east.text, /\$987,654/);
  assert.doesNotMatch(east.text, /111,000|222,000|333,000|500,000/);
  assert.match(north.text, /class="chart-svg"/);
  assert.match(north.text, /Show the numbers/);
});

test('@me reports show each viewer their own numbers', async () => {
  const { db, actors, dashboard } = sbaDesk();
  const path = `/dashboards/${dashboard}`;
  const north = (await crawl(db, actors.northBanker, [path]))[path]!.text;
  const south = (await crawl(db, actors.southBanker, [path]))[path]!.text;
  const tile = (page: string) => /My open deals[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
  assert.match(tile(north), /\$111,000/);
  assert.match(tile(south), /\$222,000/);
  assert.doesNotMatch(tile(south), /111,000/);
});

test('an archived or private report is a visible gap and the page still loads', async () => {
  const { db, actors, dashboard, reports, units } = sbaDesk();
  const privateId = report(db, actors.northManager, 'Private pipeline', OPEN_BY_STAGE, false);
  run(db, actors.northManager, 'dashboard.addTile', {
    dashboardId: dashboard,
    savedReportId: privateId,
    display: 'table',
  });
  run(db, actors.northManager, 'report.archive', { id: reports.wonByProduct }, 1);
  const path = `/dashboards/${dashboard}`;
  const banker = (await crawl(db, actors.northBanker, [path]))[path]!;
  assert.equal(banker.status, 200);
  assert.equal(banker.text.match(/This report is no longer available\./g)?.length, 2);
  assert.doesNotMatch(banker.text, /Private pipeline|Won this quarter by product/);
  const owner = (await crawl(db, actors.northManager, [path]))[path]!;
  assert.match(owner.text, /Private pipeline/);
  assert.ok(units.root);
});

test('only the owner changes a dashboard, and sharing follows the saved-report rule', () => {
  const { db, actors, dashboard, reports, units } = sbaDesk();
  const rename = () =>
    run(db, actors.northBanker, 'dashboard.rename', { id: dashboard, name: 'Mine now' }, 2);
  assert.equal(statusOf(rename), 404);
  const own = run(db, actors.northBanker, 'dashboard.create', {
    name: 'My desk',
    sharedUnitId: units.north,
  });
  const toEast = () =>
    run(db, actors.northBanker, 'dashboard.share', { id: own.id, sharedUnitId: units.east }, 1);
  assert.equal(statusOf(toEast), 403);
  const privateOther = report(db, actors.southBanker, 'South only', OPEN_BY_STAGE, false);
  const addOther = () =>
    run(db, actors.northBanker, 'dashboard.addTile', {
      dashboardId: own.id,
      savedReportId: privateOther,
      display: 'number',
    });
  assert.equal(statusOf(addOther), 404);
  const twice = () =>
    run(db, actors.northManager, 'dashboard.addTile', {
      dashboardId: dashboard,
      savedReportId: reports.byStage,
      display: 'bars',
    });
  assert.equal(statusOf(twice), 409);
});

test('a dashboard holds twelve reports, moves them and removes them in order', () => {
  const { db, actors } = buildTeams();
  const owner = actors.northBanker;
  const dashboard = run(db, owner, 'dashboard.create', { name: 'Full' }).id;
  const ids = Array.from({ length: 13 }, (_unused, index) =>
    report(db, owner, `Report ${index}`, OPEN_BY_STAGE),
  );
  for (const savedReportId of ids.slice(0, 12)) {
    run(db, owner, 'dashboard.addTile', {
      dashboardId: dashboard,
      savedReportId,
      display: 'table',
    });
  }
  const thirteenth = () =>
    run(db, owner, 'dashboard.addTile', {
      dashboardId: dashboard,
      savedReportId: ids[12],
      display: 'table',
    });
  assert.equal(statusOf(thirteenth), 409);
  const order = () =>
    (
      db
        .prepare(
          `SELECT r.name FROM dashboard_tiles t JOIN saved_reports r ON r.id = t.saved_report_id
           WHERE t.dashboard_id = ? ORDER BY t.position`,
        )
        .all(dashboard) as { name: string }[]
    ).map((row) => row.name);
  const tile = (name: string) =>
    db
      .prepare(
        `SELECT t.id, t.version FROM dashboard_tiles t JOIN saved_reports r ON r.id = t.saved_report_id
         WHERE r.name = ?`,
      )
      .get(name) as { id: string; version: number };
  const second = tile('Report 1');
  run(db, owner, 'dashboard.moveTile', { id: second.id, direction: 'up' }, second.version);
  assert.deepEqual(order().slice(0, 3), ['Report 1', 'Report 0', 'Report 2']);
  const first = tile('Report 1');
  assert.equal(
    statusOf(() =>
      run(db, owner, 'dashboard.moveTile', { id: first.id, direction: 'up' }, first.version),
    ),
    409,
  );
  run(db, owner, 'dashboard.removeTile', { id: first.id }, first.version);
  assert.deepEqual(order().slice(0, 2), ['Report 0', 'Report 2']);
  const positions = db
    .prepare('SELECT position FROM dashboard_tiles WHERE dashboard_id = ? ORDER BY position')
    .all(dashboard) as { position: number }[];
  assert.deepEqual(
    positions.map((row) => row.position),
    Array.from({ length: 11 }, (_unused, index) => index),
  );
});

test('the Dashboards list shows own and shared dashboards, never another team’s private one', async () => {
  const { db, actors, units } = sbaDesk();
  run(db, actors.eastBanker, 'dashboard.create', {
    name: 'East workout desk',
    sharedUnitId: units.east,
  });
  run(db, actors.southBanker, 'dashboard.create', { name: 'South private desk' });
  const pages = await crawl(db, actors.northBanker, ['/dashboards']);
  const text = pages['/dashboards']!.text;
  assert.match(text, /SBA desk/);
  assert.doesNotMatch(text, /East workout desk|South private desk/);
  const east = (await crawl(db, actors.eastBanker, ['/dashboards']))['/dashboards']!.text;
  assert.match(east, /East workout desk/);
  assert.match(east, /SBA desk/);
});

test('a dashboard can be starred only while it is shared with you, and leaves Starred when unshared', async () => {
  const { db, actors, dashboard } = sbaDesk();
  const banker = actors.northBanker;
  const star = { recordType: 'dashboard', recordId: dashboard };
  run(db, banker, 'favorite.add', star);
  assert.deepEqual(
    starredRecords(db, banker).map((link) => [link.title, link.kind, link.href]),
    [['SBA desk', 'Dashboard', `/dashboards/${dashboard}`]],
  );
  const page = (await crawl(db, banker, [`/dashboards/${dashboard}`]))[`/dashboards/${dashboard}`]!;
  assert.match(page.text, /star-toggle on/);
  const south = run(db, actors.southBanker, 'dashboard.create', { name: 'South private desk' }).id;
  assert.equal(
    statusOf(() => run(db, banker, 'favorite.add', { ...star, recordId: south })),
    404,
  );
  const version = (
    db.prepare('SELECT version FROM dashboards WHERE id = ?').get(dashboard) as { version: number }
  ).version;
  run(db, actors.northManager, 'dashboard.share', { id: dashboard, sharedUnitId: null }, version);
  assert.deepEqual(starredRecords(db, banker), []);
});
