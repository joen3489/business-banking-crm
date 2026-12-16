import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { loadEntraConfig } from '../src/auth/actor.ts';
import { IDLE_MINUTES, createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { ENTRA, FakeIdp, ORIGIN } from './fake-idp.ts';
import type { Claims } from './fake-idp.ts';
import { count, freshDatabase } from './helpers.ts';

type Harness = { db: DatabaseSync; idp: FakeIdp; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const idp = new FakeIdp();
  const server = createApp(db, 'entra', { entra: ENTRA, fetch: idp.fetch as typeof fetch });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, idp, server, base };
}

function get(harness: Harness, path: string, cookie = '') {
  return fetch(`${harness.base}${path}`, { redirect: 'manual', headers: { cookie } });
}

function loginCookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

/** Runs start then callback in one browser; returns the callback response. */
async function signIn(harness: Harness, claims: Claims = {}, returnTo = '/', cookie = '') {
  const started = await get(harness, `/auth/start?returnTo=${encodeURIComponent(returnTo)}`);
  const authorize = started.headers.get('location') ?? '';
  const state = new URL(authorize).searchParams.get('state') ?? '';
  const code = harness.idp.issueCode(authorize, claims);
  const callback = `/auth/callback?code=${code}&state=${encodeURIComponent(state)}`;
  const login = loginCookieOf(started);
  const response = await get(harness, callback, [login, cookie].filter(Boolean).join('; '));
  return { response, callback, authorize, login };
}

function sessionCookie(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

test('the sign-in page offers Microsoft and the start route builds a PKCE authorize URL', async () => {
  const harness = await start();
  try {
    const page = await (await get(harness, '/sign-in')).text();
    assert.match(page, /Sign in with Microsoft/);
    const started = await get(harness, '/auth/start?returnTo=/companies');
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('location') ?? '');
    assert.equal(
      url.origin + url.pathname.replace(/^\/[^/]+/, ''),
      'https://login.microsoftonline.com/oauth2/v2.0/authorize',
    );
    assert.equal(url.searchParams.get('scope'), 'openid profile');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/auth/callback`);
    assert.equal(count(harness.db, 'oidc_logins'), 1);
  } finally {
    harness.server.close();
  }
});

test('a callback creates the user, a session cookie and redirects to returnTo', async () => {
  const harness = await start();
  try {
    const { response } = await signIn(harness, { roles: ['CRM.Manager'] }, '/admin/users');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/admin/users');
    const header = response.headers.get('set-cookie') ?? '';
    assert.match(
      header,
      /^crm_session=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=36000/,
    );
    const user = harness.db
      .prepare("SELECT * FROM users WHERE email = 'pat.banker@cu.example'")
      .get() as Record<string, string>;
    assert.equal(user?.role, 'manager');
    assert.ok(user?.last_sign_in_at);
    const audit = harness.db
      .prepare("SELECT actor_id FROM audit_log WHERE command = 'user.signIn'")
      .get() as { actor_id: string };
    assert.equal(audit.actor_id, 'system:sign-in');
    const page = await get(harness, '/admin/users', sessionCookie(response));
    assert.equal(page.status, 200);
  } finally {
    harness.server.close();
  }
});

test('a state works once; replaying the callback is a 400', async () => {
  const harness = await start();
  try {
    const { callback, login } = await signIn(harness);
    const replay = await get(harness, callback, login);
    assert.equal(replay.status, 400);
    assert.equal((await get(harness, '/auth/callback?code=x&state=unknown')).status, 400);
    assert.equal(count(harness.db, 'oidc_logins'), 0);
  } finally {
    harness.server.close();
  }
});

test('an expired state is a 400', async () => {
  const harness = await start();
  try {
    const started = await get(harness, '/auth/start');
    const authorize = started.headers.get('location') ?? '';
    harness.db.prepare("UPDATE oidc_logins SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    const state = new URL(authorize).searchParams.get('state') ?? '';
    const code = harness.idp.issueCode(authorize);
    const response = await get(
      harness,
      `/auth/callback?code=${code}&state=${state}`,
      loginCookieOf(started),
    );
    assert.equal(response.status, 400);
  } finally {
    harness.server.close();
  }
});

test('an account with no CRM role is refused with a plain page and no session', async () => {
  const harness = await start();
  try {
    const { response } = await signIn(harness, { roles: ['Other.Role'] });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Your account has not been given access to the CRM/);
    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /crm_session/);
    assert.equal(count(harness.db, 'sessions'), 0);
    assert.equal(
      harness.db.prepare("SELECT 1 FROM users WHERE email = 'pat.banker@cu.example'").get(),
      undefined,
    );
  } finally {
    harness.server.close();
  }
});

test('a disabled user is refused even with a valid role', async () => {
  const harness = await start();
  try {
    const oid = 'oid-disabled';
    await signIn(harness, { oid });
    harness.db.prepare("UPDATE users SET status = 'disabled' WHERE entra_oid = ?").run(oid);
    const sessions = count(harness.db, 'sessions');
    const { response } = await signIn(harness, { oid, roles: ['CRM.Admin'] });
    assert.equal(response.status, 403);
    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /crm_session/);
    assert.equal(count(harness.db, 'sessions'), sessions);
  } finally {
    harness.server.close();
  }
});

test('each sign-in issues a new token and re-syncs the role; the oid is never rebound', async () => {
  const harness = await start();
  try {
    const oid = 'oid-1';
    const first = await signIn(harness, { oid, roles: ['CRM.Admin'] });
    const second = await signIn(harness, { oid, roles: ['CRM.Analyst'] });
    assert.notEqual(sessionCookie(first.response), sessionCookie(second.response));
    const rows = harness.db.prepare('SELECT role FROM users WHERE entra_oid = ?').all(oid);
    assert.deepEqual(
      rows.map((row) => row.role),
      ['analyst'],
    );
    const other = await signIn(harness, { oid: 'oid-2' });
    assert.equal(other.response.status, 409);
    assert.match(await other.response.text(), /already linked to another Microsoft account/);
    assert.equal(
      harness.db.prepare('SELECT entra_oid FROM users WHERE email = ?').get('pat.banker@cu.example')
        ?.entra_oid,
      oid,
    );
  } finally {
    harness.server.close();
  }
});

test('a first sign-in claims a pre-provisioned row with the same email and no oid', async () => {
  const harness = await start();
  try {
    const now = new Date().toISOString();
    harness.db
      .prepare(
        `INSERT INTO users (id, email, display_name, role, status, created_at, updated_at)
         VALUES ('pre', 'pat.banker@cu.example', 'Pat', 'analyst', 'active', ?, ?)`,
      )
      .run(now, now);
    const { response } = await signIn(harness, { oid: 'oid-9' });
    assert.equal(response.status, 303);
    const row = harness.db.prepare("SELECT entra_oid, role FROM users WHERE id = 'pre'").get();
    assert.deepEqual({ ...row }, { entra_oid: 'oid-9', role: 'banker' });
  } finally {
    harness.server.close();
  }
});

test('signing out deletes the session, clears the cookie and needs the CSRF token', async () => {
  const harness = await start();
  try {
    const { response } = await signIn(harness);
    const cookie = sessionCookie(response);
    const row = harness.db.prepare('SELECT csrf_token FROM sessions').get() as {
      csrf_token: string;
    };
    const post = (body: string) =>
      fetch(`${harness.base}/sign-out`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          cookie,
          origin: ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      });
    assert.equal((await post('_csrf=wrong')).status, 403);
    assert.equal(count(harness.db, 'sessions'), 1);
    const out = await post(`_csrf=${row.csrf_token}`);
    assert.equal(out.status, 303);
    assert.equal(out.headers.get('location'), '/sign-in?signedOut=1');
    assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal(count(harness.db, 'sessions'), 0);
    assert.equal((await get(harness, '/', cookie)).status, 303);
  } finally {
    harness.server.close();
  }
});

test('a tampered token at the callback is refused and creates nothing', async () => {
  const harness = await start();
  try {
    const started = await get(harness, '/auth/start');
    const authorize = started.headers.get('location') ?? '';
    const state = new URL(authorize).searchParams.get('state') ?? '';
    const code = harness.idp.issueCode(authorize, { tid: 'another-tenant' });
    const response = await get(
      harness,
      `/auth/callback?code=${code}&state=${state}`,
      loginCookieOf(started),
    );
    assert.equal(response.status, 400);
    assert.equal(count(harness.db, 'sessions'), 0);
  } finally {
    harness.server.close();
  }
});

test('returnTo must be a local path', async () => {
  const harness = await start();
  try {
    for (const bad of ['https://evil.example/', '//evil.example', '/\\evil.example']) {
      const preferred_username = `user${harness.idp.tokenRequests}@cu.example`;
      const { response } = await signIn(harness, { preferred_username }, bad);
      assert.equal(response.headers.get('location'), '/');
    }
  } finally {
    harness.server.close();
  }
});

test('the start route sets a bound login cookie; the callback refuses another browser', async () => {
  const harness = await start();
  try {
    const started = await get(harness, '/auth/start');
    assert.match(
      started.headers.get('set-cookie') ?? '',
      /^crm_login=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/auth; Max-Age=600$/,
    );
    const authorize = started.headers.get('location') ?? '';
    const state = new URL(authorize).searchParams.get('state') ?? '';
    const code = harness.idp.issueCode(authorize);
    const callback = `/auth/callback?code=${code}&state=${state}`;
    const noCookie = await get(harness, callback);
    assert.equal(noCookie.status, 400);
    assert.equal(count(harness.db, 'sessions'), 0);
    for (const attempt of [0, 1]) {
      const again = await get(harness, '/auth/start');
      const url = again.headers.get('location') ?? '';
      const next = `/auth/callback?code=${harness.idp.issueCode(url)}&state=${new URL(url).searchParams.get('state')}`;
      const other = await get(harness, '/auth/start');
      const cookie = attempt === 0 ? loginCookieOf(other) : 'crm_login=';
      assert.equal((await get(harness, next, cookie)).status, 400);
    }
    assert.equal(count(harness.db, 'sessions'), 0);
  } finally {
    harness.server.close();
  }
});

test('a good callback clears the login cookie and drops the session it replaces', async () => {
  const harness = await start();
  try {
    const first = await signIn(harness, { oid: 'oid-a' });
    const old = sessionCookie(first.response);
    const second = await signIn(harness, { oid: 'oid-a' }, '/', old);
    const headers = second.response.headers.get('set-cookie') ?? '';
    assert.match(headers, /crm_login=; HttpOnly; SameSite=Lax; Path=\/auth; Max-Age=0/);
    assert.equal(count(harness.db, 'sessions'), 1);
    assert.equal((await get(harness, '/', old)).status, 303);
  } finally {
    harness.server.close();
  }
});

test('an email that belongs to another Microsoft account is a plain refusal page', async () => {
  const harness = await start();
  try {
    await signIn(harness, { oid: 'oid-a', preferred_username: 'a@cu.example' });
    await signIn(harness, { oid: 'oid-b', preferred_username: 'b@cu.example' });
    const clash = await signIn(harness, { oid: 'oid-b', preferred_username: 'a@cu.example' });
    assert.equal(clash.response.status, 409);
    assert.match(await clash.response.text(), /ask an admin/);
    const fresh = await signIn(harness, { oid: 'oid-c', preferred_username: 'a@cu.example' });
    assert.equal(fresh.response.status, 409);
    assert.equal(count(harness.db, 'sessions'), 2);
  } finally {
    harness.server.close();
  }
});

test('an idle session expires after 30 minutes; last_seen is touched at most once a minute', () => {
  const db = freshDatabase();
  const token = createSession(db, 'test-banker');
  const lastSeen = () =>
    String(db.prepare('SELECT last_seen_at AS t FROM sessions').get()?.t ?? '');
  const created = lastSeen();
  assert.ok(findSession(db, token));
  assert.equal(lastSeen(), created);
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  db.prepare('UPDATE sessions SET last_seen_at = ?').run(ago(2));
  assert.ok(findSession(db, token));
  assert.ok(lastSeen() > ago(1));
  db.prepare('UPDATE sessions SET last_seen_at = ?').run(ago(IDLE_MINUTES + 1));
  assert.equal(findSession(db, token), null);
});

test('at 1,000 open logins a new start still answers, the table stays bounded, and expired ones are deleted', async () => {
  const harness = await start();
  try {
    const insert = harness.db.prepare(
      `INSERT INTO oidc_logins (state_hash, nonce, code_verifier, return_to, created_at, expires_at)
       VALUES (?, 'n', 'v', '/', 'x', ?)`,
    );
    for (let index = 0; index < 5; index += 1) {
      insert.run(`old-${index}`, '2000-01-01T00:00:00.000Z');
    }
    for (let index = 0; index < 1001; index += 1) {
      insert.run(`open-${index}`, '2999-01-01T00:00:00.000Z');
    }
    assert.equal((await get(harness, '/auth/start')).status, 303);
    assert.equal(count(harness.db, 'oidc_logins'), 1000);
    const expired = harness.db
      .prepare("SELECT count(*) AS n FROM oidc_logins WHERE state_hash LIKE 'old-%'")
      .get() as { n: number };
    assert.equal(expired.n, 0);
  } finally {
    harness.server.close();
  }
});

test('cookies are Secure when the public origin is https; entra config needs https off localhost', async () => {
  const db = freshDatabase();
  const secure = { ...ENTRA, publicOrigin: 'https://crm.example.test' };
  const server = createApp(db, 'entra', {
    entra: secure,
    fetch: new FakeIdp().fetch as typeof fetch,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const started = await fetch(`http://127.0.0.1:${port}/auth/start`, { redirect: 'manual' });
    assert.match(started.headers.get('set-cookie') ?? '', /; Secure$/);
  } finally {
    server.close();
  }
  const env = {
    ENTRA_TENANT_ID: ENTRA.tenantId,
    ENTRA_CLIENT_ID: ENTRA.clientId,
    ENTRA_CLIENT_SECRET: 'x',
    CRM_PUBLIC_ORIGIN: 'http://crm.example.test',
  };
  assert.throws(() => loadEntraConfig(env), /must be https/);
  assert.doesNotThrow(() =>
    loadEntraConfig({ ...env, CRM_PUBLIC_ORIGIN: 'http://localhost:4410' }),
  );
  assert.doesNotThrow(() =>
    loadEntraConfig({ ...env, CRM_PUBLIC_ORIGIN: 'https://crm.example.test' }),
  );
});
