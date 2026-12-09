import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { createApp } from '../src/http/app.ts';
import {
  AccessTokenUnavailableError,
  ReconnectNeededError,
  accessTokenFor,
} from '../src/mail/access-token.ts';
import { loadMailKey, mailAad, openSecret, sealSecret } from '../src/mail/seal.ts';
import { ENTRA, FakeIdp } from './fake-idp.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  OTHER_BANKER,
  count,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

const KEY = randomBytes(32);

type Harness = { db: DatabaseSync; idp: FakeIdp; server: Server; base: string };

async function start(mailKey: Buffer | null = KEY): Promise<Harness> {
  const db = freshDatabase();
  for (const actor of [BANKER, OTHER_BANKER, ADMIN, ANALYST]) {
    db.prepare('UPDATE users SET entra_oid = ? WHERE id = ?').run(`oid-${actor.id}`, actor.id);
  }
  const idp = new FakeIdp();
  const options = { entra: ENTRA, fetch: idp.fetch as typeof fetch, mailKey };
  const server = createApp(db, 'entra', options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, idp, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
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

function post(harness: Harness, session: Session, path: string) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: session.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ _csrf: session.csrf }).toString(),
  });
}

/** Starts consent as `actor` and returns the callback path for a code that redeems `claims`. */
async function consentCallback(
  harness: Harness,
  session: Session,
  claims: Record<string, unknown>,
) {
  const started = await post(harness, session, '/me/outlook/connect');
  assert.equal(started.status, 303);
  const authorize = started.headers.get('location') ?? '';
  const code = harness.idp.issueCode(authorize, claims);
  const state = new URL(authorize).searchParams.get('state') ?? '';
  return {
    authorize,
    path: `/me/outlook/callback?code=${code}&state=${encodeURIComponent(state)}`,
  };
}

function connection(db: DatabaseSync, userId: string) {
  return db.prepare('SELECT * FROM mail_connections WHERE user_id = ?').get(userId);
}

test('seal and unseal round-trip, and the AAD binds user and connection', () => {
  const aad = mailAad('user-1', 'conn-1');
  const sealed = sealSecret('refresh-secret', KEY, aad);
  assert.match(sealed, /^v1:/);
  assert.equal(openSecret(sealed, KEY, aad), 'refresh-secret');
  assert.notEqual(sealSecret('refresh-secret', KEY, aad), sealed);
  assert.throws(() => openSecret(sealed, KEY, mailAad('user-2', 'conn-1')));
  assert.throws(() => openSecret(sealed, KEY, mailAad('user-1', 'conn-2')));
  assert.throws(() => openSecret(sealed, randomBytes(32), aad));
  assert.throws(() => openSecret(`v1:${Buffer.from('short').toString('base64')}`, KEY, aad));
});

test('the mail key must be base64 of exactly 32 bytes, and is required only when asked', () => {
  const good = KEY.toString('base64');
  assert.deepEqual(loadMailKey({ CRM_MAIL_KEY: good }, true), KEY);
  assert.equal(loadMailKey({}, false), null);
  assert.throws(() => loadMailKey({}, true), /CRM_MAIL_KEY is required/);
  for (const bad of [
    randomBytes(31).toString('base64'),
    randomBytes(33).toString('base64'),
    'not base64!!',
  ]) {
    assert.throws(() => loadMailKey({ CRM_MAIL_KEY: bad }, false), /32 bytes/);
  }
});

test('a banker connects through consent: token sealed, audit free of secrets', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, BANKER);
    const { authorize, path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    const url = new URL(authorize);
    assert.equal(
      url.searchParams.get('scope'),
      'openid profile offline_access User.Read Mail.Read',
    );
    assert.equal(url.searchParams.get('prompt'), 'select_account');
    assert.equal(url.searchParams.get('login_hint'), 'test-banker@example.test');
    assert.equal(url.searchParams.get('redirect_uri'), `${ENTRA.publicOrigin}/me/outlook/callback`);
    const done = await get(harness, session, path);
    assert.equal(done.status, 303);
    const row = connection(harness.db, BANKER.id) as Record<string, string>;
    assert.equal(row.status, 'active');
    assert.equal(row.mailbox, 'pat.banker@cu.example');
    const stored = harness.db.prepare('SELECT * FROM mail_tokens').get() as Record<string, string>;
    assert.equal(
      openSecret(stored.sealed_refresh_token ?? '', KEY, mailAad(BANKER.id, row.id ?? '')),
      'refresh-token-1',
    );
    for (const entry of harness.db.prepare('SELECT * FROM audit_log').all()) {
      const text = JSON.stringify(entry);
      assert.ok(!text.includes('refresh-token'));
      assert.ok(!text.includes(stored.sealed_refresh_token ?? 'x'));
    }
    const page = await (await get(harness, session, '/me/outlook')).text();
    assert.match(page, /pat\.banker@cu\.example/);
    assert.match(page, /Reconnect/);
    assert.ok(!page.includes(stored.sealed_refresh_token ?? 'x'));
  } finally {
    harness.server.close();
  }
});

test('consent as a different Microsoft account is refused and stores nothing', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, BANKER);
    const { path } = await consentCallback(harness, session, { oid: 'someone-else' });
    const response = await get(harness, session, path);
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Connect your own mailbox/);
    assert.equal(count(harness.db, 'mail_connections'), 0);
    assert.equal(count(harness.db, 'mail_tokens'), 0);
  } finally {
    harness.server.close();
  }
});

test('a consent state works once, only for its own user, and never at sign-in', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, BANKER);
    const { path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    assert.equal((await get(harness, session, path)).status, 303);
    assert.equal((await get(harness, session, path)).status, 400);
    const other = sessionFor(harness, OTHER_BANKER);
    const theirs = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    assert.equal((await get(harness, other, theirs.path)).status, 400);
    const started = await post(harness, session, '/me/outlook/connect');
    const state = new URL(started.headers.get('location') ?? '').searchParams.get('state');
    const signIn = await fetch(`${harness.base}/auth/callback?code=x&state=${state}`, {
      redirect: 'manual',
    });
    assert.equal(signIn.status, 400);
  } finally {
    harness.server.close();
  }
});

test('without a mail key the page says unavailable and connect is refused', async () => {
  const harness = await start(null);
  try {
    const session = sessionFor(harness, BANKER);
    assert.match(
      await (await get(harness, session, '/me/outlook')).text(),
      /not available on this server/,
    );
    assert.equal((await post(harness, session, '/me/outlook/connect')).status, 404);
  } finally {
    harness.server.close();
  }
});

test('disconnect deletes the token and delta links', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, BANKER);
    const { path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    await get(harness, session, path);
    const id = (connection(harness.db, BANKER.id) as { id: string }).id;
    harness.db
      .prepare(
        "INSERT INTO mail_cursors (connection_id, folder, delta_link, updated_at) VALUES (?, 'inbox', 'x', 'now')",
      )
      .run(id);
    assert.equal((await post(harness, session, '/me/outlook/disconnect')).status, 303);
    assert.equal(count(harness.db, 'mail_tokens'), 0);
    assert.equal(count(harness.db, 'mail_cursors'), 0);
    assert.equal((connection(harness.db, BANKER.id) as { status: string }).status, 'disconnected');
    assert.match(await (await get(harness, session, '/me/outlook')).text(), /not connected/);
  } finally {
    harness.server.close();
  }
});

async function connected(harness: Harness): Promise<string> {
  const session = sessionFor(harness, BANKER);
  const { path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
  await get(harness, session, path);
  return (connection(harness.db, BANKER.id) as { id: string }).id;
}

test('a refresh stores the rotated token; invalid_grant pauses with Reconnect needed', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    const deps = { entra: ENTRA, fetch: harness.idp.fetch as typeof fetch, mailKey: KEY };
    const first = await accessTokenFor(harness.db, id, deps);
    assert.equal(first.accessToken, 'access-refresh-token-1');
    assert.equal(harness.idp.lastRefreshScope, 'openid profile offline_access User.Read Mail.Read');
    const sealed = harness.db.prepare('SELECT sealed_refresh_token AS s FROM mail_tokens').get();
    assert.equal(openSecret(String(sealed?.s), KEY, mailAad(BANKER.id, id)), 'refresh-token-2');
    assert.equal(
      (await accessTokenFor(harness.db, id, deps)).accessToken,
      'access-refresh-token-2',
    );
    harness.idp.validRefreshTokens.clear();
    await assert.rejects(accessTokenFor(harness.db, id, deps), ReconnectNeededError);
    const row = connection(harness.db, BANKER.id) as Record<string, string>;
    assert.equal(row.status, 'paused');
    assert.equal(row.paused_reason, 'Reconnect needed');
    assert.equal(count(harness.db, 'mail_tokens'), 0);
    await assert.rejects(accessTokenFor(harness.db, id, deps), AccessTokenUnavailableError);
    const audit = harness.db
      .prepare("SELECT actor_id FROM audit_log WHERE command = 'mail.pause'")
      .get();
    assert.equal(audit?.actor_id, MAIL_ACTOR.id);
  } finally {
    harness.server.close();
  }
});

test('another banker cannot read or change a connection; analysts cannot connect', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    assert.equal(
      statusOf(() => run(harness.db, OTHER_BANKER, 'mail.disconnect', { id })),
      404,
    );
    assert.equal(
      statusOf(() => run(harness.db, OTHER_BANKER, 'mail.pause', { id, reason: 'x' })),
      404,
    );
    const input = {
      id,
      userId: BANKER.id,
      mailbox: 'a@b.test',
      entraOid: 'o',
      sealedRefreshToken: 'v1:x',
    };
    assert.equal(
      statusOf(() => run(harness.db, OTHER_BANKER, 'mail.connect', input)),
      403,
    );
    assert.equal(
      statusOf(() => run(harness.db, ADMIN, 'mail.connect', input)),
      403,
    );
    assert.equal(
      statusOf(() => run(harness.db, ANALYST, 'mail.disconnect', { id })),
      403,
    );
    assert.equal((connection(harness.db, BANKER.id) as { status: string }).status, 'active');
    const other = sessionFor(harness, OTHER_BANKER);
    const page = await (await get(harness, other, '/me/outlook')).text();
    assert.ok(!page.includes('pat.banker@cu.example'));
    assert.equal((await post(harness, other, '/me/outlook/disconnect')).status, 404);
    assert.equal((await get(harness, other, '/admin/outlook')).status, 403);
    assert.equal(
      statusOf(() => run(harness.db, ADMIN, 'mail.pause', { id, reason: 'Admin hold' })),
      0,
    );
  } finally {
    harness.server.close();
  }
});

test('the admin page lists connections without secrets', async () => {
  const harness = await start();
  try {
    await connected(harness);
    const sealed = String(
      harness.db.prepare('SELECT sealed_refresh_token AS s FROM mail_tokens').get()?.s,
    );
    const page = await (await get(harness, sessionFor(harness, ADMIN), '/admin/outlook')).text();
    assert.match(page, /pat\.banker@cu\.example/);
    assert.match(page, /Active/);
    assert.ok(!page.includes(sealed));
    assert.ok(!page.includes('refresh-token'));
  } finally {
    harness.server.close();
  }
});
