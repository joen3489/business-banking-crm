import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { resolveAuthMode } from '../src/auth/actor.ts';
import type { Actor } from '../src/auth/actor.ts';
import { visibleSql } from '../src/auth/scope.ts';
import { sightOf } from '../src/auth/sight.ts';
import { setDemoBanner } from '../src/http/html.ts';
import { createApp } from '../src/http/app.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { count, run, statusOf } from './helpers.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = openDatabase(':memory:');
  migrate(db);
  const server = createApp(db, 'demo');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

type Browser = { cookie: string; csrf: string };

async function signInAs(harness: Harness, email: string): Promise<Browser> {
  const row = harness.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as {
    id: string;
  };
  const response = await fetch(`${harness.base}/sign-in/demo`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ user: row.id }).toString(),
  });
  assert.equal(response.status, 303);
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const session = harness.db
    .prepare('SELECT csrf_token FROM sessions WHERE user_id = ?')
    .get(row.id) as { csrf_token: string };
  return { cookie, csrf: session.csrf_token };
}

function userEmail(key: string): string {
  return DEMO_USERS.find((candidate) => candidate.key === key)?.email ?? '';
}

function get(harness: Harness, browser: Browser | null, path: string) {
  return fetch(`${harness.base}${path}`, {
    redirect: 'manual',
    headers: { cookie: browser?.cookie ?? '' },
  });
}

function post(harness: Harness, browser: Browser, path: string) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: browser.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ _csrf: browser.csrf }).toString(),
  });
}

test('demo mode is refused in production and beside a real tenant', () => {
  assert.equal(resolveAuthMode({ CRM_AUTH_MODE: 'demo', NODE_ENV: 'development' }), 'demo');
  assert.throws(
    () => resolveAuthMode({ CRM_AUTH_MODE: 'demo', NODE_ENV: 'production' }),
    /refused when NODE_ENV=production/,
  );
  assert.equal(
    resolveAuthMode({ CRM_AUTH_MODE: 'demo', NODE_ENV: 'production', CRM_ALLOW_DEMO: '1' }),
    'demo',
  );
  assert.throws(
    () => resolveAuthMode({ CRM_AUTH_MODE: 'demo', ENTRA_CLIENT_SECRET: 'real-secret' }),
    /ENTRA_CLIENT_SECRET/,
  );
  assert.throws(
    () =>
      resolveAuthMode({
        CRM_AUTH_MODE: 'demo',
        NODE_ENV: 'production',
        CRM_ALLOW_DEMO: '1',
        ENTRA_CLIENT_SECRET: 'real-secret',
      }),
    /ENTRA_CLIENT_SECRET/,
  );
});

test('the picker lists the demo users and signs one in with a real session', async () => {
  const harness = await start();
  try {
    const picker = await get(harness, null, '/sign-in');
    const text = await picker.text();
    assert.equal(picker.status, 200);
    for (const demo of DEMO_USERS) {
      assert.match(text, new RegExp(demo.name));
    }
    assert.match(text, /Demo: fictional test data/);
    const priya = await signInAs(harness, userEmail('priya'));
    assert.equal(count(harness.db, 'sessions'), 1);
    const today = await get(harness, priya, '/');
    assert.equal(today.status, 200);
    assert.match(await today.text(), /Demo: fictional test data/);
    const forged = await fetch(`${harness.base}/sign-in/demo`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.test' },
      body: 'user=x',
    });
    assert.equal(forged.status, 403);
    const out = await post(harness, priya, '/sign-out');
    assert.equal(out.headers.get('location'), '/sign-in');
    assert.equal(count(harness.db, 'sessions'), 0);
  } finally {
    harness.server.close();
    setDemoBanner(false);
  }
});

test('connecting in demo mode logs the mailbox and skips the sensitive message', async () => {
  const harness = await start();
  try {
    seedDemo(harness.db, '2026-12-10');
    const priya = await signInAs(harness, userEmail('priya'));
    const connect = await post(harness, priya, '/me/outlook/connect');
    assert.equal(connect.status, 303);
    assert.equal(connect.headers.get('location'), '/me/outlook');
    const logged = harness.db
      .prepare('SELECT subject FROM mail_messages ORDER BY subject')
      .all() as { subject: string }[];
    const subjects = logged.map((row) => row.subject);
    assert.ok(subjects.includes('Equipment quote'));
    assert.ok(!subjects.includes('Wire details for closing'));
    assert.ok(!subjects.includes('Spring paper catalog'));
    assert.ok(count(harness.db, "activities WHERE origin = 'outlook'") >= 5);
    const page = await (await get(harness, priya, '/me/outlook')).text();
    assert.match(page, new RegExp(userEmail('priya')));
  } finally {
    harness.server.close();
    setDemoBanner(false);
  }
});

test('another banker cannot see or change a demo connection', async () => {
  const harness = await start();
  try {
    const priya = await signInAs(harness, userEmail('priya'));
    await post(harness, priya, '/me/outlook/connect');
    const tom = await signInAs(harness, userEmail('tom'));
    const own = await (await get(harness, tom, '/me/outlook')).text();
    assert.ok(!own.includes(userEmail('priya')));
    assert.match(own, /not connected/);
    assert.equal((await get(harness, tom, '/admin/outlook')).status, 403);
    const connection = harness.db.prepare('SELECT id FROM mail_connections').get() as {
      id: string;
    };
    const tomRow = harness.db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(userEmail('tom')) as {
      id: string;
    };
    const refused = statusOf(() =>
      run(harness.db, { id: tomRow.id, name: 'Tom Reyes', role: 'banker' }, 'mail.disconnect', {
        id: connection.id,
      }),
    );
    assert.equal(refused, 404);
    assert.equal((await post(harness, tom, '/me/outlook/disconnect')).status, 404);
    const status = harness.db.prepare('SELECT status FROM mail_connections').get() as {
      status: string;
    };
    assert.equal(status.status, 'active');
  } finally {
    harness.server.close();
    setDemoBanner(false);
  }
});

test('the seed runs on a fresh database and fills every commercial stage', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, '2026-12-10');
  assert.equal(count(db, 'companies'), 36);
  assert.equal(count(db, 'contacts'), 62);
  assert.equal(count(db, 'prospect_lists'), 6);
  assert.equal(count(db, 'prospect_entries'), 21);
  assert.equal(count(db, 'deals'), 61);
  assert.equal(count(db, 'loans'), 18);
  assert.ok(count(db, 'saved_reports') >= 2);
  const stages = db
    .prepare(
      `SELECT s.key, count(*) AS n FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       JOIN pipelines p ON p.id = d.pipeline_id WHERE p.key = 'commercial' GROUP BY s.key`,
    )
    .all() as { key: string; n: number }[];
  const keys = stages.map((row) => row.key).sort();
  assert.deepEqual(keys, [
    'application',
    'approved',
    'booked',
    'closing',
    'discovery',
    'lead',
    'lost',
    'underwriting',
  ]);
  const overdue = db
    .prepare("SELECT count(*) AS n FROM tasks WHERE status = 'open' AND due_on < '2026-12-10'")
    .get() as { n: number };
  assert.ok(overdue.n >= 2);
});

test('the teams walkthrough: open teams see each other, Special Assets is walled', async () => {
  const harness = await start();
  try {
    seedDemo(harness.db, '2026-12-10');
    const special = harness.db
      .prepare(
        `SELECT d.id FROM deals d JOIN units u ON u.id = d.unit_id WHERE u.name = 'Special Assets'`,
      )
      .all() as { id: string }[];
    const tomsDeal = harness.db
      .prepare('SELECT d.id FROM deals d JOIN users o ON o.id = d.owner_id WHERE o.email = ?')
      .get(userEmail('tom')) as { id: string };
    assert.equal(special.length, 4);
    const status = async (key: string, id: string) =>
      (await get(harness, await signInAs(harness, userEmail(key)), `/deals/${id}`)).status;
    assert.equal(await status('priya', tomsDeal.id), 200);
    for (const key of ['priya', 'tom', 'marcus']) {
      assert.equal(await status(key, special[0]!.id), 404);
    }
    for (const key of ['renee', 'omar', 'dana', 'lena']) {
      assert.equal(await status(key, special[0]!.id), 200);
    }
    assert.equal(await status('renee', tomsDeal.id), 404);
    const priya = await signInAs(harness, userEmail('priya'));
    const list = await (await get(harness, priya, '/deals?owner=')).text();
    assert.ok(special.every((row) => !list.includes(row.id)));
    const renee = await signInAs(harness, userEmail('renee'));
    const own = await (await get(harness, renee, '/deals?owner=')).text();
    assert.ok(special.every((row) => own.includes(row.id)));
  } finally {
    harness.server.close();
    setDemoBanner(false);
  }
});

function postForm(
  harness: Harness,
  browser: Browser,
  path: string,
  fields: Record<string, string>,
) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: browser.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ _csrf: browser.csrf, ...fields }).toString(),
  });
}

test('the demo Not logged list fills as soon as the banker turns it on, and stays private', async () => {
  const harness = await start();
  try {
    seedDemo(harness.db, '2026-12-10');
    const priya = await signInAs(harness, userEmail('priya'));
    await post(harness, priya, '/me/outlook/connect');
    const off = harness.db.prepare('SELECT id, keep_unlogged FROM mail_connections').get() as {
      id: string;
      keep_unlogged: number;
    };
    assert.equal(off.keep_unlogged, 0, 'the list stays off until the banker turns it on');
    assert.equal(count(harness.db, 'mail_unlogged'), 0);
    const saved = await postForm(harness, priya, '/me/outlook/not-logged/setting', {
      enabled: 'on',
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(saved.status, 303);
    const list = await (await get(harness, priya, '/me/outlook/not-logged')).text();
    assert.match(list, /sales@bulkpaper-supply\.test/);
    assert.match(list, /j\.alvarez@ridgeline-dental-lab\.test/);
    assert.doesNotMatch(list, /Wire details for closing/);
    const tom = await signInAs(harness, userEmail('tom'));
    const other = await get(harness, tom, `/me/outlook/not-logged?connection=${off.id}`);
    assert.doesNotMatch(await other.text(), /bulkpaper-supply/);
  } finally {
    harness.server.close();
    setDemoBanner(false);
  }
});

test('the demo seeds open and won deals on the non-lending pipelines, inside the team walls', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, '2026-12-10');
  const byPipeline = db
    .prepare(
      `SELECT p.key, d.status, count(*) AS n, count(DISTINCT d.stage_id) AS stages,
         count(DISTINCT d.owner_id) AS owners
       FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       WHERE p.key IN ('deposits', 'cards') GROUP BY p.key, d.status ORDER BY p.key, d.status`,
    )
    .all() as { key: string; status: string; n: number; stages: number; owners: number }[];
  assert.deepEqual(
    byPipeline.map((row) => [row.key, row.status, row.n, row.stages, row.owners]),
    [
      ['cards', 'open', 4, 4, 2],
      ['cards', 'won', 1, 1, 1],
      ['deposits', 'open', 9, 4, 2],
      ['deposits', 'won', 2, 1, 2],
    ],
  );
  const families = db
    .prepare(
      `SELECT DISTINCT pr.family FROM deals d JOIN companies c ON c.id = d.company_id
       JOIN products pr ON pr.key = d.product
       WHERE c.legal_name = 'Saltmarsh Seafood Co' AND d.status = 'open' ORDER BY pr.family`,
    )
    .all() as { family: string }[];
  assert.deepEqual(
    families.map((row) => row.family),
    ['cards', 'conventional_lending', 'deposits', 'treasury'],
  );
  const renee = db
    .prepare("SELECT id, display_name AS name, role FROM users WHERE email LIKE 'renee%'")
    .get() as unknown as Actor;
  const walled = db
    .prepare(
      `SELECT count(*) AS n FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       WHERE p.key IN ('deposits', 'cards') AND ${visibleSql(sightOf(db, renee), 'deals', 'd')}`,
    )
    .get() as { n: number };
  assert.equal(walled.n, 0, 'Special Assets does not see Business Banking product deals');
});
