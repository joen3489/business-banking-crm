import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { syncConnection } from '../src/mail/sync-runner.ts';
import { loadStaffDomains } from '../src/mail/staff-domains.ts';
import { FakeGraph, connectMailbox, deltaPage, graphMessage } from './fake-graph.ts';
import { BANKER, count, freshDatabase } from './helpers.ts';

const NOW = new Date('2026-12-09T12:00:00Z');

function setup() {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const connected = connectMailbox(db, BANKER, graph);
  const deps = { ...connected.deps, clock: () => NOW };
  return { db, graph, id: connected.connectionId, deps };
}

function cursor(db: DatabaseSync, folder: string): string | undefined {
  const row = db.prepare('SELECT delta_link FROM mail_cursors WHERE folder = ?').get(folder) as
    { delta_link: string } | undefined;
  return row?.delta_link;
}

function connectionRow(db: DatabaseSync) {
  return db.prepare('SELECT * FROM mail_connections').get() as Record<string, string | null>;
}

const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';

test('the first sync of each folder asks for the last 30 days with plain-text bodies', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('mailFolders/inbox/messages/delta', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('mailFolders/sentitems/messages/delta', () =>
    deltaPage([], { delta: `${DELTA}/sentitems/d1` }),
  );
  assert.equal(await syncConnection(db, id, deps), 'synced');
  const [inbox, sent] = graph.requests;
  const url = decodeURIComponent(inbox!.url);
  assert.match(url, /mailFolders\/inbox\/messages\/delta\?\$select=id,internetMessageId/);
  assert.match(url, /\$filter=receivedDateTime ge 2026-11-09T12:00:00Z/);
  assert.match(sent!.url, /mailFolders\/sentitems\/messages\/delta/);
  assert.match(inbox!.headers.Prefer ?? '', /outlook\.body-content-type="text"/);
  assert.match(inbox!.headers.Prefer ?? '', /odata\.maxpagesize=50/);
  assert.match(inbox!.headers.Authorization ?? '', /^Bearer access-seed-/);
  assert.equal(cursor(db, 'inbox'), `${DELTA}/inbox/d1`);
  const row = connectionRow(db);
  assert.ok(row.last_success_at);
  assert.ok(row.backfill_done_at);
  assert.equal(row.lease_until, null);
  assert.equal(row.last_error, null);
});

test('next links are followed and the delta link is kept only after the final page', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox/messages/delta?', () =>
    deltaPage([graphMessage()], { next: `${DELTA}/inbox/messages/delta?page=2` }),
  );
  graph.on('page=2', () =>
    Response.json({ error: { code: 'InternalServerError' } }, { status: 500 }),
  );
  assert.equal(await syncConnection(db, id, deps), 'failed');
  assert.equal(cursor(db, 'inbox'), undefined);
  assert.match(String(connectionRow(db).last_error), /500/);
  graph.on('inbox/messages/delta?', () =>
    deltaPage([graphMessage()], { next: `${DELTA}/inbox/messages/delta?page=2` }),
  );
  graph.on('page=2', () => deltaPage([graphMessage()], { delta: `${DELTA}/inbox/d2` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d2` }));
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(cursor(db, 'inbox'), `${DELTA}/inbox/d2`);
  assert.equal(connectionRow(db).last_error, null);
});

test('later syncs start from the saved delta link', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  await syncConnection(db, id, deps);
  graph.on('inbox/d1', () => deltaPage([], { delta: `${DELTA}/inbox/d2` }));
  graph.on('sentitems/d1', () => deltaPage([], { delta: `${DELTA}/sentitems/d2` }));
  await syncConnection(db, id, deps);
  assert.deepEqual(graph.mailRequests.slice(2), [`${DELTA}/inbox/d1`, `${DELTA}/sentitems/d1`]);
  assert.equal(cursor(db, 'inbox'), `${DELTA}/inbox/d2`);
});

test('a 410 drops the cursor and restarts the 30-day window', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  await syncConnection(db, id, deps);
  graph.on('inbox/d1', () =>
    Response.json({ error: { code: 'SyncStateNotFound' } }, { status: 410 }),
  );
  graph.on('$filter=', () => deltaPage([], { delta: `${DELTA}/inbox/fresh` }));
  graph.on('sentitems/d1', () => deltaPage([], { delta: `${DELTA}/sentitems/d2` }));
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(cursor(db, 'inbox'), `${DELTA}/inbox/fresh`);
  assert.match(decodeURIComponent(graph.mailRequests.at(-2) ?? ''), /receivedDateTime ge/);
});

test('429 sets next_attempt_at from Retry-After and stops the run', async () => {
  const { db, graph, id, deps } = setup();
  graph.on(
    'inbox',
    () => new Response('slow down', { status: 429, headers: { 'Retry-After': '120' } }),
  );
  assert.equal(await syncConnection(db, id, deps), 'throttled');
  const row = connectionRow(db);
  assert.equal(row.next_attempt_at, new Date(NOW.getTime() + 120_000).toISOString());
  assert.equal(row.lease_until, null);
  assert.equal(graph.requests.length, 1);
  assert.equal(await syncConnection(db, id, deps), 'not-due');
  assert.equal(graph.requests.length, 1);
  graph.on('inbox', () => new Response('', { status: 503 }));
  const later = { ...deps, clock: () => new Date(NOW.getTime() + 200_000) };
  assert.equal(await syncConnection(db, id, later), 'throttled');
  assert.equal(
    connectionRow(db).next_attempt_at,
    new Date(NOW.getTime() + 200_000 + 60_000).toISOString(),
  );
});

test('a 401 gets one fresh access token and one retry', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox', () => new Response('', { status: 401 }));
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(graph.idp.tokenRequests, 2);
  const [first, second] = graph.requests;
  assert.notEqual(first!.headers.Authorization, second!.headers.Authorization);
});

test('a second 401 fails the run instead of looping', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox', () => new Response('', { status: 401 }));
  graph.on('inbox', () => new Response('', { status: 401 }));
  assert.equal(await syncConnection(db, id, deps), 'failed');
});

test('only one runner holds the lease; an expired lease can be taken over', async () => {
  const { db, graph, id, deps } = setup();
  const lease = new Date(NOW.getTime() + 60_000).toISOString();
  db.prepare('UPDATE mail_connections SET lease_until = ?').run(lease);
  assert.equal(await syncConnection(db, id, deps), 'busy');
  assert.equal(graph.requests.length, 0);
  assert.equal(connectionRow(db).lease_until, lease);
  db.prepare('UPDATE mail_connections SET lease_until = ?').run('2026-12-09T11:00:00.000Z');
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  assert.equal(await syncConnection(db, id, deps), 'synced');
});

test('two runs started together make one pass', async () => {
  const { db, graph, id, deps } = setup();
  graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  const outcomes = await Promise.all([syncConnection(db, id, deps), syncConnection(db, id, deps)]);
  assert.deepEqual([...outcomes].sort(), ['busy', 'synced']);
});

test('a revoked refresh token pauses the connection and ends the run quietly', async () => {
  const { db, graph, id, deps } = setup();
  graph.idp.validRefreshTokens.clear();
  assert.equal(await syncConnection(db, id, deps), 'reconnect');
  const row = connectionRow(db);
  assert.equal(row.status, 'paused');
  assert.equal(row.paused_reason, 'Reconnect needed');
  assert.equal(graph.requests.length, 0);
  assert.equal(await syncConnection(db, id, deps), 'not-due');
});

test('removed items are ignored and the stored sync audit holds no message content', async () => {
  const { db, graph, id, deps } = setup();
  const secretBody = 'confidential words in the body';
  const message = graphMessage({ body: { content: secretBody }, subject: 'Private subject line' });
  graph.on('inbox', () =>
    deltaPage([message, { id: 'gone', '@removed': { reason: 'deleted' } }], {
      delta: `${DELTA}/inbox/d1`,
    }),
  );
  graph.on('sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
  assert.equal(await syncConnection(db, id, deps), 'synced');
  assert.equal(count(db, 'mail_messages'), 0);
  const audit = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
  assert.ok(!audit.includes(secretBody));
  assert.ok(!audit.includes('Private subject line'));
  assert.ok(!audit.includes('owner@acme.example'));
  const stored = db
    .prepare("SELECT actor_id, via FROM audit_log WHERE command = 'mail.storeMessages'")
    .get();
  assert.deepEqual({ ...stored }, { actor_id: 'system:mail', via: 'system:mail' });
});

test('staff domains are required, comma-separated and validated', () => {
  assert.deepEqual(
    loadStaffDomains({ CRM_STAFF_EMAIL_DOMAINS: 'CU.example, @cu2.example,cu.example' }),
    ['cu.example', 'cu2.example'],
  );
  assert.throws(() => loadStaffDomains({}), /required/);
  assert.throws(() => loadStaffDomains({ CRM_STAFF_EMAIL_DOMAINS: 'not a domain' }), /invalid/);
});
