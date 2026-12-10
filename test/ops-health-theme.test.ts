import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { LOCAL_CSRF_TOKEN } from '../src/auth/actor.ts';
import { latestMigrationVersion } from '../src/db/migrate.ts';
import { createApp } from '../src/http/app.ts';
import { healthReport } from '../src/ops/health.ts';
import { freshDatabase } from './helpers.ts';

async function withApp<Result>(
  action: (base: string, db: ReturnType<typeof freshDatabase>) => Promise<Result>,
): Promise<Result> {
  const db = freshDatabase();
  const server: Server = createApp(db, 'local', { log: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await action(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, db);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

function postTheme(base: string, fields: Record<string, string>): Promise<Response> {
  const body = new URLSearchParams({ _csrf: LOCAL_CSRF_TOKEN, ...fields });
  return fetch(`${base}/me/theme`, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}

test('/healthz reports ok with database, migrations and version', async () => {
  await withApp(async (base) => {
    const reply = await fetch(`${base}/healthz`);
    assert.equal(reply.status, 200);
    const body = (await reply.json()) as ReturnType<typeof healthReport>;
    assert.equal(body.ok, true);
    assert.equal(body.db, true);
    assert.equal(body.migrations.pending, 0);
    assert.equal(body.migrations.latest, latestMigrationVersion());
    assert.equal(body.lastSyncAt, null);
    assert.match(body.version, /^\d+\.\d+\.\d+/);
  });
});

test('/healthz answers 503 when the database is gone', async () => {
  await withApp(async (base, db) => {
    db.close();
    const reply = await fetch(`${base}/healthz`);
    assert.equal(reply.status, 503);
    const body = (await reply.json()) as ReturnType<typeof healthReport>;
    assert.equal(body.ok, false);
    assert.equal(body.db, false);
    assert.equal(body.migrations.applied, null);
  });
});

test('/healthz answers 503 while a migration is pending', async () => {
  await withApp(async (base, db) => {
    db.exec(`PRAGMA user_version = ${latestMigrationVersion() - 1}`);
    const reply = await fetch(`${base}/healthz`);
    assert.equal(reply.status, 503);
    const body = (await reply.json()) as ReturnType<typeof healthReport>;
    assert.equal(body.ok, false);
    assert.equal(body.db, true);
    assert.equal(body.migrations.pending, 1);
  });
});

test('a Light or Dark choice persists in a cookie and sets the page theme', async () => {
  await withApp(async (base) => {
    const system = await (await fetch(`${base}/`)).text();
    assert.ok(system.includes('data-theme="system"'));
    assert.ok(system.includes('aria-pressed="true"'));

    const light = await (
      await fetch(`${base}/`, { headers: { cookie: 'crm_theme=light' } })
    ).text();
    assert.ok(light.includes('data-theme="light"'));

    const reply = await postTheme(base, { theme: 'dark', returnTo: '/tasks' });
    assert.equal(reply.status, 303);
    assert.equal(reply.headers.get('location'), '/tasks');
    const cookie = reply.headers.get('set-cookie') ?? '';
    assert.match(cookie, /^crm_theme=dark;/);
    assert.match(cookie, /Max-Age=31536000/);

    const dark = await (await fetch(`${base}/`, { headers: { cookie: 'crm_theme=dark' } })).text();
    assert.ok(dark.includes('<html lang="en" data-theme="dark">'));
    assert.ok(/value="dark"\s+aria-pressed="true"/.test(dark));
  });
});

test('choosing System clears the cookie; bad choices and outside return paths are refused', async () => {
  await withApp(async (base) => {
    const system = await postTheme(base, { theme: 'system', returnTo: '//evil.example' });
    assert.equal(system.headers.get('location'), '/');
    assert.match(system.headers.get('set-cookie') ?? '', /crm_theme=system; .*Max-Age=0/);
    assert.equal((await postTheme(base, { theme: 'purple' })).status, 400);
    const noToken = await fetch(`${base}/me/theme`, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'theme=dark',
    });
    assert.equal(noToken.status, 403);
  });
});

test('the stylesheet carries light and dark values for every colour token', async () => {
  await withApp(async (base) => {
    const css = await (await fetch(`${base}/static/styles.css`)).text();
    assert.ok(css.includes('color-scheme: light dark'));
    assert.ok(css.includes(":root[data-theme='dark']"));
    assert.ok(css.includes('--ink: light-dark('));
    assert.ok(css.includes('--focus-ring: light-dark('));
  });
});
