import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';

test('the analyst audit report leaves out walled teams: their rows and their names in the filter', async () => {
  const world = buildWorld();
  const { db, actors } = world;
  run(
    db,
    ADMIN,
    'accessSettings.update',
    { id: 'main', analystsReadAudit: true, csvManager: true, csvBanker: true, csvAnalyst: true },
    1,
  );
  run(db, actors.eastManager, 'goal.set', {
    ownerType: 'user',
    ownerId: actors.eastBanker.id,
    period: 'quarter',
    periodStart: '2026-10-01',
    metric: 'booked_amount',
    target: 987_654_300,
  });
  const client = await startClient(db);
  try {
    const text = (await client.get(actors.northAnalyst, '/admin/audit')).text;
    assert.doesNotMatch(text, /<code>goal\.set<\/code>/);
    assert.doesNotMatch(text, /9,876,543/);
    assert.doesNotMatch(text, new RegExp(`value="${actors.eastBanker.id}"`));
    assert.doesNotMatch(text, new RegExp(`value="${actors.eastManager.id}"`));
    assert.match(text, new RegExp(`value="${actors.northBanker.id}"`));
    const admin = (await client.get(ADMIN, '/admin/audit')).text;
    assert.match(admin, /<code>goal\.set<\/code>/);
    assert.match(admin, new RegExp(`value="${actors.eastManager.id}"`));
  } finally {
    client.close();
  }
});
