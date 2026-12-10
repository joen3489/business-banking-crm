import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { periodStartOf } from '../src/domain/forecast.ts';
import { MANAGER, count, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildTeams } from './sight-harness.ts';

test('goal.set and goal.remove need the version of an existing target, and a stale one answers 409', () => {
  const { db, actors } = buildTeams();
  const input = {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'quarter',
    periodStart: '2026-11-15',
    metric: 'booked_amount',
    target: 90_000_000,
  };
  const goal = run(db, actors.northManager, 'goal.set', input);
  const set = (target: number, version?: number) =>
    statusOf(() => run(db, actors.northManager, 'goal.set', { ...input, target }, version));
  assert.equal(set(1), 400);
  assert.equal(set(1, 7), 409);
  run(db, actors.northManager, 'goal.set', { ...input, target: 2 }, 1);
  assert.equal(set(5, 1), 409);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'goal.remove', { id: goal.id }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'goal.remove', { id: goal.id })),
    400,
  );
  assert.equal(count(db, 'goals'), 1);
});

test('the goal forms carry the versions they saw, and a stale save or removal answers 409', async () => {
  const world = buildTeams();
  const { db, actors } = world;
  const month = periodStartOf('month', configuredToday());
  const key = {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'month',
    periodStart: month,
    metric: 'calls',
  };
  const goal = run(db, actors.northManager, 'goal.set', { ...key, target: 40 });
  const client = await startClient(db);
  try {
    const drawn = (await client.get(actors.northManager, '/goals')).text;
    const versions = /name="versions" value="([^"]*)"/.exec(drawn)?.[1] ?? '';
    assert.match(versions, /=1$/);
    assert.ok(drawn.includes(`value="${goal.id}:1"`));
    const fields = {
      owner: `user:${actors.northBanker.id}`,
      metric: 'calls',
      period: 'month',
      periodStart: month,
      product: '',
      targetCount: '55',
      versions,
    };
    run(db, actors.northManager, 'goal.set', { ...key, target: 41 }, 1);
    assert.equal((await client.post(actors.northManager, '/goals', fields)).status, 409);
    const removal = { id: `${goal.id}:1` };
    assert.equal((await client.post(actors.northManager, '/goals/remove', removal)).status, 409);
    const fresh = (await client.get(actors.northManager, '/goals')).text;
    const current = /name="versions" value="([^"]*)"/.exec(fresh)?.[1] ?? '';
    const saved = await client.post(actors.northManager, '/goals', {
      ...fields,
      versions: current,
    });
    assert.equal(saved.status, 303);
    const row = db.prepare('SELECT target, version FROM goals WHERE id = ?').get(goal.id);
    assert.deepEqual([row?.target, row?.version], [55, 3]);
    const gone = await client.post(actors.northManager, '/goals/remove', { id: `${goal.id}:3` });
    assert.equal(gone.status, 303);
    assert.equal(count(db, 'goals'), 0);
  } finally {
    client.close();
  }
});
