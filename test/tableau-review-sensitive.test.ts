import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusOf } from './helpers.ts';
import {
  BOOK_HEADER,
  BOOK_VIEW,
  LOAN_HEADER,
  LOAN_VIEW,
  command,
  dump,
  newFeed,
  runRow,
  setup,
  sync,
  updateFeed,
} from './tableau-harness.ts';
import { listFeeds } from '../src/tableau/feeds.ts';

const TAIL = 'Gold,1,1,3,2026-11-01,Main';

function storedKeys(demo: ReturnType<typeof setup>, feedId: string): string[] {
  const rows = demo.db
    .prepare('SELECT key_text FROM tableau_rows WHERE feed_id = ? ORDER BY key_text')
    .all(feedId) as { key_text: string }[];
  return rows.map((row) => row.key_text);
}

test('a manager cell that holds a Social Security or account number is a row error and is stored nowhere', async () => {
  const demo = setup();
  const csv = [
    BOOK_HEADER,
    `M-1001,123-45-6789,${TAIL}`,
    `M-1003,acct 441002990012,${TAIL}`,
    `M-1005,tom.reyes@cu-demo.test,${TAIL}`,
  ].join('\n');
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(result.status, 'ok');
  const text = dump(demo.db);
  assert.ok(!text.includes('123-45-6789'));
  assert.ok(!text.includes('441002990012'));
  assert.ok(!result.message.includes('123-45-6789'));
  assert.deepEqual(storedKeys(demo, demo.bookId), ['M-1005']);
  assert.equal(runRow(demo.db, result.runId).errors, 2);
});

test('a member or loan number cell that looks sensitive is a row error and is stored nowhere', async () => {
  const demo = setup();
  const csv = [BOOK_HEADER, `123-45-6789,tom.reyes@cu-demo.test,${TAIL}`].join('\n');
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(result.status, 'ok');
  assert.ok(!dump(demo.db).includes('123-45-6789'));
  assert.deepEqual(storedKeys(demo, demo.bookId), []);
  const loans = [LOAN_HEADER, 'DL-1001,x,Priya Nair,"$1.00",2,2027-01-01'];
  loans.push('441002990012,x,Priya Nair,"$1.00",2,2027-01-01');
  const second = await sync(demo, demo.loanId, { [LOAN_VIEW]: loans.join('\n') });
  assert.equal(second.status, 'ok');
  assert.ok(!dump(demo.db).includes('441002990012'));
  assert.deepEqual(storedKeys(demo, demo.loanId), ['DL-1001']);
});

test('a plain key, manager or link column may not have a sensitive-looking header', () => {
  const demo = setup();
  const refused = (over: Record<string, unknown>) =>
    statusOf(() => command(demo, 'tableauFeed.create', newFeed(over)));
  assert.equal(refused({ keyColumn: 'Borrower Tax ID', keyKind: 'member_number' }), 400);
  assert.equal(refused({ keyColumn: 'Account Number', keyKind: 'loan_number' }), 400);
  assert.equal(refused({ rmColumn: 'RM SSN', role: 'rm_source' }), 400);
  const link = { keyColumn: 'Borrower Tax ID', keyKind: 'tax_id', linkKind: 'loan_number' };
  assert.equal(refused({ ...link, linkColumn: 'Account Number' }), 400);
  assert.equal(refused({ ...link, linkColumn: 'Loan Number' }), 0);
  const feed = listFeeds(demo.db).find((item) => item.id === demo.loanId);
  assert.ok(feed);
  const update = () => updateFeed(demo, demo.loanId, { rmColumn: 'Borrower Tax ID' });
  assert.equal(statusOf(update), 400);
});

test('a tax ID or account number feed may keep a key column that looks sensitive', () => {
  const demo = setup();
  const created = statusOf(() =>
    command(
      demo,
      'tableauFeed.create',
      newFeed({ keyColumn: 'Account Number', keyKind: 'account_number', name: 'Accounts' }),
    ),
  );
  assert.equal(created, 0);
});

test('number and money cells that are bare 9, 12 or 17 digit integers are dropped, counted and never quoted', async () => {
  const demo = setup();
  const csv = [
    BOOK_HEADER,
    `M-1001,priya.nair@cu-demo.test,Gold,441002990012,821040000,821040000,2026-11-01,Main`,
    `M-1003,priya.nair@cu-demo.test,Gold,"$1,000.00",12345678901234567,3,2026-11-01,Main`,
  ].join('\n');
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(result.status, 'ok');
  const text = dump(demo.db);
  for (const value of ['441002990012', '821040000', '12345678901234567']) {
    assert.ok(!text.includes(value), value);
  }
  assert.equal(runRow(demo.db, result.runId).errors, 4);
  assert.ok(!result.message.includes('821040000'));
  const kept = demo.db.prepare('SELECT count(*) AS n FROM client_facts').get() as { n: number };
  assert.ok(kept.n > 0);
});

test('ordinary numbers and dollar amounts are still kept', async () => {
  const demo = setup();
  const csv = `${BOOK_HEADER}\nM-1001,priya.nair@cu-demo.test,Gold,"$1,250,000.00",250000,4,2026-11-01,Main`;
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(runRow(demo.db, result.runId).errors, 0);
});

test('manager mappings and feed filter values are screened for sensitive numbers', () => {
  const demo = setup();
  const priya = (
    demo.db.prepare("SELECT id FROM users WHERE email = 'priya.nair@cu-demo.test'").get() as {
      id: string;
    }
  ).id;
  const map = (value: string) =>
    statusOf(() => command(demo, 'tableauRm.map', { value, userId: priya }));
  assert.equal(map('jane smith 123-45-6789'), 400);
  assert.equal(map('jane smith'), 0);
  const filter = (value: string) =>
    statusOf(() =>
      command(demo, 'tableauFeed.create', newFeed({ filters: [{ field: 'Region', value }] })),
    );
  assert.equal(filter('123-45-6789'), 400);
  assert.equal(filter('West'), 0);
  const named = statusOf(() =>
    command(
      demo,
      'tableauFeed.create',
      newFeed({ name: 'Accounts', keyColumn: 'Account Number', keyKind: 'account_number' }),
    ),
  );
  assert.equal(named, 0);
});

test('an over-long manager cell or key is a row error and the other rows are still applied', async () => {
  const demo = setup();
  const csv = [
    BOOK_HEADER,
    `M-1001,${'Jane Smith '.repeat(30)},${TAIL}`,
    `M-${'x'.repeat(250)},tom.reyes@cu-demo.test,${TAIL}`,
    `M-1005,tom.reyes@cu-demo.test,${TAIL}`,
  ].join('\n');
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(result.status, 'ok');
  assert.deepEqual(storedKeys(demo, demo.bookId), ['M-1005']);
  assert.equal(runRow(demo.db, result.runId).errors, 2);
});
