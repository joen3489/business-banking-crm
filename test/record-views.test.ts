import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { isInternalCommand } from '../src/commands/index.ts';
import { pruneRecordViews } from '../src/domain/record-views.ts';
import { companyPath, contactPath, dealPath, loanPath } from '../src/http/paths.ts';
import { ADMIN, count, run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';
import type { World } from './sight-world.ts';

const viewsOf = (db: DatabaseSync, userId: string) =>
  db.prepare('SELECT * FROM record_views WHERE user_id = ? ORDER BY id').all(userId) as {
    record_type: string;
    record_id: string;
    viewed_at: string;
  }[];

test('opening a company, person, deal or loan page logs who, what and when, and nothing else', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const client = await startClient(db);
  try {
    const paths = [
      companyPath(world.companyId),
      contactPath(world.contactId),
      dealPath(work.north.deal),
      loanPath(work.north.loan),
    ];
    for (const path of paths) {
      assert.equal((await client.get(actors.northBanker, path)).status, 200, path);
    }
    const rows = viewsOf(db, actors.northBanker.id);
    assert.deepEqual(
      rows.map((row) => row.record_type),
      ['company', 'contact', 'deal', 'loan'],
    );
    assert.deepEqual(Object.keys(rows[0]!).sort(), [
      'id',
      'record_id',
      'record_type',
      'user_id',
      'viewed_at',
    ]);
    const logged = db
      .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'recordView.log'")
      .get() as { n: number };
    assert.equal(logged.n, 0);
  } finally {
    client.close();
  }
});

test('a page that is refused or missing is not logged', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const client = await startClient(db);
  try {
    assert.equal((await client.get(actors.northBanker, dealPath(work.east.deal))).status, 404);
    assert.equal((await client.get(actors.northBanker, dealPath(randomUUID()))).status, 404);
    assert.equal(viewsOf(db, actors.northBanker.id).length, 0);
  } finally {
    client.close();
  }
});

test('the same person opening the same record again within 10 minutes is one view', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const client = await startClient(db);
  try {
    const path = dealPath(work.north.deal);
    await client.get(actors.northBanker, path);
    await client.get(actors.northBanker, path);
    await client.get(actors.southBanker, path);
    assert.equal(viewsOf(db, actors.northBanker.id).length, 1);
    assert.equal(viewsOf(db, actors.southBanker.id).length, 1);
    db.prepare('UPDATE record_views SET viewed_at = ? WHERE user_id = ?').run(
      new Date(Date.now() - 11 * 60_000).toISOString(),
      actors.northBanker.id,
    );
    await client.get(actors.northBanker, path);
    assert.equal(viewsOf(db, actors.northBanker.id).length, 2);
  } finally {
    client.close();
  }
});

test('the JSON command API refuses to log or prune views', () => {
  assert.equal(isInternalCommand({ command: 'recordView.log' }), true);
  assert.equal(isInternalCommand({ command: 'recordView.prune' }), true);
});

function seedViews(world: World): void {
  const { db, actors, work } = world;
  const insert = db.prepare(
    'INSERT INTO record_views (user_id, record_type, record_id, viewed_at) VALUES (?, ?, ?, ?)',
  );
  const at = new Date().toISOString();
  insert.run(actors.northBanker.id, 'company', world.companyId, at);
  insert.run(actors.eastBanker.id, 'company', world.companyId, at);
  insert.run(actors.eastBanker.id, 'deal', work.east.deal, at);
  insert.run(actors.eastBanker.id, 'loan', work.east.loan, at);
  insert.run(actors.northBanker.id, 'deal', work.north.deal, at);
}

/** The Changes card of a page: the part that holds who changed and who opened the record. */
function changesCard(page: string): string {
  const start = page.indexOf('id="changes"');
  return start < 0 ? '' : page.slice(start, page.indexOf('</section>', start));
}

test('the Viewed by tab is for admins and managers, and shows only people they may see', async () => {
  const world = buildWorld();
  const { db, actors } = world;
  seedViews(world);
  const client = await startClient(db);
  try {
    const path = `${companyPath(world.companyId)}?changes=viewed`;
    const admin = changesCard((await client.get(ADMIN, path)).text);
    assert.match(admin, /Viewed by/);
    assert.match(admin, /north-banker/);
    assert.match(admin, /east-banker/);
    const manager = changesCard((await client.get(actors.northManager, path)).text);
    assert.match(manager, /north-banker/);
    assert.doesNotMatch(manager, /east-banker/);
    for (const person of [actors.northBanker, actors.northAnalyst]) {
      const text = changesCard((await client.get(person, path)).text);
      assert.doesNotMatch(text, /Viewed by/);
      assert.doesNotMatch(text, /east-banker/);
    }
  } finally {
    client.close();
  }
});

test('the report lists record views behind a filter, and a Commercial manager never sees Special Assets views', async () => {
  const world = buildWorld();
  const { db, actors } = world;
  seedViews(world);
  const client = await startClient(db);
  try {
    const plain = (await client.get(ADMIN, '/admin/audit')).text;
    assert.doesNotMatch(plain, /What was done">Opened a record page/);
    const admin = (await client.get(ADMIN, '/admin/audit?view=views')).text;
    assert.match(admin, /What was done">Opened a record page/);
    assert.match(admin, /East deal/);
    const manager = (await client.get(actors.northManager, '/admin/audit?view=views')).text;
    assert.match(manager, /North deal/);
    assert.doesNotMatch(manager, /East deal/);
    assert.doesNotMatch(manager, /EAST-LOAN-1|east-banker/);
    const csv = (await client.get(actors.northManager, '/admin/audit.csv?view=views')).text;
    assert.doesNotMatch(csv, /East deal|EAST-LOAN-1|east-banker/);
  } finally {
    client.close();
  }
});

test('housekeeping deletes views past the kept days and keeps the rest', () => {
  const world = buildWorld();
  const { db, actors } = world;
  const insert = db.prepare(
    'INSERT INTO record_views (user_id, record_type, record_id, viewed_at) VALUES (?, ?, ?, ?)',
  );
  const day = 86_400_000;
  insert.run(
    actors.northBanker.id,
    'company',
    world.companyId,
    new Date(Date.now() - 800 * day).toISOString(),
  );
  insert.run(
    actors.northBanker.id,
    'company',
    world.companyId,
    new Date(Date.now() - 700 * day).toISOString(),
  );
  pruneRecordViews(db);
  assert.equal(count(db, 'record_views'), 1);
  run(
    db,
    ADMIN,
    'accessSettings.update',
    {
      id: 'main',
      analystsReadAudit: false,
      csvManager: true,
      csvBanker: true,
      csvAnalyst: true,
      recordViewKeepDays: 365,
    },
    1,
  );
  pruneRecordViews(db);
  assert.equal(count(db, 'record_views'), 0);
});
