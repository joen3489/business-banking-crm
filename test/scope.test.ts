import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  RECORD_TYPES,
  SCOPED,
  canSee,
  requireManages,
  requireVisible,
  visibleSql,
} from '../src/auth/scope.ts';
import { loadSight, unitVisible } from '../src/auth/sight.ts';
import type { Sight } from '../src/auth/sight.ts';
import { AppError } from '../src/errors.ts';
import { statusOf } from './helpers.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { addMember, buildTeams, crawl, unguardedSql } from './sight-harness.ts';

function dealNames(fixture: ReturnType<typeof buildTeams>, sight: Sight): string[] {
  const sql = `SELECT d.name FROM deals d WHERE ${visibleSql(sight, 'deals', 'd')} ORDER BY d.name`;
  return (fixture.db.prepare(sql).all() as { name: string }[]).map((row) => row.name);
}

test('visibleSql is parameter-free, marked, and 1 = 1 when everything is visible', () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const north = loadSight(db, actors.northBanker);
  const sql = visibleSql(north, 'deals', 'd');
  assert.match(sql, /^\/\*sight:deals\*\/ d\.unit_id IN \('/);
  assert.equal(sql.includes('?'), false);
  const admin = loadSight(db, { id: 'test-admin', name: 'A', role: 'admin' });
  assert.equal(visibleSql(admin, 'deals', 'd'), '/*sight:deals*/ 1 = 1 AND d.archived_at IS NULL');
  assert.equal(visibleSql(admin, 'custom_values', 'v'), '/*sight:custom_values*/ 1 = 1');
});

test('visibleSql refuses an unscoped table, a bad alias and a unit id that is not a UUID', () => {
  const fixture = buildTeams();
  const north = loadSight(fixture.db, fixture.actors.northBanker);
  assert.throws(() => visibleSql(north, 'companies', 'c'), /not a scoped table/);
  assert.throws(() => visibleSql(north, 'deals', 'd; DROP TABLE deals'), /not a name/);
  assert.throws(() => visibleSql({ ...north, unitIds: ["x' OR '1'='1"] }, 'deals', 'd'), /UUID/);
});

test('a banker sees their team and the open teams beside it, never the walled team', () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  assert.deepEqual(dealNames(fixture, loadSight(db, actors.northBanker)), [
    'North deal',
    'South deal',
  ]);
  assert.deepEqual(dealNames(fixture, loadSight(db, actors.eastBanker)), ['East deal']);
  assert.deepEqual(dealNames(fixture, loadSight(db, actors.eastManager)), ['East deal']);
  const sight = loadSight(db, { id: 'test-admin', name: 'A', role: 'admin' });
  assert.equal(dealNames(fixture, sight).length, 3);
});

test('a viewer who sees nothing gets a fragment that matches nothing', () => {
  const fixture = buildTeams();
  const none: Sight = { userId: 'u', homeUnitId: 'h', all: false, unitIds: [], manages: [] };
  assert.deepEqual(dealNames(fixture, none), []);
});

test('derived tables follow their parent, and polymorphic custom values follow the object', () => {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  const now = '2026-12-09T00:00:00.000Z';
  for (const id of Object.values(deals)) {
    db.prepare(
      `INSERT INTO deal_events (deal_id, kind, status, actor_id, human, at)
       VALUES (?, 'created', 'open', 'test', 1, ?)`,
    ).run(id, now);
  }
  const field = randomUUID();
  db.prepare(
    `INSERT INTO custom_fields (id, object, key, label, kind, position, created_at, updated_at)
     VALUES (?, 'deal', 'tier', 'Tier', 'text', 1, ?, ?)`,
  ).run(field, now, now);
  const values = db.prepare(
    "INSERT INTO custom_values (object, record_id, field_id, value, updated_at) VALUES ('deal', ?, ?, 'x', ?)",
  );
  values.run(deals.north, field, now);
  const north = loadSight(db, actors.northBanker);
  const events = `SELECT e.deal_id FROM deal_events e WHERE ${visibleSql(north, 'deal_events', 'e')}`;
  assert.deepEqual(
    (db.prepare(events).all() as { deal_id: string }[]).map((row) => row.deal_id).sort(),
    [deals.north, deals.south].sort(),
  );
  const east = loadSight(db, actors.eastBanker);
  const custom = `SELECT 1 FROM custom_values v WHERE ${visibleSql(east, 'custom_values', 'v')}`;
  assert.equal(db.prepare(custom).all().length, 0);
});

test('an email stays visible to the banker whose own mailbox holds it, whatever its unit', () => {
  const fixture = buildTeams();
  const { db, actors, units } = fixture;
  const now = '2026-12-09T00:00:00.000Z';
  const insert = db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, created_by, created_at, updated_at, unit_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run('mail-east', 'email', now, actors.northBanker.id, now, now, units.east);
  insert.run('note-east', 'note', now, actors.northBanker.id, now, now, units.east);
  const rows = (sight: Sight) =>
    (
      db
        .prepare(
          `SELECT a.id FROM activities a WHERE ${visibleSql(sight, 'activities', 'a')} ORDER BY a.id`,
        )
        .all() as { id: string }[]
    ).map((row) => row.id);
  assert.deepEqual(rows(loadSight(db, actors.northBanker)), ['mail-east']);
  assert.deepEqual(rows(loadSight(db, actors.southBanker)), []);
  db.prepare("UPDATE activities SET created_by = 'someone-else' WHERE id = 'mail-east'").run();
  assert.deepEqual(rows(loadSight(db, actors.northBanker)), []);
});

test('canSee and requireVisible answer 404 for a hidden record, exactly as for a missing one', () => {
  const { db, actors, deals } = buildTeams();
  const north = loadSight(db, actors.northBanker);
  assert.equal(canSee(db, north, 'deals', deals.south), true);
  assert.equal(canSee(db, north, 'deals', deals.east), false);
  assert.equal(canSee(db, north, 'deals', randomUUID()), false);
  const row = requireVisible<{ name: string }>(db, north, 'deals', deals.north, 'Deal');
  assert.equal(row.name, 'North deal');
  const hidden = statusOf(() => requireVisible(db, north, 'deals', deals.east, 'Deal'));
  const missing = statusOf(() => requireVisible(db, north, 'deals', randomUUID(), 'Deal'));
  assert.deepEqual([hidden, missing], [404, 404]);
  assert.throws(() => requireVisible(db, north, 'deals', deals.east, 'Deal'), AppError);
  assert.throws(() => canSee(db, north, 'deal_contacts', 'x'), /no row id/);
});

test('requireManages is 403 outside a manager line and open to admins', () => {
  const { db, actors, units } = buildTeams();
  const manager = loadSight(db, actors.northManager);
  requireManages(manager, units.north);
  assert.equal(
    statusOf(() => requireManages(manager, units.south)),
    403,
  );
  assert.equal(
    statusOf(() => requireManages(loadSight(db, actors.northBanker), units.north)),
    403,
  );
  requireManages(loadSight(db, { id: 'test-admin', name: 'A', role: 'admin' }), units.east);
});

test('unitVisible reads `all` first, so system sight needs no unit list', () => {
  const { db, actors, units } = buildTeams();
  const system = loadSight(db, { id: 'system:mail', name: 'Mail', role: 'admin' });
  assert.equal(unitVisible(system, units.east), true);
  assert.equal(unitVisible(loadSight(db, actors.northBanker), units.east), false);
});

test('a member added to a unit later is placed by their row, with no actor field', () => {
  const { db, units } = buildTeams();
  const member = addMember(db, 'new-east', 'banker', units.east);
  assert.deepEqual(loadSight(db, member).unitIds, [units.east]);
});

test('the auditor flags a read of a scoped table that carries no sight marker', async () => {
  const { db, actors } = buildTeams();
  const north = loadSight(db, actors.northBanker);
  const flagged = await unguardedSql(db, () => {
    db.prepare('SELECT count(*) FROM deals').get();
    db.prepare(`SELECT count(*) FROM deals d WHERE ${visibleSql(north, 'deals', 'd')}`).get();
    db.prepare('SELECT count(*) FROM companies').get();
  });
  assert.deepEqual(flagged, ['SELECT count(*) FROM deals']);
});

test('every table of work is listed once, derived tables name a parent that is stamped', () => {
  const stamped = Object.entries(SCOPED).filter(([, scope]) => scope.kind === 'stamped');
  assert.equal(stamped.length, 8);
  assert.equal(Object.keys(SCOPED).length - stamped.length, 15);
  for (const scope of Object.values(SCOPED)) {
    if (scope.kind === 'derived') {
      for (const parent of scope.parents) {
        assert.equal(SCOPED[parent.table]?.kind, 'stamped');
      }
    }
  }
  for (const table of Object.values(RECORD_TYPES)) {
    assert.ok(table === null || table in SCOPED, `${table} is not scoped`);
  }
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

test('every record type a command audits by name is classified in RECORD_TYPES', () => {
  const pattern = /(?:outcome\(\s*|recordType:\s*|reload\([^,]+,[^,]+,\s*)'([a-z_]+)'/g;
  const found = new Set<string>();
  for (const dir of ['src/commands', 'src/intake', 'src/import']) {
    for (const file of sourceFiles(dir)) {
      for (const match of readFileSync(file, 'utf8').matchAll(pattern)) {
        found.add(match[1] ?? '');
      }
    }
  }
  const missing = [...found].filter((type) => !Object.hasOwn(RECORD_TYPES, type));
  assert.deepEqual(missing, []);
});

test('after the demo seed no row of work or user is without a unit', async () => {
  const { seedDemo } = await import('../src/demo/seed.ts');
  const { openDatabase } = await import('../src/db/connection.ts');
  const { migrate } = await import('../src/db/migrate.ts');
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, '2026-12-10');
  for (const table of [
    ...Object.keys(SCOPED).filter((name) => SCOPED[name]?.kind === 'stamped'),
    'users',
  ]) {
    const missing = db
      .prepare(`SELECT count(*) AS n FROM ${table} WHERE unit_id IS NULL`)
      .get() as {
      n: number;
    };
    assert.equal(missing.n, 0, table);
  }
  const deals = db.prepare('SELECT count(*) AS n FROM deals').get() as { n: number };
  assert.ok(deals.n > 0);
});

test('the crawler signs in as a team member, and the session attaches their sight', async () => {
  const { db, actors } = buildTeams();
  const pages = await crawl(db, actors.northBanker, ['/', '/healthz']);
  assert.equal(pages['/']?.status, 200);
  assert.equal(pages['/healthz']?.status, 200);
  const session = findSession(db, createSession(db, actors.eastBanker.id));
  assert.equal(session?.actor.sight?.unitIds.length, 1);
});
