import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { stuckDealsSection } from '../src/http/pages/today-attention.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { lastMonths } from '../src/reports/filters.ts';
import { relativeRange } from '../src/reports/relative-dates.ts';
import { run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';

const PAST = '2020-01-01';

/** Every deal in the fixture is overdue, 100,000 dollars at 10% (so 10,000 weighted). */
function build(): TeamsFixture {
  const fixture = buildTeams();
  fixture.db
    .prepare(
      `UPDATE deals SET expected_close_on = ?, amount_cents = 10000000, stage_entered_at = ?,
         created_at = ?`,
    )
    .run(PAST, `${PAST}T00:00:00.000Z`, `${PAST}T00:00:00.000Z`);
  return fixture;
}

function todayHtml(fixture: TeamsFixture, viewer: keyof TeamsFixture['actors']): string {
  const actor = fixture.actors[viewer];
  return String(stuckDealsSection(fixture.db, actor, configuredToday()));
}

test('a manager sees every deal in their line by banker, and not a walled team', () => {
  const fixture = build();
  const html = todayHtml(fixture, 'northManager');
  assert.match(html, /North deal/);
  assert.match(html, /South deal/);
  assert.doesNotMatch(html, /East deal|east-banker/);
  assert.match(html, /north-banker \(1\)/);
  assert.match(html, /south-banker \(1\)/);
  assert.match(html, new RegExp(`/deals\\?owner=${fixture.actors.northBanker.id}&amp;attention=1`));
  assert.match(html, /Expected close \d+ days ago/);
});

test('a walled team manager sees only that team, and a banker only their own deals', () => {
  const fixture = build();
  const east = todayHtml(fixture, 'eastManager');
  assert.match(east, /East deal/);
  assert.doesNotMatch(east, /North deal|South deal/);
  const banker = todayHtml(fixture, 'northBanker');
  assert.match(banker, /North deal/);
  assert.doesNotMatch(banker, /South deal|north-banker/);
});

test('a manager with nothing flagged sees the empty line', () => {
  const fixture = buildTeams();
  fixture.db.prepare("UPDATE deals SET next_step = 'Call back'").run();
  const html = todayHtml(fixture, 'northManager');
  assert.match(html, /none right now/);
});

test('the deals list shows pace columns, filters and CSV columns', async () => {
  const fixture = build();
  const { db, actors, deals, companyId } = fixture;
  run(db, actors.northBanker, 'task.create', {
    title: 'Chase the appraisal',
    dealId: deals.north,
    companyId,
    dueOn: '2026-12-31',
  });
  const pages = await crawl(db, actors.northManager, [
    '/deals',
    '/deals?attention=1',
    '/deals?stageDays=30',
    '/deals?quietDays=1',
    '/deals?quietDays=5000',
    '/deals?stageDays=99999',
    '/deals.csv',
    '/deals.csv?attention=1&owner=unassigned',
  ]);
  const body = (path: string) => pages[path]?.text ?? '';
  const list = body('/deals');
  for (const heading of ['Next task', 'Weighted', 'days in stage']) {
    assert.ok(list.includes(heading), heading);
  }
  assert.match(list, /Chase the appraisal \(Dec 31, 2026\)/);
  assert.match(list, /10%/);
  assert.match(list, /\$10,000(?!\.)/);
  assert.match(body('/deals?attention=1'), /North deal[\s\S]*South deal/);
  assert.doesNotMatch(body('/deals?attention=1'), /East deal/);
  assert.match(body('/deals?stageDays=30'), /South deal/);
  assert.match(body('/deals?quietDays=1'), /North deal/);
  assert.match(body('/deals?quietDays=5000'), /No deals match/);
  assert.match(body('/deals?stageDays=99999'), /No deals match/);
  const csv = body('/deals.csv');
  assert.match(
    csv.split('\r\n')[0] ?? '',
    /Probability,Weighted amount,Days in stage,Last activity,Next task,Next task due/,
  );
  assert.match(
    csv,
    /North deal,Shared Co,.*,2020-01-01,(?:[^,]*,){8}10\.00,10000\.00,\d+,,Chase the appraisal,2026-12-31/,
  );
  assert.doesNotMatch(csv, /East deal/);
  assert.doesNotMatch(body('/deals.csv?attention=1&owner=unassigned'), /deal,/);
});

function dealOn(
  db: DatabaseSync,
  name: string,
  close: string | null,
  cents: number,
  owner: string,
) {
  db.prepare(
    'UPDATE deals SET expected_close_on = ?, amount_cents = ?, owner_id = ? WHERE name = ?',
  ).run(close, cents, owner, name);
}

function builderFixture(): TeamsFixture {
  const fixture = buildTeams();
  const { db, actors, companyId } = fixture;
  for (const [name, owner] of [
    ['Dec A', actors.northBanker],
    ['Dec B', actors.northBanker],
    ['Jan C', actors.southBanker],
    ['Next quarter D', actors.southBanker],
  ] as const) {
    db.prepare(
      `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, product, probability_bps,
         stage_entered_at, owner_id, origin, created_by, created_at, updated_at, unit_id)
       SELECT lower(hex(randomblob(16))), ?, company_id, pipeline_id, stage_id, product,
         probability_bps, stage_entered_at, ?, origin, created_by, created_at, updated_at, unit_id
       FROM deals WHERE name = 'North deal'`,
    ).run(name, owner.id);
  }
  void companyId;
  dealOn(db, 'Dec A', '2026-12-05', 100_000, actors.northBanker.id);
  dealOn(db, 'Dec B', '2026-12-28', 250_000, actors.northBanker.id);
  dealOn(db, 'Jan C', '2027-01-15', 40_000, actors.southBanker.id);
  dealOn(db, 'Next quarter D', '2027-02-01', 8_000, actors.southBanker.id);
  dealOn(db, 'North deal', null, 1_000, actors.northBanker.id);
  dealOn(db, 'South deal', null, 1_000, actors.southBanker.id);
  dealOn(db, 'East deal', '2026-12-10', 999_000, actors.eastBanker.id);
  return fixture;
}

const TODAY = '2026-12-10';

function textOf(cell: unknown): unknown {
  return cell !== null && typeof cell === 'object' && 'text' in cell ? cell.text : cell;
}

function definition(extra: Record<string, unknown>) {
  return parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name', 'amount', 'weighted'],
    ...extra,
  });
}

test('relative ranges are computed from today', () => {
  assert.deepEqual(relativeRange('this_month', TODAY), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(relativeRange('last_month', TODAY), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(relativeRange('this_quarter', TODAY), ['2026-10-01', '2026-12-31']);
  assert.deepEqual(relativeRange('last_quarter', TODAY), ['2026-07-01', '2026-09-30']);
  assert.deepEqual(relativeRange('this_week', TODAY), ['2026-12-07', '2026-12-13']);
  assert.deepEqual(relativeRange('this_year', TODAY), ['2026-01-01', '2026-12-31']);
  assert.deepEqual(relativeRange('next_30', TODAY), [TODAY, '2027-01-09']);
  assert.equal(relativeRange('someday', TODAY), undefined);
});

test('a relative filter keeps only the dates in range', () => {
  const { db, actors } = builderFixture();
  const month = definition({
    filters: [{ field: 'expected_close', op: 'relative', value: 'this_month' }],
    sort: { field: 'expected_close', direction: 'asc' },
  });
  const names = runBuilder(db, month, actors.northManager, TODAY).rows.map((row) => textOf(row[0]));
  assert.deepEqual(names, ['Dec A', 'Dec B']);
  const next = definition({
    filters: [{ field: 'expected_close', op: 'relative', value: 'next_30' }],
    sort: { field: 'expected_close', direction: 'asc' },
  });
  const nextNames = runBuilder(db, next, actors.northManager, TODAY).rows.map((row) =>
    textOf(row[0]),
  );
  assert.deepEqual(nextNames, ['Dec B']);
});

test('a relative filter on a field that is not a date, or an unknown range, is a 400', () => {
  const { db, actors } = builderFixture();
  const bad = (field: string, value: string) =>
    statusOf(() => definition({ filters: [{ field, op: 'relative', value }] })) ||
    statusOf(() => runBuilder(db, definition({}), actors.northManager, TODAY));
  assert.equal(bad('name', 'this_month'), 400);
  assert.equal(bad('expected_close', 'whenever'), 400);
});

test('grouping by month with exact totals, including the weighted amount', () => {
  const { db, actors } = builderFixture();
  const section = runBuilder(
    db,
    definition({
      groupBy: 'expected_close:month',
      sort: { field: 'expected_close', direction: 'asc' },
    }),
    actors.northManager,
    TODAY,
  );
  assert.deepEqual(section.headers, [
    'Expected close (month)',
    'Count',
    'Total amount',
    'Total weighted amount',
  ]);
  const rows = section.rows.map((row) =>
    row.map((cell) =>
      typeof cell === 'object' && cell ? ('cents' in cell ? cell.cents : cell) : cell,
    ),
  );
  assert.deepEqual(rows, [
    [null, 2, 2_000, 200],
    ['2026-12', 2, 350_000, 35_000],
    ['2027-01', 1, 40_000, 4_000],
    ['2027-02', 1, 8_000, 800],
  ]);
  const quarters = runBuilder(
    db,
    definition({ groupBy: 'expected_close:quarter' }),
    actors.northManager,
    TODAY,
  );
  assert.deepEqual(
    quarters.rows.map((row) => row[0]),
    [null, '2026-Q4', '2027-Q1'],
  );
  assert.deepEqual(
    quarters.rows.map((row) => row[1]),
    [2, 2, 2],
  );
});

test('two-level grouping splits each group, and grouping a non-date by month is refused', () => {
  const { db, actors } = builderFixture();
  const section = runBuilder(
    db,
    definition({ groupBy: 'expected_close:quarter', groupBy2: 'owner' }),
    actors.northManager,
    TODAY,
  );
  assert.deepEqual(section.headers.slice(0, 3), ['Expected close (quarter)', 'Owner', 'Count']);
  const rows = section.rows.map((row) => row.slice(0, 3));
  assert.deepEqual(rows, [
    [null, 'Test banker north-banker'.replace('Test banker ', ''), 1],
    [null, 'south-banker', 1],
    ['2026-Q4', 'north-banker', 2],
    ['2027-Q1', 'south-banker', 2],
  ]);
  assert.deepEqual(section.numeric.slice(-1), [5]);
  assert.equal(
    statusOf(() => definition({ groupBy: 'name:month' })),
    400,
  );
  assert.equal(
    statusOf(() => definition({ groupBy2: 'owner' })),
    400,
  );
  assert.equal(
    statusOf(() => definition({ groupBy: 'owner', groupBy2: 'owner' })),
    400,
  );
});

test('a definition saved before two-level grouping still loads and runs', () => {
  const { db, actors } = builderFixture();
  const old = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['stage', 'amount'],
    filters: [
      { field: 'expected_close', op: 'between', value: '2026-12-01', value2: '2026-12-31' },
    ],
    groupBy: 'stage',
    sort: { field: 'count', direction: 'desc' },
    limit: 100,
  });
  assert.equal(old.groupBy2, null);
  const section = runBuilder(db, old, actors.northManager, TODAY);
  assert.deepEqual(
    section.rows.map((row) => row[1]),
    [2],
  );
});

test('deal pace fields are available in the builder', () => {
  const { db, actors, deals, companyId } = builderFixture();
  run(db, actors.northBanker, 'task.create', {
    title: 'Call back',
    dealId: deals.north,
    companyId,
    dueOn: '2026-12-20',
  });
  const section = runBuilder(
    db,
    parseDefinition({
      schemaVersion: 1,
      object: 'deals',
      columns: ['name', 'days_in_stage', 'next_task', 'next_task_due', 'last_activity'],
      filters: [{ field: 'name', op: 'eq', value: 'North deal' }],
    }),
    actors.northManager,
    TODAY,
  );
  assert.deepEqual(section.rows[0]?.map(textOf).slice(0, 4), [
    'North deal',
    1,
    'Call back',
    '2026-12-20',
  ]);
});

test('the activity report links counts to their lists and shows the weekly trend', async () => {
  const { db, actors, companyId } = buildTeams();
  run(db, actors.northBanker, 'activity.log', { kind: 'call', subject: 'Called', companyId });
  const today = configuredToday();
  const range = `from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
  const pages = await crawl(db, actors.northManager, [
    `/reports/activity?${range}`,
    `/reports/activity.csv?${range}`,
  ]);
  const page = pages[`/reports/activity?${range}`]?.text ?? '';
  const owner = encodeURIComponent(actors.northBanker.id);
  assert.ok(page.includes(`/activities?kind=call&amp;owner=${owner}&amp;from=`));
  assert.ok(page.includes(`/tasks?tab=done&amp;owner=`) || !page.includes('tasks?tab=done'));
  assert.match(page, /Weekly trend, last 8 weeks/);
  assert.match(page, /Prospects worked/);
  assert.match(page, /New pipeline/);
  assert.match(
    pages[`/reports/activity.csv?${range}`]?.text ?? '',
    /Prospects worked,New pipeline/,
  );
});

test('the referral report covers the last 12 months unless a range is chosen', async () => {
  const { db, actors } = buildTeams();
  const today = configuredToday();
  const [from, to] = lastMonths(today, 12);
  const pages = await crawl(db, actors.northManager, [
    '/reports/referrals',
    '/reports/referrals?from=2026-01-01&to=2026-02-01',
  ]);
  const page = pages['/reports/referrals']?.text ?? '';
  assert.ok(page.includes(`value="${from}"`));
  assert.ok(page.includes(`value="${to}"`));
  assert.equal(to, today);
  assert.ok(
    pages['/reports/referrals?from=2026-01-01&to=2026-02-01']?.text.includes('value="2026-01-01"'),
  );
});
