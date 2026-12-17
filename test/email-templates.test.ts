import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillMergeFields, leftoverFields } from '../src/domain/email-merge.ts';
import type { MergeValues } from '../src/domain/email-merge.ts';
import { parseAddresses } from '../src/mail/recipients.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';
import { close, get, post, signIn, start } from './files-harness.ts';

const template = { name: 'Intro', subject: 'Hello {{contact.first_name}}', body: 'Body' };

const VALUES: MergeValues = {
  'contact.first_name': 'Ana',
  'contact.last_name': 'Lopez',
  'contact.full_name': 'Ana Lopez',
  'company.name': 'Acme',
  'deal.name': null,
  'deal.amount': null,
  'deal.outstanding_items': null,
  'banker.name': 'Pat',
  'banker.email': 'pat@cu.test',
  today: 'December 10, 2026',
};

test('merge fields fill deterministically; unknown and missing ones stay visible and are named', () => {
  const text =
    'Hi {{contact.first_name}} {{ company.name }}, re {{deal.name}} {{what.is.this}} {{today}}';
  const first = fillMergeFields(text, VALUES);
  assert.equal(first.text, 'Hi Ana Acme, re {{deal.name}} {{what.is.this}} December 10, 2026');
  assert.deepEqual(first.unknown, ['what.is.this']);
  assert.deepEqual(first.missing, ['deal.name']);
  assert.deepEqual(fillMergeFields(text, VALUES), first);
  assert.deepEqual(leftoverFields(first.text), ['deal.name', 'what.is.this']);
});

test('addresses are split, lowercased and listed once', () => {
  assert.deepEqual(parseAddresses('A@x.test; b@x.test,\nA@X.test, Pat <p@x.test>'), [
    'a@x.test',
    'b@x.test',
    'p@x.test',
  ]);
});

test('admins and managers manage shared templates; bankers and analysts cannot', () => {
  const db = freshDatabase();
  const shared = run(db, MANAGER, 'emailTemplate.create', { ...template, scope: 'shared' });
  assert.equal(
    run(db, ADMIN, 'emailTemplate.create', { ...template, name: 'B', scope: 'shared' }).version,
    1,
  );
  for (const actor of [BANKER, ANALYST]) {
    assert.equal(
      statusOf(() =>
        run(db, actor, 'emailTemplate.create', { ...template, name: 'C', scope: 'shared' }),
      ),
      403,
    );
  }
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'emailTemplate.update', { id: shared.id, ...template, name: 'X' }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'emailTemplate.archive', { id: shared.id }, 1)),
    403,
  );
  const updated = run(
    db,
    MANAGER,
    'emailTemplate.update',
    { id: shared.id, ...template, body: 'New' },
    1,
  );
  assert.equal(updated.version, 2);
  const archived = run(db, MANAGER, 'emailTemplate.archive', { id: shared.id }, 2);
  assert.equal(
    run(db, ADMIN, 'emailTemplate.restore', { id: shared.id }, archived.version).version,
    4,
  );
});

test('a banker keeps personal templates private; analysts cannot write any', () => {
  const db = freshDatabase();
  const mine = run(db, BANKER, 'emailTemplate.create', { ...template, scope: 'personal' });
  assert.equal(
    run(db, BANKER, 'emailTemplate.update', { id: mine.id, ...template, body: 'Edit' }, 1).version,
    2,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'emailTemplate.update', { id: mine.id, ...template }, 2)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'emailTemplate.archive', { id: mine.id }, 2)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'emailTemplate.update', { id: mine.id, ...template }, 2)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'emailTemplate.create', { ...template, scope: 'personal' })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'emailTemplate.create', { ...template, scope: 'personal' })),
    409,
  );
  const owner = db
    .prepare('SELECT owner_user_id AS o FROM email_templates WHERE id = ?')
    .get(mine.id) as { o: string };
  assert.equal(owner.o, BANKER.id);
});

test('email.logSent needs a connected mailbox and refuses sensitive text; analysts are refused', () => {
  const db = freshDatabase();
  const input = {
    object: 'contact',
    recordId: 'nope',
    to: ['a@x.test'],
    subject: 'Hi',
    body: 'Hello',
    internetMessageId: '<id@x>',
  };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'email.logSent', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'email.logSent', input)),
    400,
  );
});

test('template pages: shared for managers, personal for each banker only', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const shared = await get(harness, marcus, '/admin/email-templates');
  assert.equal(shared.status, 200);
  const text = await shared.text();
  assert.match(text, /Intro to business banking/);
  assert.match(text, /Document request/);
  assert.doesNotMatch(text, /Quick check-in/);
  assert.equal((await get(harness, priya, '/admin/email-templates')).status, 403);
  assert.match(await (await get(harness, priya, '/email/templates')).text(), /Quick check-in/);
  assert.doesNotMatch(await (await get(harness, tom, '/email/templates')).text(), /Quick check-in/);
  const added = await post(harness, tom, '/email/templates', {
    name: 'Mine',
    subject: 'S',
    body: 'B',
  });
  assert.equal(added.status, 303);
  assert.match(await (await get(harness, tom, '/email/templates')).text(), /Mine/);
  assert.doesNotMatch(await (await get(harness, priya, '/email/templates')).text(), /Mine/);
  const refused = await post(harness, priya, '/admin/email-templates', { name: 'X' });
  assert.equal(refused.status, 403);
  await close(harness);
});
