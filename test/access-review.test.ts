import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessReviewPeople, lastAccessReview } from '../src/domain/access-review.ts';
import { ADMIN, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { addLink, buildTeams } from './sight-harness.ts';

const LONG_AGO = '2026-01-02T10:00:00.000Z';

test('the access review lists everyone with role, team, walls seen into and an inactive flag', async () => {
  const { db, actors, units } = buildTeams();
  addLink(db, units.north, units.east, 'share');
  db.prepare('UPDATE users SET last_sign_in_at = ?, created_at = ? WHERE id = ?').run(
    LONG_AGO,
    LONG_AGO,
    actors.southBanker.id,
  );
  db.prepare('UPDATE users SET last_sign_in_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    actors.northBanker.id,
  );
  const people = accessReviewPeople(db, new Date().toISOString());
  const byId = new Map(people.map((person) => [person.id, person]));
  assert.deepEqual(byId.get(actors.northBanker.id)?.walls, ['East']);
  assert.deepEqual(byId.get(actors.southBanker.id)?.walls, []);
  assert.deepEqual(byId.get(actors.eastBanker.id)?.walls, [], 'their own wall is their team');
  assert.deepEqual(byId.get(ADMIN.id)?.walls, ['Every team']);
  assert.equal(byId.get(actors.southBanker.id)?.inactive, true);
  assert.equal(byId.get(actors.northBanker.id)?.inactive, false);
  assert.equal(byId.get(actors.eastBanker.id)?.inactive, false, 'created today, never signed in');

  const client = await startClient(db);
  try {
    const page = await client.get(ADMIN, '/admin/access-review');
    assert.equal(page.status, 200);
    assert.match(page.text, /Not reviewed yet/);
    assert.match(page.text, /Inactive over 90 days/);
    assert.match(page.text, /south-banker/);
    const csv = await client.get(ADMIN, '/admin/access-review.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.text, /^Name,Email,Role,Team,Status,Sees into walled teams/);
    assert.match(csv.text, /south-banker,[^\r\n]*,Yes\r\n/);
  } finally {
    client.close();
  }
});

test('Mark reviewed writes "Reviewed by" to the audit log and shows it at the top', async () => {
  const { db } = buildTeams();
  const client = await startClient(db);
  try {
    const posted = await client.post(ADMIN, '/admin/access-review', { note: 'Quarterly check' });
    assert.equal(posted.status, 303);
    assert.equal(posted.location, '/admin/access-review?saved=log');
    const last = lastAccessReview(db);
    assert.equal(last?.reviewedBy, ADMIN.name);
    assert.equal(last?.note, 'Quarterly check');
    const page = await client.get(ADMIN, '/admin/access-review?saved=log');
    assert.match(page.text, /Reviewed by Test Admin, on <time/);
    assert.match(page.text, /Note: Quarterly check/);
    const audit = await client.get(ADMIN, '/admin/audit?show=admin');
    assert.match(audit.text, /Reviewed who has access/);
  } finally {
    client.close();
  }
});

test('managers, bankers and analysts are refused the access review (403), Special Assets included', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  try {
    const people = [
      actors.northManager,
      actors.eastManager,
      actors.northBanker,
      actors.northAnalyst,
    ];
    for (const actor of people) {
      for (const path of ['/admin/access-review', '/admin/access-review.csv']) {
        const reply = await client.get(actor, path);
        assert.equal(reply.status, 403, `${actor.name} ${path}`);
        assert.doesNotMatch(reply.text, /east-banker/);
      }
      const posted = await client.post(actor, '/admin/access-review', { note: 'x' });
      assert.equal(posted.status, 403, actor.name);
    }
    assert.equal(lastAccessReview(db), null);
    assert.equal(
      statusOf(() => run(db, actors.northManager, 'accessReview.mark', {})),
      403,
    );
  } finally {
    client.close();
  }
});
