import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { routes } from '../src/http/routes.ts';
import { ADMIN, BANKER, count, freshDatabase, run } from './helpers.ts';
import { addCompany } from './loan-fixtures.ts';
import { startClient } from './sight-client.ts';
import { fillPath, isGet } from './sight-routes.ts';
import { buildWorld } from './sight-world.ts';

type Reply = { status: number; type: string };

async function withServer<Result>(
  db: DatabaseSync,
  actor: Actor,
  action: (get: (path: string) => Promise<Reply>) => Promise<Result>,
): Promise<Result> {
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = `crm_session=${createSession(db, actor.id)}`;
  try {
    return await action(async (path) => {
      const response = await fetch(base + path, { headers: { cookie }, redirect: 'manual' });
      await response.text();
      return { status: response.status, type: response.headers.get('content-type') ?? '' };
    });
  } finally {
    server.close();
  }
}

function setBankerCsv(db: DatabaseSync, allowed: boolean): void {
  const settings = db.prepare('SELECT version FROM access_settings').get() as { version: number };
  run(
    db,
    ADMIN,
    'accessSettings.update',
    {
      id: 'main',
      analystsReadAudit: false,
      csvManager: true,
      csvBanker: allowed,
      csvAnalyst: true,
    },
    settings.version,
  );
}

test('every registered route that answers a CSV file is gated by the download setting and logged', async () => {
  const world = buildWorld();
  const banker = world.actors.northBanker;
  const paths = routes
    .filter(isGet)
    .map((route) => fillPath(route.pattern, world, 'north'))
    .filter((path) => !path.startsWith('/auth/'));
  const all = [...new Set([...paths, '/loans.csv', '/deals.csv', '/companies.csv'])];
  const csvPaths: string[] = [];
  await withServer(world.db, banker, async (get) => {
    for (const path of all) {
      const before = count(world.db, 'audit_log');
      const reply = await get(path);
      if (reply.type.startsWith('text/csv')) {
        csvPaths.push(path);
        assert.equal(count(world.db, 'audit_log'), before + 1, `${path} is not logged`);
      }
    }
  });
  assert.ok(
    csvPaths.some((path) => /^\/prospecting\/[^/]+\/csv$/.test(path)),
    csvPaths.join(' '),
  );
  assert.ok(csvPaths.length >= 8, csvPaths.join(' '));
  setBankerCsv(world.db, false);
  const logged = count(world.db, 'audit_log');
  await withServer(world.db, banker, async (get) => {
    for (const path of csvPaths) {
      const reply = await get(path);
      assert.equal(reply.status, 403, `${path} escapes the download setting`);
      assert.doesNotMatch(reply.type, /csv/);
    }
  });
  assert.equal(count(world.db, 'audit_log'), logged);
});

test('search text with digits never stops a download and is masked in the audit log', async () => {
  const db = freshDatabase();
  addCompany(db, 'Acme Savings Supply');
  const client = await startClient(db);
  try {
    const paths = [
      '/loans.csv?q=100200300400',
      '/companies.csv?q=Acme+Savings+10250',
      '/contacts.csv?q=021000021',
      '/companies.csv?q=Acme',
    ];
    for (const path of paths) {
      assert.equal((await client.get(ADMIN, path)).status, 200, path);
    }
    const rows = db
      .prepare("SELECT after_json FROM audit_log WHERE command = 'export.csv' ORDER BY id")
      .all() as { after_json: string }[];
    const filters = rows.map((row) => (JSON.parse(row.after_json) as { filters: string }).filters);
    assert.deepEqual(filters, ['q=[number]', 'q=Acme Savings [number]', 'q=[number]', 'q=Acme']);
  } finally {
    client.close();
  }
});

test('export.csv cannot be run through the command API, only by the server', async () => {
  const db = freshDatabase();
  const client = await startClient(db);
  try {
    const forged = await client.command(BANKER, {
      command: 'export.csv',
      idempotencyKey: randomUUID(),
      input: { route: '/companies.csv', filters: '', rowCount: 5 },
    });
    assert.equal(forged.status, 403);
    assert.equal(count(db, 'audit_log'), 0);
  } finally {
    client.close();
  }
});
