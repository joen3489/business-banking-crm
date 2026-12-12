import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { configuredToday } from '../src/dates.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { myPipelineDeals, groupByStage } from '../src/http/pages/my-pipeline-data.ts';
import { sightOf } from '../src/auth/sight.ts';
import { crawl } from './sight-harness.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';

function addDeal(db: DatabaseSync, owner: Actor, name: string, cents: number) {
  run(db, owner, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: cents,
    expectedCloseOn: configuredToday(),
  });
}

function build() {
  const db = freshDatabase();
  addDeal(db, BANKER, 'Mine deal', 100_000);
  addDeal(db, OTHER_BANKER, 'Theirs deal', 250_000);
  return db;
}

async function page(db: DatabaseSync, actor: Actor, path: string): Promise<string> {
  return Object.values(await crawl(db, actor, [path]))[0]?.text ?? '';
}

test('the pipeline report opens on a banker’s own deals, in whole dollars, with a Team switch', async () => {
  const db = build();
  const mine = await page(db, BANKER, '/reports/pipeline');
  assert.match(mine, /\$1,000</);
  assert.doesNotMatch(mine, /\$2,500|\$1,000\.00/);
  assert.match(mine, /href="\/reports\/pipeline\?owner=mine"[^>]*aria-current="true"/);
  const team = await page(db, BANKER, '/reports/pipeline?owner=');
  assert.match(team, /\$3,500</);
  const manager = await page(db, MANAGER, '/reports/pipeline');
  assert.match(manager, /\$3,500</);
  const csv = await page(db, BANKER, '/reports/pipeline.csv');
  assert.match(csv, /1000\.00/);
  assert.doesNotMatch(csv, /2500\.00/);
});

test('the forecast opens on a banker’s own row and explains its words', async () => {
  const db = build();
  const mine = await page(db, BANKER, '/reports/forecast');
  assert.match(mine, /<td[^>]*>Test Banker/);
  assert.doesNotMatch(mine, /<td[^>]*>Other Banker/);
  for (const phrase of [
    'Coverage:',
    'Commit:',
    'Best case:',
    'Omitted:',
    'Pipeline:',
    'Weighted:',
  ]) {
    assert.ok(mine.includes(phrase), phrase);
  }
  const team = await page(db, BANKER, '/reports/forecast?owner=');
  assert.match(team, /<td[^>]*>Other Banker/);
  assert.match(team, /By team/);
  const admin = await page(db, ADMIN, '/reports/forecast');
  assert.match(admin, /<td[^>]*>Other Banker/);
});

test('the demo gives deals a past: days in stage vary and the history agrees', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, configuredToday());
  const rows = db
    .prepare("SELECT stage_entered_at, created_at FROM deals WHERE status = 'open'")
    .all() as Array<{ stage_entered_at: string; created_at: string }>;
  const entered = new Set(rows.map((row) => row.stage_entered_at.slice(0, 10)));
  assert.ok(entered.size > 8, `${entered.size} different stage dates`);
  assert.ok(rows.every((row) => row.created_at < row.stage_entered_at));
  const stuck = db.prepare(
    "SELECT count(*) AS n FROM deals WHERE status = 'open' AND stage_entered_at < ?",
  );
  const old = stuck.get(`${configuredToday().slice(0, 8)}01`) as { n: number };
  assert.ok(old.n > 0);
  const first = db
    .prepare("SELECT min(at) AS at FROM deal_events WHERE kind = 'created'")
    .get() as { at: string };
  assert.ok(first.at.slice(0, 10) < configuredToday());
  assert.throws(() => db.prepare('UPDATE deal_events SET at = at').run(), /append-only/);
  const priya = db.prepare("SELECT id FROM users WHERE email LIKE 'priya%'").get() as {
    id: string;
  };
  const deals = myPipelineDeals(db, sightOf(db, ADMIN), priya.id);
  assert.ok(deals.length > 3);
  assert.ok(groupByStage(deals).length > 2);
});
