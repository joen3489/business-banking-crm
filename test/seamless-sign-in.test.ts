import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/http/app.ts';
import { ENTRA, FakeIdp } from './fake-idp.ts';
import { freshDatabase } from './helpers.ts';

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

function cookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

function stateOf(response: Response): string {
  return new URL(response.headers.get('location') ?? '').searchParams.get('state') ?? '';
}

test('an unauthenticated page request goes straight to Microsoft with prompt=none', async () => {
  const harness = await start();
  try {
    const first = await get(harness, '/companies?q=acme');
    assert.equal(first.status, 303);
    const target = first.headers.get('location') ?? '';
    assert.equal(target, '/auth/start?silent=1&returnTo=%2Fcompanies%3Fq%3Dacme');
    const started = await get(harness, target);
    const authorize = new URL(started.headers.get('location') ?? '');
    assert.equal(authorize.host, 'login.microsoftonline.com');
    assert.equal(authorize.searchParams.get('prompt'), 'none');
    assert.match(cookieOf(started), /^crm_login=/);
  } finally {
    harness.server.close();
  }
});

test('a silent sign-in that succeeds lands on the page asked for', async () => {
  const harness = await start();
  try {
    const started = await get(harness, '/auth/start?silent=1&returnTo=%2Fcompanies');
    const authorize = started.headers.get('location') ?? '';
    const code = harness.idp.issueCode(authorize, { roles: ['CRM.Banker'] });
    const query = `code=${code}&state=${encodeURIComponent(stateOf(started))}`;
    const callback = await get(harness, `/auth/callback?${query}`, cookieOf(started));
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), '/companies');
  } finally {
    harness.server.close();
  }
});

test('login_required retries once without prompt=none, and a second failure does not loop', async () => {
  const harness = await start();
  try {
    const started = await get(harness, '/auth/start?silent=1&returnTo=%2Ftasks');
    const failed = await get(
      harness,
      `/auth/callback?error=login_required&state=${encodeURIComponent(stateOf(started))}`,
      cookieOf(started),
    );
    assert.equal(failed.status, 303);
    const retry = new URL(failed.headers.get('location') ?? '');
    assert.equal(retry.host, 'login.microsoftonline.com');
    assert.equal(retry.searchParams.has('prompt'), false);
    const again = await get(
      harness,
      `/auth/callback?error=login_required&state=${encodeURIComponent(stateOf(failed))}`,
      cookieOf(failed),
    );
    assert.equal(again.status, 400);
  } finally {
    harness.server.close();
  }
});

test('interaction_required and consent_required also retry; other errors do not', async () => {
  const harness = await start();
  try {
    const cases: Array<[string, number]> = [
      ['interaction_required', 303],
      ['consent_required', 303],
      ['access_denied', 400],
    ];
    for (const [error, status] of cases) {
      const started = await get(harness, '/auth/start?silent=1');
      const query = `error=${error}&state=${encodeURIComponent(stateOf(started))}`;
      const result = await get(harness, `/auth/callback?${query}`, cookieOf(started));
      assert.equal(result.status, status, error);
    }
  } finally {
    harness.server.close();
  }
});

test('the signed-out page does not redirect, and its button is not silent', async () => {
  const harness = await start();
  try {
    const page = await get(harness, '/sign-in?signedOut=1');
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.match(text, /You are signed out/);
    assert.match(text, /href="\/auth\/start\?returnTo=/);
    assert.doesNotMatch(text, /silent/);
    assert.doesNotMatch(await (await get(harness, '/sign-in')).text(), /You are signed out/);
  } finally {
    harness.server.close();
  }
});

test('API paths still answer 401; a POST is sent to the sign-in page', async () => {
  const harness = await start();
  try {
    assert.equal((await get(harness, '/api/anything')).status, 401);
    const post = await fetch(`${harness.base}/companies`, { method: 'POST', redirect: 'manual' });
    assert.notEqual(post.headers.get('location')?.startsWith('/auth/start'), true);
  } finally {
    harness.server.close();
  }
});
