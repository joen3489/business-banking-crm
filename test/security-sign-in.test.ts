import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { seedDemo } from '../src/demo/seed.ts';
import {
  DEMO_CODE_RULES,
  checkDemoAccessCode,
  resetDemoCodeThrottle,
  useDemoAccessCode,
} from '../src/demo/hosted.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { createApp } from '../src/http/app.ts';
import { ENTRA, FakeIdp } from './fake-idp.ts';
import { freshDatabase } from './helpers.ts';

const CODE = 'leadership-2026-demo';

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function auditOf(db: DatabaseSync, event: string) {
  return db
    .prepare(
      `SELECT actor_id, after_json FROM audit_log
       WHERE command = 'signIn.event' AND json_extract(after_json, '$.event') = ?`,
    )
    .all(event) as { actor_id: string; after_json: string }[];
}

async function startDemo() {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const server = createApp(db, 'demo');
  const base = await listen(server);
  const post = (fields: Record<string, string>, client: string, headers = {}) =>
    fetch(`${base}/sign-in/demo`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': client,
        ...headers,
      },
      body: new URLSearchParams(fields).toString(),
    });
  const userId = (
    db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as { id: string }
  ).id;
  return { db, server, base, post, userId };
}

test('M1: five wrong demo codes lock that client out, audited without the code; another client still gets in', async () => {
  useDemoAccessCode(CODE);
  resetDemoCodeThrottle();
  const demo = await startDemo();
  try {
    const page = await (await fetch(`${demo.base}/sign-in`)).text();
    assert.match(page, /Access code/);
    assert.doesNotMatch(page, /Dana|Priya/, 'no sample user is listed before the code');
    for (let attempt = 0; attempt < DEMO_CODE_RULES.perClient.limit; attempt += 1) {
      const wrong = await demo.post({ code: `guess-${attempt}-wrong` }, '203.0.113.7');
      assert.equal(wrong.headers.get('location'), '/sign-in?code=wrong');
    }
    const locked = await demo.post({ code: CODE, user: demo.userId }, '203.0.113.7');
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    assert.match(await locked.text(), /Too many wrong codes/);
    assert.equal(locked.headers.get('set-cookie'), null);
    const refused = auditOf(demo.db, 'demoCodeRefused');
    assert.equal(refused.length, 5);
    assert.ok(refused.every((row) => !row.after_json.includes('guess')));
    assert.match(refused[0]!.after_json, /203\.0\.113\.7/);
    const picker = await demo.post({ code: CODE }, '198.51.100.9');
    const pickerPage = await picker.text();
    assert.equal(picker.status, 200);
    assert.match(pickerPage, /Dana/);
    const ticket = /name="ticket" value="([0-9a-f]+)"/.exec(pickerPage)?.[1] ?? '';
    assert.equal(
      (await demo.post({ ticket: 'forged', user: demo.userId }, '198.51.100.9')).status,
      303,
    );
    const chosen = await demo.post({ ticket, user: demo.userId }, '198.51.100.9');
    assert.equal(chosen.headers.get('location'), '/');
    assert.match(chosen.headers.get('set-cookie') ?? '', /crm_session=/);
  } finally {
    useDemoAccessCode(undefined);
    resetDemoCodeThrottle();
    demo.server.close();
  }
});

test('M1: fifty wrong codes from many clients lock everyone out for a fixed time', () => {
  useDemoAccessCode(CODE);
  resetDemoCodeThrottle();
  try {
    const start = Date.parse('2026-12-16T12:00:00Z');
    for (let index = 0; index < DEMO_CODE_RULES.overall.limit; index += 1) {
      assert.equal(checkDemoAccessCode(`10.9.${index}.1`, 'nope-nope', start + index), 'wrong');
    }
    const later = start + 60_000;
    assert.deepEqual(checkDemoAccessCode('192.0.2.1', CODE, later), { locked: 841 });
    const after = start + 49 + DEMO_CODE_RULES.overall.lockMs;
    assert.equal(checkDemoAccessCode('192.0.2.1', CODE, after), 'right');
  } finally {
    useDemoAccessCode(undefined);
    resetDemoCodeThrottle();
  }
});

test('L1 and Info: behind an https proxy the demo session cookie is Secure and __Host- prefixed, and only that name is read', async () => {
  useDemoAccessCode(undefined);
  const demo = await startDemo();
  try {
    const https = { 'x-forwarded-proto': 'https' };
    const signedIn = await demo.post({ user: demo.userId }, '203.0.113.8', https);
    const cookie = signedIn.headers.get('set-cookie') ?? '';
    assert.match(
      cookie,
      /^__Host-crm_session=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/;.*; Secure$/,
    );
    const token = /=([0-9a-f]{64})/.exec(cookie)?.[1] ?? '';
    const asProxy = (name: string) =>
      fetch(`${demo.base}/`, {
        redirect: 'manual',
        headers: { cookie: `${name}=${token}`, ...https },
      });
    assert.equal((await asProxy('__Host-crm_session')).status, 200);
    assert.equal((await asProxy('crm_session')).status, 303);
    const plain = await demo.post({ user: demo.userId }, '203.0.113.8');
    assert.match(
      plain.headers.get('set-cookie') ?? '',
      /^crm_session=[0-9a-f]{64};[^]*Max-Age=36000$/,
    );
  } finally {
    demo.server.close();
  }
});

async function startEntra() {
  const db = freshDatabase();
  const idp = new FakeIdp();
  const server = createApp(db, 'entra', { entra: ENTRA, fetch: idp.fetch as typeof fetch });
  const base = await listen(server);
  const get = (path: string, client: string, cookie = '') =>
    fetch(`${base}${path}`, {
      redirect: 'manual',
      headers: { cookie, 'x-forwarded-for': client },
    });
  return { db, idp, server, get };
}

type Entra = Awaited<ReturnType<typeof startEntra>>;

async function signInFrom(entra: Entra, client: string, claims = {}) {
  const started = await entra.get('/auth/start', client);
  const authorize = started.headers.get('location') ?? '';
  const state = new URL(authorize).searchParams.get('state') ?? '';
  const code = entra.idp.issueCode(authorize, claims);
  const login = (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return entra.get(`/auth/callback?code=${code}&state=${encodeURIComponent(state)}`, client, login);
}

test('M2: a flood of starts from one client keeps only its own five, and another sign-in still completes', async () => {
  const entra = await startEntra();
  try {
    for (let index = 0; index < 40; index += 1) {
      assert.equal((await entra.get('/auth/start', '203.0.113.66')).status, 303);
    }
    const flooded = entra.db
      .prepare("SELECT count(*) AS n FROM oidc_logins WHERE client_key = '203.0.113.66'")
      .get() as { n: number };
    assert.equal(flooded.n, 5);
    const signedIn = await signInFrom(entra, '198.51.100.20');
    assert.equal(signedIn.status, 303);
    assert.match(signedIn.headers.get('set-cookie') ?? '', /crm_session=/);
  } finally {
    entra.server.close();
  }
});

test('L9: a refused sign-in and a sign-out are audited, with no token', async () => {
  const entra = await startEntra();
  try {
    const refused = await signInFrom(entra, '198.51.100.21', {
      roles: [],
      preferred_username: 'no.role@cu.example',
    });
    assert.equal(refused.status, 403);
    const rows = auditOf(entra.db, 'refused');
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.after_json, /no_access/);
    assert.match(rows[0]!.after_json, /no\.role@cu\.example/);
    assert.match(rows[0]!.after_json, /198\.51\.100\.21/);
    const signedIn = await signInFrom(entra, '198.51.100.22');
    const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const token = cookie.split('=')[1] ?? '';
    const session = findSession(entra.db, token);
    assert.ok(session);
    const out = await fetch(`${new URL(signedIn.url).origin}/sign-out`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ _csrf: session.csrfToken }).toString(),
    });
    assert.equal(out.status, 303);
    const outRows = auditOf(entra.db, 'signedOut');
    assert.equal(outRows.length, 1);
    assert.equal(outRows[0]!.actor_id, session.actor.id);
    assert.doesNotMatch(outRows[0]!.after_json, new RegExp(token));
  } finally {
    entra.server.close();
  }
});

test('L10: a role change or a disabled account takes effect on the very next request', () => {
  const db = freshDatabase();
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, status, created_at, updated_at)
     VALUES ('u-1', 'u1@cu.example', 'U One', 'manager', 'active', 'x', 'x')`,
  ).run();
  const token = createSession(db, 'u-1');
  assert.equal(findSession(db, token)?.actor.role, 'manager');
  db.prepare("UPDATE users SET role = 'analyst' WHERE id = 'u-1'").run();
  assert.equal(findSession(db, token)?.actor.role, 'analyst');
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'u-1'").run();
  assert.equal(findSession(db, token), null);
});
