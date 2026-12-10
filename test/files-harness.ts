import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { createDemoMicrosoft } from '../src/demo/microsoft.ts';
import { seedDemo } from '../src/demo/seed.ts';
import type { DemoSeed } from '../src/demo/seed.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { createApp } from '../src/http/app.ts';

export type Rule = (url: string, init: RequestInit | undefined) => Response | null;

export type Harness = {
  db: DatabaseSync;
  server: Server;
  base: string;
  seed: DemoSeed;
  /** Every Graph drive request: its address and the token it carried. */
  drive: { url: string; token: string }[];
};

/** A seeded demo app whose Microsoft can be bent by a rule, with every drive call recorded. */
export async function start(
  rule: Rule = () => null,
  /** Rewrites the text of every drive GET answer, so a test can give a stored file another name. */
  rewrite: (text: string) => string = (text) => text,
): Promise<Harness> {
  const db = openDatabase(':memory:');
  migrate(db);
  const seed = seedDemo(db);
  const inner = createDemoMicrosoft().fetch;
  const drive: Harness['drive'] = [];
  const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/drive')) {
      const token = new Headers(init?.headers).get('authorization') ?? '';
      drive.push({ url, token: token.replace('Bearer ', '') });
    }
    const forced = rule(url, init);
    if (forced) {
      return forced;
    }
    const answer = await inner(input, init);
    const reading = url.includes('/drive') && (init?.method ?? 'GET') === 'GET';
    if (!reading) {
      return answer;
    }
    const text = await answer.text();
    return new Response(rewrite(text), { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  const server = createApp(db, 'demo', { fetch: wrapped });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, server, base, seed, drive };
}

export type Browser = { cookie: string; csrf: string; email: string };

export function emailOf(key: string): string {
  return DEMO_USERS.find((user) => user.key === key)?.email ?? '';
}

export async function signIn(harness: Harness, key: string): Promise<Browser> {
  const email = emailOf(key);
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
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const session = harness.db
    .prepare('SELECT csrf_token FROM sessions WHERE user_id = ?')
    .get(row.id) as { csrf_token: string };
  return { cookie, csrf: session.csrf_token, email };
}

export function get(harness: Harness, browser: Browser, path: string) {
  return fetch(`${harness.base}${path}`, {
    redirect: 'manual',
    headers: { cookie: browser.cookie },
  });
}

export function post(harness: Harness, browser: Browser, path: string, fields = {}) {
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: browser.cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      _csrf: browser.csrf,
      idempotencyKey: crypto.randomUUID(),
      ...fields,
    }).toString(),
  });
}

/** Connects the browser's user to the demo Outlook, which also turns their files on. */
export async function connect(harness: Harness, browser: Browser): Promise<void> {
  await post(harness, browser, '/me/outlook/connect');
}

export function upload(
  harness: Harness,
  browser: Browser,
  path: string,
  file: { name: string; bytes: Uint8Array },
  csrf = browser.csrf,
) {
  const form = new FormData();
  form.set('_csrf', csrf);
  form.set('file', new Blob([Buffer.from(file.bytes)]), file.name);
  return fetch(`${harness.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: browser.cookie, 'sec-fetch-site': 'same-origin' },
    body: form,
  });
}

export function close(harness: Harness): Promise<void> {
  return new Promise((resolve) => {
    harness.server.close(() => resolve());
    harness.server.closeAllConnections();
  });
}
