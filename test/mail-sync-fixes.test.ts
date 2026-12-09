import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { SYNC_NOTICES } from '../src/http/pages/mail-sync.ts';
import { mailAad, sealSecret } from '../src/mail/seal.ts';
import { syncConnection } from '../src/mail/sync-runner.ts';
import type { SyncDeps } from '../src/mail/sync-runner.ts';
import { FakeGraph, MAIL_KEY, connectMailbox, deltaPage, graphMessage } from './fake-graph.ts';
import { BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const STAMP = NOW.toISOString();
const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';

type Env = { db: DatabaseSync; graph: FakeGraph; id: string; deps: SyncDeps };

function setup(): Env {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const connected = connectMailbox(db, BANKER, graph);
  return { db, graph, id: connected.connectionId, deps: { ...connected.deps, clock: () => NOW } };
}

function addContact(db: DatabaseSync, email: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO contacts (id, display_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, 'Pat One', 'pat one', 'test', ?, ?)`,
  ).run(id, STAMP, STAMP);
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, created_at, updated_at)
     VALUES (?, ?, 'email', ?, ?, ?, ?)`,
  ).run(randomUUID(), id, email, email, STAMP, STAMP);
  return id;
}

function employ(db: DatabaseSync, contactId: string): void {
  const company = randomUUID();
  db.prepare(
    `INSERT INTO companies (id, legal_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, 'Acme', 'acme', 'test', ?, ?)`,
  ).run(company, STAMP, STAMP);
  db.prepare(
    `INSERT INTO company_contacts (id, company_id, contact_id, role, created_at, updated_at)
     VALUES (?, ?, ?, 'owner', ?, ?)`,
  ).run(randomUUID(), company, contactId, STAMP, STAMP);
}

function connectionRow(db: DatabaseSync) {
  return db.prepare('SELECT * FROM mail_connections').get() as Record<
    string,
    string | number | null
  >;
}

function fromOwner(overrides: Record<string, unknown> = {}) {
  return graphMessage({
    from: { emailAddress: { address: 'one@acme.example', name: 'One' } },
    ...overrides,
  });
}

function emptySent(graph: FakeGraph): void {
  graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
}

test('a disconnect between pages stores nothing more and does not recreate the cursor', async () => {
  const env = setup();
  addContact(env.db, 'one@acme.example');
  env.graph.on('inbox/messages/delta?', () =>
    deltaPage([fromOwner()], { next: `${DELTA}/inbox/messages/delta?page=2` }),
  );
  env.graph.on('page=2', () => {
    run(env.db, BANKER, 'mail.disconnect', { id: env.id });
    return deltaPage([fromOwner()], { delta: `${DELTA}/inbox/d2` });
  });
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'paused');
  assert.equal(count(env.db, 'mail_messages'), 1);
  assert.equal(count(env.db, 'mail_cursors'), 0);
  assert.equal(connectionRow(env.db).status, 'disconnected');
});

test('storeMessages refuses a connection that is not active', () => {
  const env = setup();
  run(env.db, BANKER, 'mail.disconnect', { id: env.id });
  const input = {
    connectionId: env.id,
    folder: 'inbox',
    messages: [],
    deltaLink: `${DELTA}/inbox/d1`,
    staffDomains: [],
  };
  assert.equal(
    statusOf(() => run(env.db, MAIL_ACTOR, 'mail.storeMessages', input)),
    409,
  );
  assert.equal(count(env.db, 'mail_cursors'), 0);
});

test('hiding logged mail audits ids and hide fields, never the subject or body', async () => {
  const env = setup();
  addContact(env.db, 'one@acme.example');
  env.graph.on('inbox', () =>
    deltaPage([fromOwner({ subject: 'Zebra subject', body: { content: 'Zebra body text' } })], {
      delta: `${DELTA}/inbox/d1`,
    }),
  );
  emptySent(env.graph);
  await syncConnection(env.db, env.id, env.deps);
  const activity = env.db.prepare('SELECT id, version FROM activities').get() as {
    id: string;
    version: number;
  };
  run(env.db, BANKER, 'activity.hide', { id: activity.id, reason: 'Personal' }, activity.version);
  run(env.db, MANAGER, 'activity.unhide', { id: activity.id }, activity.version + 1);
  const rows = env.db
    .prepare("SELECT * FROM audit_log WHERE command IN ('activity.hide', 'activity.unhide')")
    .all();
  assert.equal(rows.length, 2);
  const audit = JSON.stringify(rows);
  assert.ok(!audit.includes('Zebra'));
  assert.match(audit, /hidden_reason/);
});

test('a staff unlink is not undone when the same message is delivered again', async () => {
  const env = setup();
  employ(env.db, addContact(env.db, 'one@acme.example'));
  const message = fromOwner();
  env.graph.on('inbox', () => deltaPage([message], { delta: `${DELTA}/inbox/d1` }));
  emptySent(env.graph);
  await syncConnection(env.db, env.id, env.deps);
  const activity = env.db.prepare('SELECT id FROM activities').get() as { id: string };
  const links = env.db
    .prepare('SELECT id FROM activity_links WHERE activity_id = ? AND company_id IS NOT NULL')
    .all(activity.id) as { id: string }[];
  assert.equal(links.length, 1);
  run(env.db, BANKER, 'activity.unlink', { id: activity.id, linkId: links[0]!.id });
  env.graph.on('inbox/d1', () => deltaPage([message], { delta: `${DELTA}/inbox/d2` }));
  env.graph.on('sentitems/d1', () => deltaPage([], { delta: `${DELTA}/sentitems/d2` }));
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'synced');
  const after = env.db
    .prepare('SELECT count(*) AS n FROM activity_links WHERE activity_id = ?')
    .get(activity.id);
  assert.equal(after?.n, 1);
});

test('a run that lost its lease stops and leaves the new holder alone', async () => {
  const env = setup();
  env.graph.on('inbox', () => {
    env.db.prepare("UPDATE mail_connections SET lease_token = 'other-run'").run();
    return deltaPage([], { delta: `${DELTA}/inbox/d1` });
  });
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'busy');
  const row = connectionRow(env.db);
  assert.equal(row.lease_token, 'other-run');
  assert.ok(row.lease_until);
  assert.equal(row.last_success_at, null);
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'busy');
  const later = { ...env.deps, clock: () => new Date(NOW.getTime() + 10 * 60_000) };
  env.graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  emptySent(env.graph);
  assert.equal(await syncConnection(env.db, env.id, later), 'synced');
  assert.equal(connectionRow(env.db).lease_token, null);
});

test('a backfill resumes from the saved next link after a failure', async () => {
  const env = setup();
  addContact(env.db, 'one@acme.example');
  env.graph.on('inbox/messages/delta?', () =>
    deltaPage([fromOwner()], { next: `${DELTA}/inbox/messages/delta?page=2` }),
  );
  env.graph.on('page=2', () => Response.json({ error: {} }, { status: 500 }));
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'failed');
  const later = { ...env.deps, clock: () => new Date(NOW.getTime() + 6 * 60_000) };
  env.graph.on('page=2', () => deltaPage([], { delta: `${DELTA}/inbox/d2` }));
  emptySent(env.graph);
  assert.equal(await syncConnection(env.db, env.id, later), 'synced');
  const urls = env.graph.mailRequests;
  assert.equal(urls.filter((url) => url.includes('$select')).length, 2);
  assert.match(urls[2] ?? '', /page=2/);
  const saved = env.db.prepare("SELECT * FROM mail_cursors WHERE folder = 'inbox'").get();
  assert.equal(saved?.next_link, null);
  assert.equal(saved?.delta_link, `${DELTA}/inbox/d2`);
});

test('a malformed message is dropped and counted without stalling the folder', async () => {
  const env = setup();
  addContact(env.db, 'one@acme.example');
  env.graph.on('inbox', () =>
    deltaPage([fromOwner(), fromOwner({ sentDateTime: '', receivedDateTime: '' })], {
      delta: `${DELTA}/inbox/d1`,
    }),
  );
  emptySent(env.graph);
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'synced');
  assert.equal(count(env.db, 'mail_messages'), 1);
  const skipped = env.db
    .prepare("SELECT count FROM mail_skip_counts WHERE reason = 'malformed'")
    .get();
  assert.equal(skipped?.count, 1);
});

test('failures back off from five minutes, doubling, and a throttle is not a failure', async () => {
  const env = setup();
  const failing = () => Response.json({ error: {} }, { status: 500 });
  env.graph.on('inbox', failing);
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'failed');
  assert.equal(connectionRow(env.db).next_attempt_at, '2026-12-09T12:05:00.000Z');
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'not-due');
  const later = { ...env.deps, clock: () => new Date('2026-12-09T12:05:00Z') };
  env.graph.on('inbox', failing);
  assert.equal(await syncConnection(env.db, env.id, later), 'failed');
  assert.equal(connectionRow(env.db).next_attempt_at, '2026-12-09T12:15:00.000Z');
  assert.equal(connectionRow(env.db).failure_count, 2);
  const third = { ...env.deps, clock: () => new Date('2026-12-09T12:15:00Z') };
  env.graph.on('inbox', () => new Response('', { status: 429, headers: { 'retry-after': '90' } }));
  assert.equal(await syncConnection(env.db, env.id, third), 'throttled');
  assert.equal(connectionRow(env.db).failure_count, 2);
  assert.equal(connectionRow(env.db).next_attempt_at, '2026-12-09T12:16:30.000Z');
});

test('eight failures in a row pause the connection with a reason', async () => {
  const env = setup();
  let outcome = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    env.graph.on('inbox', () => Response.json({ error: {} }, { status: 500 }));
    const clock = () => new Date(NOW.getTime() + attempt * 7 * 3_600_000);
    outcome = await syncConnection(env.db, env.id, { ...env.deps, clock });
  }
  assert.equal(outcome, 'paused');
  const row = connectionRow(env.db);
  assert.equal(row.status, 'paused');
  assert.match(String(row.paused_reason), /8 times in a row/);
  assert.equal(count(env.db, 'mail_tokens'), 0);
  assert.equal(await syncConnection(env.db, env.id, env.deps), 'paused');
  assert.match(SYNC_NOTICES.paused ?? '', /^Outlook connection is paused/);
});

test('a revoked token does not pause a connection that was reconnected meanwhile', async () => {
  const env = setup();
  env.graph.idp.validRefreshTokens.clear();
  const aad = mailAad(BANKER.id, env.id);
  const deps: SyncDeps = {
    ...env.deps,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/token')) {
        env.db
          .prepare('UPDATE mail_tokens SET sealed_refresh_token = ?')
          .run(sealSecret('reconnected', MAIL_KEY, aad));
      }
      return env.graph.fetch(input, init);
    }) as typeof fetch,
  };
  assert.equal(await syncConnection(env.db, env.id, deps), 'failed');
  assert.equal(connectionRow(env.db).status, 'active');
  assert.equal(count(env.db, 'mail_tokens'), 1);
});

test('Graph requests ask for immutable ids', async () => {
  const env = setup();
  env.graph.on('inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d1` }));
  emptySent(env.graph);
  await syncConnection(env.db, env.id, env.deps);
  assert.match(env.graph.requests[0]?.headers.Prefer ?? '', /IdType="ImmutableId"/);
  assert.match(env.graph.requests[0]?.headers.Prefer ?? '', /odata\.maxpagesize=50/);
});
