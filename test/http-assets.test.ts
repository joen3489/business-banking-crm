import assert from 'node:assert/strict';
import http from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../src/http/app.ts';
import { requestLogLine } from '../src/http/security.ts';
import { STYLESHEET_URL } from '../src/http/static-assets.ts';
import { freshDatabase } from './helpers.ts';
import { addCompany } from './loan-fixtures.ts';

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

async function withApp<Result>(
  action: (base: string, lines: string[], db: ReturnType<typeof freshDatabase>) => Promise<Result>,
): Promise<Result> {
  const db = freshDatabase();
  const lines: string[] = [];
  const server: Server = createApp(db, 'local', { log: (line) => lines.push(line) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await action(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, lines, db);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

function rawGet(url: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      })
      .on('error', reject);
  });
}

test('pages link the hashed stylesheet, which is cached for a year', async () => {
  await withApp(async (base) => {
    assert.match(STYLESHEET_URL, /^\/static\/styles\.[0-9a-f]{12}\.css$/);
    const page = await rawGet(`${base}/`);
    assert.equal(page.status, 200);
    assert.ok(page.body.toString().includes(`href="${STYLESHEET_URL}"`));
    assert.equal(page.headers['cache-control'], 'no-store');
    const css = await rawGet(`${base}${STYLESHEET_URL}`);
    assert.equal(css.status, 200);
    assert.equal(css.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.match(String(css.headers['content-type']), /^text\/css/);
    const plain = await rawGet(`${base}/static/styles.css`);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['cache-control'], 'public, max-age=300');
    assert.equal(plain.body.toString(), css.body.toString());
    const stale = await rawGet(`${base}/static/styles.000000000000.css`);
    assert.equal(stale.status, 404);
  });
});

test('HTML, CSS and CSV are gzipped when the client accepts it, and only then', async () => {
  await withApp(async (base) => {
    const gzipHeader = { 'accept-encoding': 'gzip, deflate' };
    const css = await rawGet(`${base}${STYLESHEET_URL}`, gzipHeader);
    assert.equal(css.headers['content-encoding'], 'gzip');
    assert.equal(css.headers.vary, 'Accept-Encoding');
    const plainCss = await rawGet(`${base}${STYLESHEET_URL}`);
    assert.equal(plainCss.headers['content-encoding'], undefined);
    assert.equal(gunzipSync(css.body).toString(), plainCss.body.toString());
    assert.ok(css.body.length < plainCss.body.length);
    const page = await rawGet(`${base}/`, gzipHeader);
    assert.equal(page.headers['content-encoding'], 'gzip');
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.match(gunzipSync(page.body).toString(), /<!doctype html>/);
    const refused = await rawGet(`${base}/`, { 'accept-encoding': 'gzip;q=0' });
    assert.equal(refused.headers['content-encoding'], undefined);
  });
});

test('one JSON line per request names the route pattern, never the path ids or query', async () => {
  await withApp(async (base, lines, db) => {
    const company = addCompany(db, 'Secret Name Bakery');
    await rawGet(`${base}/companies/${company}?q=alice%40example.com`);
    await rawGet(`${base}/no/such/page`);
    assert.equal(lines.length, 2);
    const [first, second] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(first!.route, '/companies/:id');
    assert.equal(first!.method, 'GET');
    assert.equal(first!.status, 200);
    assert.equal(first!.role, 'admin');
    assert.equal(typeof first!.ms, 'number');
    assert.equal(typeof first!.requestId, 'string');
    assert.equal(second!.route, 'unmatched');
    const text = lines.join('\n');
    assert.ok(!text.includes(company));
    assert.ok(!text.includes('alice'));
    assert.ok(!text.includes('Secret'));
  });
});

test('a request slower than 500 ms or a server error is logged as a warning', () => {
  const entry = {
    requestId: 'r',
    method: 'GET',
    route: '/x',
    status: 200,
    ms: 120,
    userId: null,
    role: null,
  };
  assert.equal(JSON.parse(requestLogLine(entry)).level, 'info');
  const slow = JSON.parse(requestLogLine({ ...entry, ms: 501 }));
  assert.equal(slow.level, 'warn');
  assert.equal(slow.slow, true);
  assert.equal(JSON.parse(requestLogLine({ ...entry, status: 500 })).level, 'warn');
});

test('/healthz checks the database and reports the age of the last mail sync', async () => {
  await withApp(async (base, _lines, db) => {
    const empty = await rawGet(`${base}/healthz`);
    const body = JSON.parse(empty.body.toString());
    assert.equal(body.ok, true);
    assert.equal(body.mailSyncAgeSeconds, null);
    assert.equal(body.lastSyncAt, null);
    db.prepare(
      `INSERT INTO mail_connections (id, user_id, mailbox, entra_oid, status, last_success_at, connected_at, created_at, updated_at)
       VALUES ('c1', 'test-banker', 'b@cu.example', 'oid', 'active', ?, 'x', 'x', 'x')`,
    ).run(new Date(Date.now() - 90_000).toISOString());
    const reply = JSON.parse((await rawGet(`${base}/healthz`)).body.toString()) as {
      mailSyncAgeSeconds: number;
    };
    assert.ok(reply.mailSyncAgeSeconds >= 90 && reply.mailSyncAgeSeconds < 120);
    db.close();
    assert.equal((await rawGet(`${base}/healthz`)).status, 503);
  });
});
