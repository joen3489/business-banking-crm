import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { timelineCard } from '../src/http/pages/timeline.ts';
import { ENTRA } from './fake-idp.ts';
import {
  FakeGraph,
  MAIL_KEY,
  STAFF_DOMAINS,
  connectMailbox,
  deltaPage,
  graphMessage,
} from './fake-graph.ts';
import { ANALYST, BANKER, OTHER_BANKER, count, freshDatabase, run } from './helpers.ts';

const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';

type Harness = { db: DatabaseSync; graph: FakeGraph; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const graph = new FakeGraph();
  const options = {
    entra: ENTRA,
    fetch: graph.fetch as typeof fetch,
    mailKey: MAIL_KEY,
    staffDomains: STAFF_DOMAINS,
  };
  const server = createApp(db, 'entra', options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, graph, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

type Session = { cookie: string; csrf: string };

function sessionFor(harness: Harness, actor: Actor): Session {
  const token = createSession(harness.db, actor.id);
  const row = harness.db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(actor.id);
  return { cookie: `crm_session=${token}`, csrf: String(row?.csrf_token) };
}

function get(harness: Harness, session: Session, path: string) {
  return fetch(`${harness.base}${path}`, {
    redirect: 'manual',
    headers: { cookie: session.cookie },
  });
}

function post(
  harness: Harness,
  session: Session,
  path: string,
  fields: Record<string, string> = {},
) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: session.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: session.csrf,
      idempotencyKey: randomUUID(),
      ...fields,
    }).toString(),
  });
}

function scriptEmpty(graph: FakeGraph, tag: string): void {
  graph.on('mailFolders/inbox', () => deltaPage([], { delta: `${DELTA}/inbox/${tag}` }));
  graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/${tag}` }));
}

function addContact(db: DatabaseSync, email: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO contacts (id, display_name, name_normalized, created_by, created_at, updated_at)
     VALUES (?, 'Pat Owner', 'pat owner', 'test', ?, ?)`,
  ).run(id, now, now);
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, created_at, updated_at)
     VALUES (?, ?, 'email', ?, ?, ?, ?)`,
  ).run(randomUUID(), id, email, email, now, now);
  return id;
}

test('Sync now runs the signed-in banker own sync and the page shows status, counts and exclusions', async () => {
  const harness = await start();
  try {
    const { db, graph } = harness;
    connectMailbox(db, BANKER, graph);
    const contact = addContact(db, 'owner@acme.example');
    graph.on('mailFolders/inbox', () =>
      deltaPage(
        [
          graphMessage({ subject: 'Visible hello' }),
          graphMessage({ isDraft: true }),
          graphMessage({ from: { emailAddress: { address: 'x@nowhere.example' } } }),
        ],
        { delta: `${DELTA}/inbox/d1` },
      ),
    );
    graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/d1` }));
    const session = sessionFor(harness, BANKER);
    const response = await post(harness, session, '/me/outlook/sync');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/me/outlook?sync=synced');
    assert.equal(count(db, 'mail_messages'), 1);
    const page = await (await get(harness, session, '/me/outlook?sync=synced')).text();
    assert.match(page, /Sync finished/);
    assert.match(page, /Sync now/);
    assert.match(page, /Drafts/);
    assert.match(page, /No matching contact/);
    assert.ok(!page.includes('Visible hello'));
    assert.ok(!page.includes('x@nowhere.example'));
    const add = await post(harness, session, '/me/outlook/exclusions', { value: 'Spam.example' });
    assert.equal(add.status, 303);
    assert.match(await (await get(harness, session, '/me/outlook')).text(), /spam\.example/);
    const exclusion = db.prepare('SELECT id FROM mail_exclusions').get() as { id: string };
    await post(harness, session, `/me/outlook/exclusions/${exclusion.id}/remove`);
    assert.equal(count(db, 'mail_exclusions'), 0);
    const timeline = timelineCard(db, { contactId: contact }, { actor: BANKER }).toString();
    assert.match(timeline, /Visible hello/);
    assert.match(timeline, /Logged from Outlook/);
    assert.match(timeline, /Email/);
  } finally {
    harness.server.close();
  }
});

test('another banker cannot see skip counts or exclusions, remove them, or trigger the sync', async () => {
  const harness = await start();
  try {
    const { db, graph } = harness;
    connectMailbox(db, BANKER, graph);
    run(db, BANKER, 'mailExclusion.add', { value: 'secret-client.example' });
    graph.on('mailFolders/sentitems', () => deltaPage([], { delta: `${DELTA}/sentitems/a` }));
    graph.on('mailFolders/inbox', () =>
      deltaPage([graphMessage({ isDraft: true })], { delta: `${DELTA}/inbox/b` }),
    );
    const owner = sessionFor(harness, BANKER);
    await post(harness, owner, '/me/outlook/sync');
    const requestsBefore = graph.requests.length;
    const other = sessionFor(harness, OTHER_BANKER);
    const page = await (await get(harness, other, '/me/outlook')).text();
    assert.ok(!page.includes('secret-client.example'));
    assert.ok(!page.includes('Drafts'));
    assert.match(page, /not connected/);
    assert.equal((await post(harness, other, '/me/outlook/sync')).status, 404);
    const exclusion = db.prepare('SELECT id FROM mail_exclusions').get() as { id: string };
    const removal = await post(harness, other, `/me/outlook/exclusions/${exclusion.id}/remove`);
    assert.equal(removal.status, 404);
    assert.equal(count(db, 'mail_exclusions'), 1);
    assert.equal(graph.requests.length, requestsBefore);
  } finally {
    harness.server.close();
  }
});

test('Sync now with two connected bankers syncs only the caller', async () => {
  const harness = await start();
  try {
    const { db, graph } = harness;
    connectMailbox(db, BANKER, graph);
    connectMailbox(db, OTHER_BANKER, graph, 'other@cu.example');
    scriptEmpty(graph, 'one');
    await post(harness, sessionFor(harness, OTHER_BANKER), '/me/outlook/sync');
    assert.equal(graph.requests.length, 2);
    const synced = db
      .prepare('SELECT user_id FROM mail_connections WHERE last_success_at IS NOT NULL')
      .all();
    assert.deepEqual(
      synced.map((row) => row.user_id),
      [OTHER_BANKER.id],
    );
  } finally {
    harness.server.close();
  }
});

test('analysts see no sync or exclusion forms and cannot post them', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, ANALYST);
    const page = await (await get(harness, session, '/me/outlook')).text();
    assert.ok(!page.includes('Sync now'));
    assert.ok(!page.includes('/me/outlook/exclusions'));
    assert.equal((await post(harness, session, '/me/outlook/sync')).status, 403);
    assert.equal(
      (await post(harness, session, '/me/outlook/exclusions', { value: 'a.example' })).status,
      403,
    );
  } finally {
    harness.server.close();
  }
});
