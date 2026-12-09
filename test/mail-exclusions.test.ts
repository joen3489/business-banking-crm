import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANALYST, BANKER, OTHER_BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';

test('exclusion commands: normalised, validated, unique, own user only', () => {
  const db = freshDatabase();
  const added = run(db, BANKER, 'mailExclusion.add', { value: ' @Example.COM ' });
  run(db, BANKER, 'mailExclusion.add', { value: 'Friend@Example.com' });
  const rows = db.prepare('SELECT kind, value FROM mail_exclusions ORDER BY kind').all();
  assert.deepEqual(
    rows.map((row) => `${row.kind}:${row.value}`),
    ['address:friend@example.com', 'domain:example.com'],
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'mailExclusion.add', { value: 'example.com' })),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'mailExclusion.add', { value: 'not valid' })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'mailExclusion.add', { value: 'a.example' })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'mailExclusion.remove', { id: added.id })),
    404,
  );
  assert.equal(count(db, 'mail_exclusions'), 2);
  run(db, OTHER_BANKER, 'mailExclusion.add', { value: 'example.com' });
  run(db, BANKER, 'mailExclusion.remove', { id: added.id });
  assert.equal(count(db, 'mail_exclusions'), 2);
});

test('storeMessages and recordSync refuse anyone but the mail system actor', () => {
  const db = freshDatabase();
  const input = {
    connectionId: 'x',
    folder: 'inbox',
    messages: [],
    deltaLink: null,
    staffDomains: [],
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'mail.storeMessages', input)),
    403,
  );
  const record = {
    id: 'x',
    leaseToken: 't',
    ok: true,
    error: null,
    nextAttemptAt: null,
    countFailure: false,
    backfillDone: true,
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'mail.recordSync', record)),
    403,
  );
});
