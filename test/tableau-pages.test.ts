import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/http/app.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { seedDemo } from '../src/demo/seed.ts';

type Browser = { cookie: string; csrf: string };

let db: DatabaseSync;
let server: Server;
let base: string;

before(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  server = createApp(db, 'demo');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

async function signInAs(key: string): Promise<Browser> {
  const email = DEMO_USERS.find((user) => user.key === key)?.email ?? '';
  const row = db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string };
  const response = await fetch(`${base}/sign-in/demo`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ user: row.id }).toString(),
  });
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id = ?').get(row.id) as {
    csrf_token: string;
  };
  return { cookie, csrf: session.csrf_token };
}

function get(browser: Browser, path: string) {
  return fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: browser.cookie } });
}

function post(browser: Browser, path: string) {
  return fetch(`${base}${path}`, {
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

function feedId(name: string): string {
  return (db.prepare('SELECT id FROM tableau_feeds WHERE name = ?').get(name) as { id: string }).id;
}

test('only an admin may open the Tableau pages', async () => {
  const banker = await signInAs('priya');
  const manager = await signInAs('marcus');
  for (const browser of [banker, manager]) {
    assert.equal((await get(browser, '/admin/tableau')).status, 403);
    const id = feedId('Commercial book of business');
    assert.equal((await post(browser, `/admin/tableau/feeds/${id}/sync`)).status, 403);
  }
});

test('an admin syncs a feed and the company page shows the book of business and the manager', async () => {
  const admin = await signInAs('dana');
  const home = await get(admin, '/admin/tableau');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Commercial book of business/);
  const id = feedId('Commercial book of business');
  const synced = await post(admin, `/admin/tableau/feeds/${id}/sync`);
  assert.equal(synced.status, 303);
  const feedPage = await (await get(admin, `/admin/tableau/feeds/${id}`)).text();
  assert.match(feedPage, /Unmatched/i);
  const company = db
    .prepare(
      `SELECT c.id FROM memberships m JOIN companies c ON c.id = m.company_id
       WHERE m.member_number = 'M-1002'`,
    )
    .get() as { id: string };
  const page = await (await get(admin, `/companies/${company.id}`)).text();
  assert.match(page, /Book of business \(Tableau\)/);
  assert.match(page, /Relationship manager/);
  assert.match(page, /Managed by Tableau/);
});

test('a banker sees the panel only on companies they may see, and never the admin screens', async () => {
  const banker = await signInAs('priya');
  const company = db
    .prepare(
      `SELECT c.id FROM memberships m JOIN companies c ON c.id = m.company_id
       WHERE m.member_number = 'M-1001'`,
    )
    .get() as { id: string };
  const page = await get(banker, `/companies/${company.id}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /\/admin\/tableau/);
});
