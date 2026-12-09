import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIL_ACTOR, MAIL_CONNECT_ACTOR } from '../src/commands/mail.ts';
import {
  AccessTokenUnavailableError,
  ReconnectNeededError,
  accessTokenFor,
} from '../src/mail/access-token.ts';
import { mailAad, sealSecret } from '../src/mail/seal.ts';
import { ENTRA } from './fake-idp.ts';
import {
  KEY,
  connected,
  connection,
  consentCallback,
  get,
  sessionFor,
  start,
} from './mail-harness.ts';
import { ADMIN, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';

test('a banker cannot create a connection with a forged mailbox or oid', () => {
  const db = freshDatabase();
  db.prepare('UPDATE users SET entra_oid = ? WHERE id = ?').run('oid-real', BANKER.id);
  const input = {
    id: 'forged',
    userId: BANKER.id,
    mailbox: 'ceo@cu.example',
    entraOid: 'oid-forged',
    sealedRefreshToken: 'v1:x',
  };
  assert.equal(
    statusOf(() => run(db, BANKER, 'mail.connect', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, MAIL_ACTOR, 'mail.connect', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, MAIL_CONNECT_ACTOR, 'mail.connect', input)),
    403,
  );
  assert.equal(count(db, 'mail_connections'), 0);
  const good = { ...input, entraOid: 'oid-real' };
  assert.equal(
    statusOf(() => run(db, MAIL_CONNECT_ACTOR, 'mail.connect', good)),
    0,
  );
});

test('consent is bound to the browser that started it', async () => {
  const harness = await start();
  try {
    const session = sessionFor(harness, BANKER);
    const { path } = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    const withoutCookie = { ...session, cookie: session.cookie.split('; crm_login=')[0] ?? '' };
    assert.equal((await get(harness, withoutCookie, path)).status, 400);
    assert.equal(count(harness.db, 'mail_connections'), 0);
    const second = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    const wrong = { ...session, cookie: `${withoutCookie.cookie}; crm_login=${'0'.repeat(64)}` };
    assert.equal((await get(harness, wrong, second.path)).status, 400);
    assert.equal(count(harness.db, 'mail_connections'), 0);
    const third = await consentCallback(harness, session, { oid: 'oid-test-banker' });
    const done = await get(harness, session, third.path);
    assert.equal(done.status, 303);
    assert.match(
      done.headers.get('set-cookie') ?? '',
      /crm_login=; .*Path=\/me\/outlook; Max-Age=0/,
    );
    const audit = harness.db.prepare(
      "SELECT actor_id FROM audit_log WHERE command = 'mail.connect'",
    );
    assert.equal(audit.get()?.actor_id, MAIL_CONNECT_ACTOR.id);
  } finally {
    harness.server.close();
  }
});

test('disabling a user pauses the connection and deletes its token and cursors', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    harness.db
      .prepare(
        "INSERT INTO mail_cursors (connection_id, folder, delta_link, updated_at) VALUES (?, 'inbox', 'x', 'now')",
      )
      .run(id);
    const user = harness.db.prepare('SELECT version FROM users WHERE id = ?').get(BANKER.id);
    run(harness.db, ADMIN, 'user.disable', { id: BANKER.id }, Number(user?.version));
    const row = connection(harness.db, BANKER.id) as Record<string, string>;
    assert.equal(row.status, 'paused');
    assert.equal(row.paused_reason, 'User disabled');
    assert.equal(count(harness.db, 'mail_tokens'), 0);
    assert.equal(count(harness.db, 'mail_cursors'), 0);
    const audit = harness.db
      .prepare("SELECT record_type FROM audit_log WHERE command = 'user.disable' ORDER BY id")
      .all();
    assert.deepEqual(
      audit.map((entry) => entry.record_type),
      ['user', 'mail_connection'],
    );
  } finally {
    harness.server.close();
  }
});

test('interaction_required and consent_required pause like invalid_grant', async () => {
  for (const error of ['interaction_required', 'consent_required']) {
    const harness = await start();
    try {
      const id = await connected(harness);
      const real = harness.idp.fetch;
      const fetcher = (async (input: string | URL | Request, init?: RequestInit) =>
        String(input).endsWith('/token')
          ? Response.json({ error }, { status: 400 })
          : real(input, init)) as typeof fetch;
      const deps = { entra: ENTRA, fetch: fetcher, mailKey: KEY };
      await assert.rejects(accessTokenFor(harness.db, id, deps), ReconnectNeededError);
      assert.equal((connection(harness.db, BANKER.id) as { status: string }).status, 'paused');
    } finally {
      harness.server.close();
    }
  }
});

test('an unreadable stored token pauses; a paused connection is not paused twice', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    const deps = { entra: ENTRA, fetch: harness.idp.fetch as typeof fetch, mailKey: KEY };
    harness.db.prepare("UPDATE mail_tokens SET sealed_refresh_token = 'v1:garbage'").run();
    await assert.rejects(accessTokenFor(harness.db, id, deps), ReconnectNeededError);
    const row = connection(harness.db, BANKER.id) as Record<string, string>;
    assert.equal(row.paused_reason, 'Stored token unreadable');
    const pauses = () => count(harness.db, 'audit_log');
    const before = pauses();
    harness.db.prepare("UPDATE mail_connections SET status = 'disconnected'").run();
    harness.db
      .prepare(
        "INSERT INTO mail_tokens (connection_id, sealed_refresh_token, updated_at) VALUES (?, 'v1:garbage', 'now')",
      )
      .run(id);
    await assert.rejects(accessTokenFor(harness.db, id, deps), AccessTokenUnavailableError);
    assert.equal(pauses(), before);
  } finally {
    harness.server.close();
  }
});

test('a rotated token is stored only when the stored token is still the one that was used', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    const replaced = sealSecret('replaced-elsewhere', KEY, mailAad(BANKER.id, id));
    const real = harness.idp.fetch;
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const response = await real(input, init);
      harness.db.prepare('UPDATE mail_tokens SET sealed_refresh_token = ?').run(replaced);
      return response;
    }) as typeof fetch;
    await accessTokenFor(harness.db, id, { entra: ENTRA, fetch: fetcher, mailKey: KEY });
    const row = harness.db.prepare('SELECT sealed_refresh_token AS s FROM mail_tokens').get();
    assert.equal(row?.s, replaced);
  } finally {
    harness.server.close();
  }
});

test('a disabled user gets no access token', async () => {
  const harness = await start();
  try {
    const id = await connected(harness);
    harness.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(BANKER.id);
    const deps = { entra: ENTRA, fetch: harness.idp.fetch as typeof fetch, mailKey: KEY };
    await assert.rejects(accessTokenFor(harness.db, id, deps), AccessTokenUnavailableError);
  } finally {
    harness.server.close();
  }
});
