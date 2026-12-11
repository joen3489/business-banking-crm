import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { STALE_GUARD_MIN_ROWS } from '../src/commands/tableau-runs.ts';
import { isRmSetInTableau } from '../src/tableau/lock.ts';
import { KEEP_RUNS, pruneTableau, staleDays } from '../src/tableau/prune.ts';
import {
  BOOK_HEADER,
  BOOK_VIEW,
  companyOfMember,
  runRow,
  scalar,
  setup,
  sync,
} from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const TOM = 'tom.reyes@cu-demo.test';
const TAIL = 'Gold,1,1,3,2026-11-01,Main';

const only = (...members: string[]) =>
  [BOOK_HEADER, ...members.map((member) => `${member},${TOM},${TAIL}`)].join('\n');

function membersBut(demo: Demo, left: string): string[] {
  const rows = demo.db
    .prepare('SELECT key_text FROM tableau_rows WHERE feed_id = ? AND key_text <> ?')
    .all(demo.bookId, left) as { key_text: string }[];
  return rows.map((row) => row.key_text);
}

function staleOf(demo: Demo, member: string): unknown {
  const sql = 'SELECT stale_at FROM tableau_rows WHERE key_text = ?';
  return scalar(demo.db, sql, member);
}

test('a successful run marks the rows it did not see as stale, and they stop showing on the company page', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyOfMember(demo.db, 'M-1002');
  const app = await startApp(demo);
  try {
    const priya = await app.signIn('priya');
    const before = await (await app.get(priya, `/companies/${company}`)).text();
    assert.match(before, /Book of business \(Tableau\)/);
    const result = await sync(demo, demo.bookId, {
      [BOOK_VIEW]: only(...membersBut(demo, 'M-1002')),
    });
    assert.equal(result.status, 'ok');
    assert.equal(staleOf(demo, 'M-1001'), null);
    assert.notEqual(staleOf(demo, 'M-1002'), null);
    assert.match(String(runRow(demo.db, result.runId).message), /1 rows were not in the report/);
    const after = await (await app.get(priya, `/companies/${company}`)).text();
    assert.doesNotMatch(after, /Book of business \(Tableau\)/);
    assert.match(after, /Not in the last Tableau sync/);
  } finally {
    app.close();
  }
});

test('a report that lost more than half its rows marks nothing stale and says so', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const live = Number(
    scalar(demo.db, 'SELECT count(*) FROM tableau_rows WHERE feed_id = ?', demo.bookId),
  );
  assert.ok(live >= STALE_GUARD_MIN_ROWS + 1, 'the demo book is big enough to test the guard');
  for (const csv of [only('M-1001'), BOOK_HEADER]) {
    const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
    assert.equal(result.status, 'ok');
    assert.equal(
      scalar(demo.db, 'SELECT count(*) FROM tableau_rows WHERE stale_at IS NOT NULL'),
      0,
    );
    assert.match(String(runRow(demo.db, result.runId).message), /none were marked stale/);
  }
  assert.equal(staleOf(demo, 'M-1002'), null);
});

test('a partial run marks nothing stale', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  demo.db.exec(
    `CREATE TRIGGER stop_here BEFORE INSERT ON tableau_rows WHEN NEW.key_text = 'X-401'
     BEGIN SELECT RAISE(ABORT, 'stop'); END`,
  );
  const extra = Array.from({ length: 402 }, (_unused, index) => `X-${index},${TOM},${TAIL}`);
  const csv = [only('M-1001'), ...extra].join('\n');
  const quiet = console.error;
  console.error = () => undefined;
  try {
    const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
    assert.equal(result.status, 'partial');
  } finally {
    console.error = quiet;
  }
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rows WHERE stale_at IS NOT NULL'), 0);
});

test('the manager lock lapses when the row that set it goes stale, and returns with the row', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyOfMember(demo.db, 'M-1002');
  assert.equal(isRmSetInTableau(demo.db, company), true);
  await sync(demo, demo.bookId, { [BOOK_VIEW]: only(...membersBut(demo, 'M-1002')) });
  assert.equal(isRmSetInTableau(demo.db, company), false);
  await sync(demo, demo.bookId);
  assert.equal(staleOf(demo, 'M-1002'), null);
  assert.equal(isRmSetInTableau(demo.db, company), true);
});

test('housekeeping deletes stale rows and their facts after the days set, and keeps source records', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  await sync(demo, demo.bookId, { [BOOK_VIEW]: only(...membersBut(demo, 'M-1002')) });
  const sources = scalar(demo.db, 'SELECT count(*) FROM source_records');
  const company = companyOfMember(demo.db, 'M-1002');
  const facts = (id: string) =>
    scalar(demo.db, 'SELECT count(*) FROM client_facts WHERE company_id = ?', id);
  assert.ok(Number(facts(company)) > 0);
  pruneTableau(demo.db, {});
  assert.notEqual(staleOf(demo, 'M-1002'), undefined, 'still within 30 days');
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
  demo.db.prepare('UPDATE tableau_rows SET stale_at = ? WHERE stale_at IS NOT NULL').run(old);
  pruneTableau(demo.db, {});
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rows'), 14, 'only M-1002 was deleted');
  assert.equal(staleOf(demo, 'M-1002'), undefined);
  assert.equal(facts(company), 0);
  assert.ok(Number(facts(companyOfMember(demo.db, 'M-1001'))) > 0);
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM source_records'), sources);
});

test('CRM_TABLEAU_STALE_DAYS sets the grace period; a bad value means 30', () => {
  assert.equal(staleDays({}), 30);
  assert.equal(staleDays({ CRM_TABLEAU_STALE_DAYS: '7' }), 7);
  for (const bad of ['0', '-3', 'soon', '2.5', '']) {
    assert.equal(staleDays({ CRM_TABLEAU_STALE_DAYS: bad }), 30, bad);
  }
});

test('housekeeping keeps the newest 200 runs of each feed and nothing points at a deleted run', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId);
  const batch = String(
    scalar(demo.db, 'SELECT batch_id FROM tableau_runs WHERE feed_id = ?', demo.bookId),
  );
  const insert = demo.db.prepare(
    `INSERT INTO tableau_runs (id, feed_id, batch_id, trigger, status, started_at, finished_at)
     VALUES (?, ?, ?, 'schedule', 'ok', ?, ?)`,
  );
  for (let index = 0; index < 250; index += 1) {
    const at = new Date(Date.UTC(2020, 0, 1) + index * 60_000).toISOString();
    insert.run(randomUUID(), demo.bookId, batch, at, at);
  }
  const count = (feed: string) =>
    Number(scalar(demo.db, 'SELECT count(*) FROM tableau_runs WHERE feed_id = ?', feed));
  assert.equal(count(demo.bookId), 251);
  const loanRuns = count(demo.loanId);
  pruneTableau(demo.db, {});
  assert.equal(count(demo.bookId), KEEP_RUNS);
  assert.equal(count(demo.loanId), loanRuns);
  assert.deepEqual(demo.db.prepare('PRAGMA foreign_key_check').all(), []);
  const newest = scalar(
    demo.db,
    'SELECT max(started_at) FROM tableau_runs WHERE feed_id = ?',
    demo.bookId,
  );
  assert.ok(String(newest) > '2021');
});
