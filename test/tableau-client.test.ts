import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  DEFAULT_API_VERSION,
  TableauError,
  createTableauClient,
  loadTableauConfig,
} from '../src/tableau/client.ts';
import type { TableauConfig } from '../src/tableau/client.ts';

type Seen = { method: string; url: string; auth: string | undefined; body: string };
type Behavior = {
  rejectSignIn?: boolean;
  expireOnce?: boolean;
  delayMs?: number;
  csv?: string;
};

/** A local stand-in for Tableau's REST API, recording what the client sends. */
async function fakeTableau(behavior: Behavior = {}) {
  const seen: Seen[] = [];
  let signIns = 0;
  let expired = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const url = req.url ?? '';
      seen.push({
        method: req.method ?? '',
        url,
        auth: req.headers['x-tableau-auth'] as string | undefined,
        body,
      });
      reply(url, req.method ?? '', res);
    });
  });
  const reply = (url: string, method: string, res: http.ServerResponse) => {
    if (url.endsWith('/auth/signin')) {
      signIns += 1;
      res.statusCode = behavior.rejectSignIn ? 401 : 200;
      res.end(
        JSON.stringify({ credentials: { token: `token-${signIns}`, site: { id: 'site-1' } } }),
      );
    } else if (url.endsWith('/auth/signout')) {
      res.statusCode = 204;
      res.end();
    } else if (url.includes('/data') && behavior.expireOnce && !expired) {
      expired = true;
      res.statusCode = 401;
      res.end();
    } else if (url.includes('/data')) {
      setTimeout(() => res.end(behavior.csv ?? 'A,B\n1,2\n'), behavior.delayMs ?? 0);
    } else if (url.includes('/views')) {
      res.end(
        JSON.stringify({
          views: {
            view: [{ id: 'v1', name: 'Book', contentUrl: 'W/sheets/Book', workbook: { id: 'w1' } }],
          },
        }),
      );
    } else {
      res.end(JSON.stringify({ workbooks: { workbook: [{ id: 'w1', name: 'Relationships' }] } }));
    }
    void method;
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, baseUrl, signIns: () => signIns, stop: () => server.close() };
}

function configFor(baseUrl: string, extra: Partial<TableauConfig> = {}): TableauConfig {
  return {
    baseUrl,
    site: 'north',
    tokenName: 'crm',
    tokenSecret: 'sekret',
    apiVersion: DEFAULT_API_VERSION,
    ...extra,
  };
}

test('signs in with the token and site, reads a view with filters, and signs out', async () => {
  const fake = await fakeTableau();
  const client = createTableauClient(configFor(fake.baseUrl));
  const csv = await client.viewCsv('v1', [{ field: 'Region', value: 'West' }]);
  await client.signOut();
  fake.stop();
  assert.equal(csv, 'A,B\n1,2\n');
  const [signIn, data, signOut] = fake.seen;
  assert.match(signIn!.url, new RegExp(`/api/${DEFAULT_API_VERSION}/auth/signin$`));
  assert.deepEqual(JSON.parse(signIn!.body), {
    credentials: {
      personalAccessTokenName: 'crm',
      personalAccessTokenSecret: 'sekret',
      site: { contentUrl: 'north' },
    },
  });
  assert.equal(data!.url, `/api/${DEFAULT_API_VERSION}/sites/site-1/views/v1/data?vf_Region=West`);
  assert.equal(data!.auth, 'token-1');
  assert.equal(signOut!.url.endsWith('/auth/signout'), true);
  assert.equal(signOut!.auth, 'token-1');
});

test('lists views with their workbook names and filters by the search text', async () => {
  const fake = await fakeTableau();
  const client = createTableauClient(configFor(fake.baseUrl));
  const all = await client.listViews('');
  const none = await client.listViews('zzz');
  const byWorkbook = await client.listViews('relation');
  fake.stop();
  assert.deepEqual(all, [
    { id: 'v1', name: 'Book', contentUrl: 'W/sheets/Book', workbookName: 'Relationships' },
  ]);
  assert.deepEqual(none, []);
  assert.equal(byWorkbook.length, 1);
});

test('a 401 signs in again once and retries', async () => {
  const fake = await fakeTableau({ expireOnce: true });
  const client = createTableauClient(configFor(fake.baseUrl));
  assert.equal(await client.viewCsv('v1', []), 'A,B\n1,2\n');
  assert.equal(fake.signIns(), 2);
  fake.stop();
});

test('a refused sign-in is a plain sentence that never carries the token', async () => {
  const fake = await fakeTableau({ rejectSignIn: true });
  const client = createTableauClient(configFor(fake.baseUrl));
  await assert.rejects(client.viewCsv('v1', []), (error: unknown) => {
    assert.ok(error instanceof TableauError);
    assert.match(error.message, /refused the sign-in/);
    assert.doesNotMatch(error.message, /sekret/);
    return true;
  });
  fake.stop();
});

test('a slow Tableau times out with a sentence', async () => {
  const fake = await fakeTableau({ delayMs: 400 });
  const client = createTableauClient(configFor(fake.baseUrl, { timeoutMs: 100 }));
  await assert.rejects(client.viewCsv('v1', []), /did not answer/);
  fake.stop();
});

test('a report over the size cap is refused', async () => {
  const fake = await fakeTableau({ csv: `A\n${'x'.repeat(5000)}\n` });
  const client = createTableauClient(configFor(fake.baseUrl, { maxBytes: 1000 }));
  await assert.rejects(client.viewCsv('v1', []), /larger than 50 MB/);
  fake.stop();
});

test('an unreachable Tableau is a sentence, not an exception', async () => {
  const client = createTableauClient(configFor('http://127.0.0.1:1'));
  await assert.rejects(client.viewCsv('v1', []), /could not reach Tableau/);
});

test('the connection settings need https except for localhost, and a token', () => {
  const env = { CRM_TABLEAU: '1', CRM_TABLEAU_TOKEN_NAME: 'n', CRM_TABLEAU_TOKEN_SECRET: 's' };
  assert.equal(loadTableauConfig({}), null);
  assert.throws(
    () => loadTableauConfig({ ...env, CRM_TABLEAU_URL: 'http://tableau.example.org' }),
    /https/,
  );
  assert.throws(
    () => loadTableauConfig({ CRM_TABLEAU: '1', CRM_TABLEAU_URL: 'https://t.example.org' }),
    /requires/,
  );
  const local = loadTableauConfig({ ...env, CRM_TABLEAU_URL: 'http://localhost:9/' });
  assert.equal(local?.baseUrl, 'http://localhost:9');
  const cloud = loadTableauConfig({
    ...env,
    CRM_TABLEAU_URL: 'https://10ax.online.tableau.com',
    CRM_TABLEAU_SITE: 'north',
  });
  assert.equal(cloud?.apiVersion, DEFAULT_API_VERSION);
  assert.equal(cloud?.site, 'north');
});
