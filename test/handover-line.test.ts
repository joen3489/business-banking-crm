import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { canSee } from '../src/auth/scope.ts';
import { loadSight } from '../src/auth/sight.ts';
import { handoverItems, leftWithLeaver } from '../src/commands/handover-items.ts';
import { ADMIN, run, statusOf } from './helpers.ts';
import { buildWorld } from './sight-world.ts';

const INCLUDE = ['deals', 'tasks', 'loans', 'prospectLists', 'sequences', 'enrollments'];

function unitOf(world: ReturnType<typeof buildWorld>, table: string, id: string): string {
  const row = world.db.prepare(`SELECT unit_id FROM ${table} WHERE id = ?`).get(id) as {
    unit_id: string;
  };
  return row.unit_id;
}

test('a manager hands over only the work of teams in their own line', () => {
  const world = buildWorld();
  const { db, actors, units, work } = world;
  // The South banker moves to North, but their South work keeps its South team.
  const user = db.prepare('SELECT version FROM users WHERE id = ?').get(actors.southBanker.id) as {
    version: number;
  };
  run(db, ADMIN, 'user.setUnit', { id: actors.southBanker.id, unitId: units.north }, user.version);
  db.prepare('UPDATE deals SET owner_id = ? WHERE id = ?').run(
    actors.southBanker.id,
    work.south.deal,
  );
  const manager = actors.northManager;
  const sight = loadSight(db, manager);
  const dealOwner = (id: string) =>
    (db.prepare('SELECT owner_id FROM deals WHERE id = ?').get(id) as { owner_id: string })
      .owner_id;
  assert.equal(
    handoverItems(db, sight, actors.southBanker.id, actors.northBanker.id).deals.length,
    0,
  );
  run(db, manager, 'user.handover', {
    fromId: actors.southBanker.id,
    toId: actors.northBanker.id,
    include: INCLUDE,
  });
  assert.equal(dealOwner(work.south.deal), actors.southBanker.id);
  const officer = db.prepare('SELECT officer_id FROM loans WHERE id = ?').get(work.south.loan) as {
    officer_id: string;
  };
  assert.equal(officer.officer_id, actors.southBanker.id);
  assert.equal(
    statusOf(() =>
      run(db, manager, 'deal.setOwner', {
        id: work.south.deal,
        ownerId: actors.northBanker.id,
      }),
    ) >= 400,
    true,
  );
  // An admin moves everything.
  run(db, ADMIN, 'user.handover', {
    fromId: actors.southBanker.id,
    toId: actors.northBanker.id,
    include: INCLUDE,
  });
  assert.equal(dealOwner(work.south.deal), actors.northBanker.id);
});

test('work in a visible team outside the manager’s line is counted as left with the leaver', () => {
  const world = buildWorld();
  const { db, actors, units } = world;
  const rootBanker = randomUUID();
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, status, unit_id, created_at, updated_at)
     VALUES (?, ?, 'Root Banker', 'banker', 'active', ?, '2026-01-01', '2026-01-01')`,
  ).run(rootBanker, `${rootBanker}@cu.test`, units.root);
  const list = run(
    db,
    { id: rootBanker, name: 'Root Banker', role: 'banker' },
    'prospectList.create',
    { name: 'Root list' },
  ) as { id: string };
  const sight = loadSight(db, actors.northManager);
  assert.equal(canSee(db, sight, 'prospect_lists', list.id), true);
  assert.equal(leftWithLeaver(db, sight, rootBanker), 1);
  assert.equal(handoverItems(db, sight, rootBanker, null).prospectLists.length, 0);
});

test('a loan handed to a banker in another team follows the new officer and is visible to them', () => {
  const world = buildWorld();
  const { db, actors, units, work } = world;
  assert.equal(unitOf(world, 'loans', work.east.loan), units.east);
  run(db, ADMIN, 'user.handover', {
    fromId: actors.eastBanker.id,
    toId: actors.northBanker.id,
    include: ['loans'],
  });
  assert.equal(unitOf(world, 'loans', work.east.loan), units.north);
  assert.equal(canSee(db, loadSight(db, actors.northBanker), 'loans', work.east.loan), true);
});

test('a loan linked to a deal follows the deal when the deal moves in the same handover', () => {
  const world = buildWorld();
  const { db, actors, units, work } = world;
  db.prepare('UPDATE loans SET deal_id = ? WHERE id = ?').run(work.east.deal, work.east.loan);
  run(db, ADMIN, 'user.handover', {
    fromId: actors.eastBanker.id,
    toId: actors.northBanker.id,
    include: ['deals', 'loans'],
  });
  assert.equal(unitOf(world, 'deals', work.east.deal), units.north);
  assert.equal(unitOf(world, 'loans', work.east.loan), units.north);
});

test('a handover cannot deactivate the admin who runs it', () => {
  const world = buildWorld();
  const { db, actors } = world;
  const admin = { id: 'big-admin', name: 'Big Admin', role: 'admin' as const };
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, status, unit_id, created_at, updated_at)
     VALUES (?, 'big@cu.test', 'Big Admin', 'admin', 'active', ?, '2026-01-01', '2026-01-01')`,
  ).run(admin.id, world.units.root);
  const attempt = () =>
    run(db, admin, 'user.handover', {
      fromId: admin.id,
      toId: actors.northBanker.id,
      include: ['loans'],
      deactivate: true,
    });
  assert.equal(statusOf(attempt), 409);
  const status = db.prepare('SELECT status FROM users WHERE id = ?').get(admin.id) as {
    status: string;
  };
  assert.equal(status.status, 'active');
});
