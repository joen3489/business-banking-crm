import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { listFeeds } from '../src/tableau/feeds.ts';
import { abandonStaleRuns, isDue } from '../src/tableau/runner.ts';
import { PARTIAL_MESSAGE } from '../src/tableau/sync.ts';
import {
  BOOK_HEADER,
  BOOK_VIEW,
  companyOfMember,
  ownerEmailOf,
  runRow,
  scalar,
  setup,
  sync,
  updateFeed,
} from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const TOM = 'tom.reyes@cu-demo.test';
const TAIL = 'Gold,1,1,3,2026-11-01,Main';

test('a failure after some chunks were committed is a partial run with the true counts', async () => {
  const demo = setup();
  demo.db.exec(
    `CREATE TRIGGER stop_here BEFORE INSERT ON tableau_rows WHEN NEW.key_text = 'X-401'
     BEGIN SELECT RAISE(ABORT, 'stop'); END`,
  );
  const good = Array.from({ length: 400 }, (_unused, index) => `X-${index},${TOM},${TAIL}`);
  const csv = [BOOK_HEADER, `M-1002,${TOM},${TAIL}`, ...good, `X-401,${TOM},${TAIL}`].join('\n');
  const originalError = console.error;
  console.error = () => undefined;
  let result;
  try {
    result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  } finally {
    console.error = originalError;
  }
  assert.equal(result.status, 'partial');
  assert.ok(result.message.startsWith(PARTIAL_MESSAGE));
  const run = runRow(demo.db, result.runId);
  assert.equal(run.status, 'partial');
  assert.equal(run.rows_read, 402);
  assert.equal(run.changed, 400);
  assert.equal(run.rm_changed, 1);
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rows'), 400);
  assert.equal(ownerEmailOf(demo.db, companyOfMember(demo.db, 'M-1002')), TOM);
  const app = await startApp(demo);
  try {
    const admin = await app.signIn('dana');
    const page = await (await app.get(admin, `/admin/tableau/feeds/${demo.bookId}`)).text();
    assert.match(page, /Partial/);
    assert.match(page, /Stopped partway/);
  } finally {
    app.close();
  }
});

test('a failure before any chunk was committed is a failed run with zero counts', async () => {
  const demo = setup();
  demo.db.exec(
    `CREATE TRIGGER stop_here BEFORE INSERT ON tableau_rows BEGIN SELECT RAISE(ABORT, 'stop'); END`,
  );
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const result = await sync(demo, demo.bookId);
    assert.equal(result.status, 'failed');
    assert.equal(runRow(demo.db, result.runId).changed, 0);
  } finally {
    console.error = originalError;
  }
});

test('a report with a column the feed reads twice stops the run, naming it, and keeps nothing', async () => {
  const demo = setup();
  const csv = `${BOOK_HEADER},Member Number\nM-1002,${TOM},${TAIL},M-1001`;
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /"Member Number" more than once/);
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_rows'), 0);
});

test('a sync that cannot even start does not leave the feed marked as running', async () => {
  const demo = setup();
  demo.db.exec(
    `CREATE TRIGGER no_runs BEFORE INSERT ON tableau_runs BEGIN SELECT RAISE(ABORT, 'stop'); END`,
  );
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const first = await sync(demo, demo.bookId);
    assert.equal(first.status, 'failed');
  } finally {
    console.error = originalError;
  }
  demo.db.exec('DROP TRIGGER no_runs');
  const second = await sync(demo, demo.bookId);
  assert.equal(second.status, 'ok');
});

test('at startup a run still marked running is marked failed', () => {
  const demo = setup();
  const feed = demo.bookId;
  insertRun(demo.db, feed, 'running', '2026-12-11T10:00:00.000Z', 'schedule');
  abandonStaleRuns(demo.db);
  const run = demo.db.prepare('SELECT status, message, finished_at FROM tableau_runs').get();
  assert.equal(run?.status, 'failed');
  assert.equal(run?.message, 'Stopped when the CRM restarted');
  assert.ok(run?.finished_at);
  abandonStaleRuns(demo.db);
});

test('a fact is dated in the configured time zone, not the UTC date', async () => {
  const demo = setup();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T03:30:00Z') });
  try {
    await sync(demo, demo.bookId);
  } finally {
    mock.timers.reset();
  }
  assert.equal(scalar(demo.db, 'SELECT max(as_of) FROM client_facts'), '2026-12-10');
});

test('run times on the feed page are shown in the configured time zone', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  demo.db.prepare("UPDATE tableau_runs SET started_at = '2026-12-11T03:30:00.000Z'").run();
  const app = await startApp(demo);
  try {
    const admin = await app.signIn('dana');
    const page = await (await app.get(admin, `/admin/tableau/feeds/${demo.bookId}`)).text();
    assert.match(page, /Dec 10(, \d{4})?, 10:30 PM/);
    const home = await (await app.get(admin, '/admin/tableau')).text();
    assert.match(home, /Dec 10(, \d{4})?, 10:30 PM/);
  } finally {
    app.close();
  }
});

function insertRun(
  db: DatabaseSync,
  feedId: string,
  status: string,
  startedAt: string,
  trigger = 'schedule',
) {
  const batch = randomUUID();
  db.prepare(
    `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
     VALUES (?, 'x', 'tableau', ?, 'failed', 'system:tableau')`,
  ).run(batch, startedAt);
  db.prepare(
    `INSERT INTO tableau_runs (id, feed_id, batch_id, trigger, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), feedId, batch, trigger, status, startedAt);
}

test('a scheduled run that failed is retried once later that day; finished runs are done', () => {
  const now = new Date('2026-12-11T20:00:00Z');
  const cases: [string, string[][], boolean][] = [
    ['nothing ran yet', [], true],
    ['one failure hours ago', [['failed', '2026-12-11T14:00:00.000Z']], true],
    ['one failure a moment ago', [['failed', '2026-12-11T19:50:00.000Z']], false],
    [
      'two failures',
      [
        ['failed', '2026-12-11T14:00:00.000Z'],
        ['failed', '2026-12-11T16:00:00.000Z'],
      ],
      false,
    ],
    ['a good run', [['ok', '2026-12-11T11:00:00.000Z']], false],
    ['a partial run', [['partial', '2026-12-11T11:00:00.000Z']], false],
    [
      'a failure then a good run',
      [
        ['failed', '2026-12-11T11:00:00.000Z'],
        ['ok', '2026-12-11T14:00:00.000Z'],
      ],
      false,
    ],
    ['yesterday failed', [['failed', '2026-12-10T14:00:00.000Z']], true],
  ];
  for (const [label, runs, due] of cases) {
    const demo = setup();
    const feed = listFeeds(demo.db).find((item) => item.id === demo.bookId);
    assert.ok(feed);
    const daily = { ...feed, sync_daily: 1, sync_time: '06:15', skip_non_working: 0, active: 1 };
    for (const [status, startedAt] of runs) {
      insertRun(demo.db, demo.bookId, status ?? '', startedAt ?? '');
    }
    assert.equal(isDue(demo.db, daily, now), due, label);
  }
});

test('Sync now refuses a paused feed with a plain sentence', async () => {
  const demo = setup();
  updateFeed(demo, demo.bookId, { active: false });
  const app = await startApp(demo);
  try {
    const admin = await app.signIn('dana');
    const response = await app.post(admin, `/admin/tableau/feeds/${demo.bookId}/sync`);
    assert.equal(response.status, 409);
    assert.match(await response.text(), /paused/);
    assert.equal(scalar(demo.db, 'SELECT count(*) FROM tableau_runs'), 0);
  } finally {
    app.close();
  }
});
