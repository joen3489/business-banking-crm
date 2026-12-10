import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { SYNC_CONCURRENCY, syncAllDue, syncConnection } from '../src/mail/sync-runner.ts';
import { FakeGraph, GRAPH_URL, connectMailbox, deltaPage } from './fake-graph.ts';
import {
  ADMIN,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  count,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const DELTA = `${GRAPH_URL}/me/mailFolders`;

function setup() {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const connected = connectMailbox(db, BANKER, graph);
  const deps = { ...connected.deps, clock: () => NOW };
  return { db, graph, id: connected.connectionId, deps };
}

function scriptSuccess(graph: FakeGraph, tag: string): void {
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/${tag}` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/${tag}` }));
}

function recordAudits(db: ReturnType<typeof freshDatabase>): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'mail.recordSync'")
    .get() as { n: number };
  return row.n;
}

test('recordSync is audited on the first success and on a failure, not on routine successes', async () => {
  const { db, graph, id, deps } = setup();
  scriptSuccess(graph, 'd1');
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(recordAudits(db), 1);
  scriptSuccess(graph, 'd2');
  assert.equal(await syncConnection(db, id, deps), 'synced');
  scriptSuccess(graph, 'd3');
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(recordAudits(db), 1);
  graph.on('inbox', () =>
    Response.json({ error: { code: 'InternalServerError' } }, { status: 500 }),
  );
  assert.equal(await syncConnection(db, id, deps), 'failed');
  assert.equal(recordAudits(db), 2);
  deps.clock = () => new Date(NOW.getTime() + 6 * 60_000);
  scriptSuccess(graph, 'd4');
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(recordAudits(db), 3);
});

test('system heartbeat commands write no receipt, while human commands still do', async () => {
  const { db, graph, id, deps } = setup();
  const receiptsBefore = count(db, 'receipts');
  scriptSuccess(graph, 'd1');
  await syncConnection(db, id, deps);
  assert.equal(count(db, 'receipts'), receiptsBefore);
  run(db, ADMIN, 'branch.create', { name: 'Main' });
  assert.equal(count(db, 'receipts'), receiptsBefore + 1);
});

function addReceipt(db: ReturnType<typeof freshDatabase>, key: string, at: string): void {
  db.prepare(
    "INSERT INTO receipts (actor_id, idempotency_key, request_hash, result, created_at) VALUES ('a', ?, 'h', '{}', ?)",
  ).run(key, at);
}

test('mail.prune removes receipts older than 7 days and skip counts older than 14', () => {
  const { db, id } = setup();
  const days = (ago: number) => new Date(Date.now() - ago * 86_400_000);
  addReceipt(db, 'old', days(8).toISOString());
  addReceipt(db, 'new', days(6).toISOString());
  const skip = db.prepare(
    "INSERT INTO mail_skip_counts (connection_id, day, reason, count) VALUES (?, ?, 'excluded', 1)",
  );
  skip.run(id, days(15).toISOString().slice(0, 10));
  skip.run(id, days(13).toISOString().slice(0, 10));
  const result = run(db, MAIL_ACTOR, 'mail.prune', {}) as unknown as {
    receipts: number;
    skipCounts: number;
  };
  assert.equal(result.receipts, 1);
  assert.equal(result.skipCounts, 1);
  const keys = db.prepare("SELECT idempotency_key FROM receipts WHERE actor_id = 'a'").all();
  assert.deepEqual(
    keys.map((row) => row.idempotency_key),
    ['new'],
  );
  assert.equal(count(db, 'mail_skip_counts'), 1);
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'mail.prune'")
    .get();
  assert.equal((audited as { n: number }).n, 0);
});

test('only the mail system actor may prune', () => {
  const db = freshDatabase();
  for (const actor of [ADMIN, MANAGER, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'mail.prune', {})),
      403,
    );
  }
});

test('fifty mailboxes sync with at most four Graph fetches at once', async () => {
  const db = freshDatabase();
  const graph = new FakeGraph();
  let inFlight = 0;
  let peak = 0;
  const slow = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/messages/delta')) {
      return graph.fetch(input, init);
    }
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    return graph.fetch(input, init);
  };
  const users = [BANKER, OTHER_BANKER, MANAGER, ADMIN];
  const extra = Array.from({ length: 46 }, (_, index) => ({
    ...BANKER,
    id: `extra-${index}`,
    name: `Extra ${index}`,
  }));
  for (const actor of extra) {
    db.prepare(
      `INSERT INTO users (id, email, display_name, role, status, created_at, updated_at)
       VALUES (?, ?, ?, 'banker', 'active', ?, ?)`,
    ).run(actor.id, `${actor.id}@cu.example`, actor.name, NOW.toISOString(), NOW.toISOString());
  }
  const everyone = [...users, ...extra];
  let deps = connectMailbox(db, everyone[0]!, graph, 'm0@cu.example').deps;
  everyone.slice(1).forEach((actor, index) => {
    connectMailbox(db, actor, graph, `m${index + 1}@cu.example`);
  });
  deps = { ...deps, fetch: slow as typeof fetch, clock: () => NOW };
  for (let index = 0; index < everyone.length; index++) {
    graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/${index}` }));
    graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/${index}` }));
  }
  await syncAllDue(db, deps);
  const done = db
    .prepare('SELECT count(*) AS n FROM mail_connections WHERE last_success_at IS NOT NULL')
    .get() as { n: number };
  assert.equal(done.n, 50);
  assert.ok(peak > 1, `expected overlapping fetches, saw ${peak}`);
  assert.ok(peak <= SYNC_CONCURRENCY, `saw ${peak} at once`);
});
