import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { sightOf, ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { visibleSql } from '../src/auth/scope.ts';
import { ADMIN, run, statusOf } from './helpers.ts';
import { buildWorld } from './sight-world.ts';

type World = ReturnType<typeof buildWorld>;

function versionOf(world: World, id: string): number {
  const row = world.db.prepare('SELECT version FROM companies WHERE id = ?').get(id);
  return (row as { version: number }).version;
}

function dealsSeen(world: World, viewer: Actor, companyId: string): number {
  const sight = sightOf(world.db, viewer);
  const sql = `SELECT count(*) AS n FROM deals d WHERE d.company_id = ? AND ${visibleSql(sight, 'deals', 'd')}`;
  return (world.db.prepare(sql).get(companyId) as { n: number }).n;
}

test('a manager cannot merge a company that carries a team they cannot see', () => {
  const world = buildWorld();
  const { db, actors, companyId } = world;
  const target = run(db, ADMIN, 'company.create', { legalName: 'Merge Target LLC' });
  const input = { survivorId: target.id, loserId: companyId };
  const attempt = () =>
    run(db, actors.northManager, 'company.merge', input, versionOf(world, target.id));
  assert.equal(statusOf(attempt), 403);
  assert.equal(dealsSeen(world, ADMIN, companyId), 3);
  assert.equal(
    (
      db.prepare('SELECT merged_into_id FROM companies WHERE id = ?').get(companyId) as Record<
        string,
        unknown
      >
    ).merged_into_id,
    null,
  );
});

test('after an admin merges, every deal keeps its own team and the walls still hold', () => {
  const world = buildWorld();
  const { db, actors, companyId } = world;
  const target = run(db, ADMIN, 'company.create', { legalName: 'Merge Target LLC' });
  const stamps = db.prepare('SELECT id, unit_id FROM deals ORDER BY id').all();
  const input = { survivorId: target.id, loserId: companyId };
  const done = run(db, ADMIN, 'company.merge', input, versionOf(world, target.id)) as unknown as {
    mergeId: string;
  };
  assert.deepEqual(db.prepare('SELECT id, unit_id FROM deals ORDER BY id').all(), stamps);
  assert.equal(dealsSeen(world, ADMIN, target.id), 3);
  assert.equal(dealsSeen(world, actors.northBanker, target.id), 2);
  assert.equal(dealsSeen(world, actors.southBanker, target.id), 2);
  assert.equal(dealsSeen(world, actors.eastBanker, target.id), 1);
  const east = db.prepare('SELECT unit_id FROM deals WHERE id = ?').get(world.deals.east);
  assert.notEqual((east as { unit_id: string }).unit_id, ROOT_UNIT_ID);
  assert.equal(
    statusOf(() => run(db, actors.northManager, 'company.undoMerge', { id: done.mergeId })),
    403,
  );
});
