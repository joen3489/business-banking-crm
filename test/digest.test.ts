import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDigest } from '../src/digest/content.ts';
import { runDigests } from '../src/digest/runner.ts';
import { runCommand } from '../src/commands/index.ts';
import { demoRuntime, connectDemoOutlook } from '../src/demo/runtime.ts';
import { digestPage } from '../src/http/pages/digest.ts';
import { AppError } from '../src/errors.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import { sendCalls, world } from './sequence-harness.ts';
import type { World } from './sequence-harness.ts';
import { buildTeams, crawl } from './sight-harness.ts';
import { startClient } from './sight-client.ts';
import { randomUUID } from 'node:crypto';

const MONDAY_730 = '2026-12-14T12:30:00Z';
const TODAY = '2026-12-14';
const ORIGIN = 'https://crm.example.test';

/** The harness's sender deps with the CRM's public address, as the server passes them. */
function depsOf(w: World) {
  return { ...w.deps, origin: ORIGIN, clock: () => w.clock.now };
}

function setPreference(w: World, who: World['priya'], input: Record<string, unknown>) {
  const row = w.db.prepare('SELECT version FROM digest_preferences WHERE id = ?').get(who.id) as
    { version: number } | undefined;
  return runCommand(w.db, who, {
    command: 'digest.setPreference',
    idempotencyKey: randomUUID(),
    input: { id: who.id, enabled: true, sendHour: 7, mondaySummary: false, ...input },
    expectedVersion: row?.version,
  });
}

async function withTask(start = MONDAY_730) {
  const w = await world(start);
  const companyId = w.seed.companies[0]!;
  run(w.db, w.priya, 'task.create', { title: 'Call back about the line', companyId, dueOn: TODAY });
  return w;
}

test('a digest is off until the person turns it on, and the command is versioned', () => {
  const db = freshDatabase();
  assert.equal(db.prepare('SELECT count(*) AS n FROM digest_preferences').get()?.n, 0);
  const first = runCommand(db, BANKER, {
    command: 'digest.setPreference',
    idempotencyKey: randomUUID(),
    input: { id: BANKER.id, enabled: true, sendHour: 8 },
  }) as { version: number };
  assert.equal(first.version, 1);
  const saved = db.prepare('SELECT * FROM digest_preferences WHERE id = ?').get(BANKER.id);
  assert.equal(saved?.enabled, 1);
  assert.equal(saved?.send_hour, 8);
  assert.throws(
    () =>
      runCommand(db, BANKER, {
        command: 'digest.setPreference',
        idempotencyKey: randomUUID(),
        input: { id: BANKER.id, enabled: false, sendHour: 7 },
      }),
    (error: unknown) => error instanceof AppError && error.status === 400,
    'a change needs the version',
  );
});

test('nobody changes another person setting, and the hour and roles are limited', () => {
  const db = freshDatabase();
  const ask = (actor: typeof BANKER, input: Record<string, unknown>) =>
    runCommand(db, actor, {
      command: 'digest.setPreference',
      idempotencyKey: randomUUID(),
      input: { enabled: true, sendHour: 7, ...input },
    });
  assert.throws(() => ask(BANKER, { id: OTHER_BANKER.id }), { status: 404 });
  assert.throws(() => ask(BANKER, { id: BANKER.id, sendHour: 9 }), { status: 400 });
  assert.throws(() => ask(ANALYST, { id: ANALYST.id }), { status: 403 });
  assert.throws(() => ask(BANKER, { id: BANKER.id, mondaySummary: true }), { status: 403 });
  assert.ok(ask(MANAGER, { id: MANAGER.id, mondaySummary: true }));
  assert.equal(db.prepare('SELECT count(*) AS n FROM digest_preferences').get()?.n, 1);
});

test('the preview holds only what the banker can see: a walled team deal never appears', async () => {
  const fixture = buildTeams();
  const { db, actors, companyId, deals } = fixture;
  const banker = actors.northBanker;
  // Every deal is past its grace period, so both would be listed as stuck if seen.
  db.prepare("UPDATE deals SET created_at = '2020-01-01T00:00:00.000Z'").run();
  // East's deal and task end up owned by a North banker without moving into North's sight.
  db.prepare('UPDATE deals SET owner_id = ? WHERE id = ?').run(banker.id, deals.east);
  db.prepare(
    `INSERT INTO deal_events (deal_id, kind, status, owner_id, actor_id, human, at)
     VALUES (?, 'owner', 'open', ?, ?, 1, '2026-12-13T15:00:00.000Z')`,
  ).run(deals.east, banker.id, actors.eastManager.id);
  run(db, actors.eastBanker, 'task.create', {
    title: 'East secret task',
    dealId: deals.east,
    companyId,
    dueOn: '2020-01-01',
  });
  db.prepare('UPDATE tasks SET owner_id = ? WHERE title = ?').run(banker.id, 'East secret task');
  const digest = buildDigest(db, banker, TODAY, new Date(MONDAY_730));
  const text = JSON.stringify(digest);
  assert.match(text, /North deal/, 'their own deal is there');
  assert.doesNotMatch(text, /East deal|East secret task/);
  const pages = await crawl(db, banker, ['/me/digest']);
  assert.equal(pages['/me/digest']?.status, 200);
  assert.match(pages['/me/digest']!.text, /North deal/);
  assert.doesNotMatch(pages['/me/digest']!.text, /East deal|East secret task/);
});

test('with nothing to show the preview says so, and a demo page says it is not sent', () => {
  const db = freshDatabase();
  const empty = buildDigest(db, BANKER, TODAY, new Date(MONDAY_730));
  assert.equal(empty.count, 0);
  const page = digestPage(
    BANKER,
    undefined,
    { demo: true, problem: null, connectLink: false },
    empty,
  );
  const text = page.toString();
  assert.match(text, /Nothing needs you today\./);
  assert.match(text, /Demo: digests are shown here instead of sent\./);
  assert.doesNotMatch(text, /name="mondaySummary"/, 'a banker is not offered the Monday summary');
  assert.doesNotMatch(text, /checked/, 'off by default');
});

test('a digest goes out once a day, and a restart or a second pass never sends it again', async () => {
  const w = await withTask();
  setPreference(w, w.priya, {});
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 1);
  assert.equal(sendCalls(w.calls), 1);
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0);
  // A restart: fresh deps over the same database.
  const restarted = { ...depsOf(w), clock: () => new Date('2026-12-14T14:00:00Z') };
  assert.equal((await runDigests(w.db, restarted)).sent, 0);
  assert.equal(sendCalls(w.calls), 1);
  const rows = w.db.prepare('SELECT * FROM digest_sends').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, 'sent');
  const audit = w.db
    .prepare("SELECT after_json FROM audit_log WHERE command = 'digest.claimSend'")
    .all();
  assert.equal(audit.length, 1);
  assert.doesNotMatch(String(audit[0]?.after_json), /@|Call back/, 'ids and counts only');
  w.clock.now = new Date('2026-12-15T12:30:00Z');
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 1, 'the next weekday sends again');
});

test('nothing is sent with sending off, before the hour, at the weekend or when not opted in', async () => {
  const w = await withTask();
  setPreference(w, w.priya, { sendHour: 8 });
  const off = { ...depsOf(w), send: false };
  assert.equal((await runDigests(w.db, off)).sent, 0);
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0, 'half past seven is before eight');
  w.clock.now = new Date('2026-12-12T13:30:00Z');
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0, 'not on a Saturday');
  setPreference(w, w.priya, { enabled: false });
  w.clock.now = new Date('2026-12-14T13:30:00Z');
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0, 'switched off');
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM digest_sends').get()?.n, 0);
});

test('only the person own connection is used: a banker with none gets nothing sent', async () => {
  const w = await withTask();
  setPreference(w, w.priya, {});
  setPreference(w, w.tom, {});
  const result = await runDigests(w.db, depsOf(w));
  assert.equal(result.sent, 1, 'Priya only; Tom has no Outlook connection');
  const claimed = w.db.prepare('SELECT user_id FROM digest_sends').all();
  assert.deepEqual(
    claimed.map((row) => row.user_id),
    [w.priya.id],
  );
});

test('an empty digest is recorded as skipped and nothing is sent', async () => {
  const w = await world(MONDAY_730);
  const away = [w.priya.id, w.marcus.id];
  w.db.prepare('UPDATE tasks SET owner_id = ? WHERE owner_id = ?').run(...away.reverse());
  w.db.prepare('UPDATE deals SET owner_id = ? WHERE owner_id = ?').run(...away);
  w.db.prepare('UPDATE loans SET officer_id = ? WHERE officer_id = ?').run(...away);
  w.db.prepare('UPDATE companies SET owner_id = ? WHERE owner_id = ?').run(...away);
  setPreference(w, w.priya, {});
  const empty = buildDigest(w.db, w.priya, TODAY, w.clock.now);
  assert.equal(empty.count, 0, JSON.stringify(empty));
  const result = await runDigests(w.db, depsOf(w));
  assert.equal(result.skipped, 1);
  assert.equal(sendCalls(w.calls), 0);
  assert.equal(w.db.prepare('SELECT state FROM digest_sends').get()?.state, 'skipped');
});

test('a manager who opts in gets the Monday summary once, from their own mailbox', async () => {
  const w = await world(MONDAY_730);
  await connectDemoOutlook(w.db, demoRuntime(w.db, w.deps.fetch), w.marcus);
  w.calls.length = 0;
  setPreference(w, w.marcus, { enabled: false, mondaySummary: true });
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 1);
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0);
  assert.equal(sendCalls(w.calls), 1);
  const row = w.db.prepare('SELECT user_id, kind FROM digest_sends').get();
  assert.deepEqual({ ...row }, { user_id: w.marcus.id, kind: 'monday' });
  w.clock.now = new Date('2026-12-15T12:30:00Z');
  assert.equal((await runDigests(w.db, depsOf(w))).sent, 0, 'Mondays only');
});

test('saving the form turns the digest on, confirms with "Saved" and shows the saved choice', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  try {
    const banker = actors.northBanker;
    const fresh = await client.get(banker, '/me/digest');
    assert.equal(fresh.status, 200);
    assert.doesNotMatch(fresh.text, /name="enabled"[^>]*checked/);
    assert.match(fresh.text, /Sending email is turned off for the CRM/);
    const saved = await client.post(banker, '/me/digest', { enabled: 'on', sendHour: '8' });
    assert.equal(saved.status, 303);
    const after = await client.get(banker, saved.location ?? '');
    assert.match(after.text, /Saved\./);
    assert.match(after.text, /name="enabled"[^>]*checked/);
    assert.match(after.text, /<option value="8" selected/);
    const analyst = await client.get(actors.northAnalyst, '/me/digest');
    assert.equal(analyst.status, 403);
  } finally {
    client.close();
  }
});
