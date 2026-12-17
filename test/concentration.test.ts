import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { configuredToday } from '../src/dates.ts';
import { concentrationSections, limitFlag } from '../src/reports/concentration.ts';
import { reportFilters } from '../src/reports/filters.ts';
import type { Cell } from '../src/reports/table.ts';
import { exposureWorld } from './exposure-world.ts';
import { count, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { crawl, unguardedSql } from './sight-harness.ts';

function sections(world: ReturnType<typeof exposureWorld>, actor: Actor) {
  const params = new URLSearchParams();
  const today = configuredToday();
  return concentrationSections({
    db: world.db,
    actor,
    today,
    params,
    filters: reportFilters(params, today, actor.id),
  });
}

function rowOf(rows: Cell[][], label: string): Cell[] | undefined {
  return rows.find((row) => row[0] === label);
}

test('the report groups booked balances at our share and lending pipeline three ways', () => {
  const world = exposureWorld();
  const { db, actors, companyId } = world;
  db.prepare("UPDATE companies SET naics_code = '332710' WHERE id = ?").run(companyId);
  const [family, industry, collateral] = sections(world, actors.northManager);
  // 10,000 + 20,000 at 50% + 5,000 + 8,000 booked; North's 4,000 deal is the pipeline.
  const conventional = rowOf(family!.rows, 'Conventional lending');
  assert.deepEqual(conventional?.slice(1, 5), [
    { cents: 3_300_000 },
    { bps: 10_000 },
    { cents: 400_000 },
    { cents: 3_700_000 },
  ]);
  const manufacturing = rowOf(industry!.rows, '31-33 Manufacturing');
  assert.deepEqual(manufacturing?.slice(1, 2), [{ cents: 1_000_000 }]);
  assert.deepEqual(rowOf(collateral!.rows, 'Equipment')?.slice(1, 2), [{ cents: 1_000_000 }]);
  assert.ok(rowOf(collateral!.rows, 'Not recorded'));
});

test('another team’s loans and deals never reach the report, its CSV or its totals', async () => {
  const world = exposureWorld();
  const { db, actors, admin } = world;
  const north = rowOf(sections(world, actors.northManager)[0]!.rows, 'Conventional lending');
  const whole = rowOf(sections(world, admin)[0]!.rows, 'Conventional lending');
  assert.deepEqual(north?.[1], { cents: 3_300_000 });
  assert.deepEqual(whole?.[1], { cents: 3_300_000 + 7_000_000 });
  const paths = ['/reports/concentration', '/reports/concentration.csv?section=family'];
  const statements = await unguardedSql(db, () => crawl(db, actors.northManager, paths));
  assert.deepEqual(statements, []);
  const pages = await crawl(db, actors.northManager, paths);
  assert.equal(pages[paths[0]!]?.status, 200);
  assert.match(pages[paths[1]!]?.text ?? '', /Conventional lending,33000\.00/);
  for (const page of Object.values(pages)) {
    assert.doesNotMatch(page.text, /103,000|103000|EASTLOAN/);
  }
  const banker = await crawl(db, actors.northBanker, paths);
  assert.equal(banker[paths[0]!]?.status, 403);
  assert.equal(banker[paths[1]!]?.status, 403);
});

test('a manager or admin sets a limit; a row at 80% or more of it is flagged', () => {
  const world = exposureWorld();
  const { db, actors, admin } = world;
  const input = { dimension: 'family', groupKey: 'conventional_lending', limitCents: 4_000_000 };
  for (const refused of [actors.northBanker, actors.northAnalyst]) {
    assert.equal(
      statusOf(() => run(db, refused, 'concentrationLimit.set', input)),
      403,
    );
  }
  const before = count(db, 'audit_log');
  run(db, actors.northManager, 'concentrationLimit.set', input);
  assert.equal(count(db, 'audit_log'), before + 1);
  const audit = db
    .prepare("SELECT actor_role FROM audit_log WHERE command = 'concentrationLimit.set'")
    .get() as { actor_role: string };
  assert.equal(audit.actor_role, 'manager');
  const row = rowOf(sections(world, actors.northManager)[0]!.rows, 'Conventional lending');
  assert.deepEqual(row?.slice(5), [{ cents: 4_000_000 }, { bps: 8250 }, 'Near limit']);
  const raise = { ...input, limitCents: 50_000_000 };
  assert.equal(
    statusOf(() => run(db, admin, 'concentrationLimit.set', raise)),
    400,
    'a stored limit needs its version',
  );
  run(db, admin, 'concentrationLimit.set', raise, 1);
  const cleared = run(
    db,
    actors.northManager,
    'concentrationLimit.set',
    { ...input, limitCents: null },
    2,
  );
  assert.equal(cleared.version, 3);
  const after = rowOf(sections(world, actors.northManager)[0]!.rows, 'Conventional lending');
  assert.equal(after?.[5], null);
});

test('limit status: over it, over it with the pipeline, near it, or nothing', () => {
  assert.equal(limitFlag(101, 0, 100), 'Over limit');
  assert.equal(
    limitFlag(101, 500, 100),
    'Over limit',
    'booked over the limit stays the most serious',
  );
  assert.equal(limitFlag(88, 97, 100), 'Over limit with pipeline', 'outranks Near limit');
  assert.equal(limitFlag(50, 60, 100), 'Over limit with pipeline');
  assert.equal(limitFlag(80, 20, 100), 'Near limit', 'booked and pipeline exactly at the limit');
  assert.equal(limitFlag(80, 0, 100), 'Near limit');
  assert.equal(limitFlag(79, 21, 100), '');
  assert.equal(limitFlag(50, 10, 100), '');
  assert.equal(limitFlag(500, 0, undefined), '');
});

type Pages = Awaited<ReturnType<typeof crawl>>;
const textOf = (pages: Pages, path: string) => pages[path]?.text ?? '';

/** Managers and admins get the page, the report's Set limits and the menu link; others get none. */
async function checkWhoSeesLimits(world: ReturnType<typeof exposureWorld>) {
  const { db, admin, actors } = world;
  for (const leader of [admin, actors.northManager]) {
    const pages = await crawl(db, leader, ['/admin/concentration', '/reports/concentration', '/']);
    assert.match(textOf(pages, '/admin/concentration'), /Manufacturing/);
    assert.match(
      textOf(pages, '/reports/concentration'),
      /href="\/admin\/concentration">Set limits/,
    );
    assert.match(textOf(pages, '/'), /href="\/admin\/concentration"/, 'in the Settings menu');
  }
  for (const other of [actors.northBanker, actors.northAnalyst]) {
    const denied = await crawl(db, other, ['/admin/concentration', '/']);
    assert.equal(denied['/admin/concentration']?.status, 403);
    assert.doesNotMatch(textOf(denied, '/'), /href="\/admin\/concentration"/);
  }
}

test('the limits page saves through its form and says so', async () => {
  const world = exposureWorld();
  const { db, admin, actors } = world;
  await checkWhoSeesLimits(world);
  const client = await startClient(db);
  try {
    const saved = await client.post(admin, '/admin/concentration/industry/31-33', {
      limitDollars: '250,000',
    });
    assert.equal(saved.status, 303);
    assert.equal(saved.location, '/admin/concentration?saved=concentration-limit');
    const byManager = await client.post(actors.northManager, '/admin/concentration/industry/23', {
      limitDollars: '100,000',
    });
    assert.equal(byManager.status, 303);
    for (const other of [actors.northBanker, actors.northAnalyst]) {
      const refused = await client.post(other, '/admin/concentration/industry/42', {
        limitDollars: '1',
      });
      assert.equal(refused.status, 403);
    }
  } finally {
    client.close();
  }
  const rows = db
    .prepare('SELECT group_key, limit_cents FROM concentration_limits ORDER BY group_key')
    .all();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { group_key: '23', limit_cents: 10_000_000 },
      { group_key: '31-33', limit_cents: 25_000_000 },
    ],
  );
});

test('limit status reads each viewer’s own figures: a walled team’s loans never raise it', () => {
  const world = exposureWorld();
  const { db, actors, admin } = world;
  const set = (limitCents: number, version?: number) =>
    run(
      db,
      admin,
      'concentrationLimit.set',
      { dimension: 'family', groupKey: 'conventional_lending', limitCents },
      version,
    );
  const statusFor = (actor: Actor) =>
    rowOf(sections(world, actor)[0]!.rows, 'Conventional lending')?.[7];
  // North sees 3,300,000 booked and 400,000 pipeline; East's walled 7,000,000 only reaches the admin.
  set(3_600_000);
  assert.equal(statusFor(actors.northManager), 'Over limit with pipeline');
  assert.equal(statusFor(admin), 'Over limit');
  set(5_000_000, 1);
  assert.equal(statusFor(actors.northManager), '');
  assert.equal(statusFor(admin), 'Over limit');
});
