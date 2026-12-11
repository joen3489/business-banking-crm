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
import { tableauStartupLine } from '../src/tableau/runner.ts';
import { DEMO_TABLEAU_CONFIG } from '../src/demo/tableau.ts';
import { setup } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

type Listener = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function listen(listener: Listener) {
  const server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, stop: () => server.close() };
}

function config(baseUrl: string, extra: Partial<TableauConfig> = {}): TableauConfig {
  return {
    baseUrl,
    site: '',
    tokenName: 'crm',
    tokenSecret: 'PAT-SECRET-VALUE',
    apiVersion: DEFAULT_API_VERSION,
    ...extra,
  };
}

const SIGN_IN_REPLY = JSON.stringify({ credentials: { token: 'SESSION', site: { id: 's1' } } });

test('a redirect is refused: the token and the session token never reach the other address', async () => {
  const seen: string[] = [];
  const elsewhere = await listen((req, res) => {
    seen.push(`${req.url} auth=${req.headers['x-tableau-auth']}`);
    res.end(SIGN_IN_REPLY);
  });
  let signedIn = false;
  const tableau = await listen((req, res) => {
    const target = { location: `${elsewhere.url}${req.url}` };
    if (req.url?.includes('signin') && !signedIn) {
      res.writeHead(307, target).end();
    } else if (req.url?.includes('signin')) {
      res.end(SIGN_IN_REPLY);
    } else {
      res.writeHead(302, target).end();
    }
  });
  const attempt = () => createTableauClient(config(tableau.url)).viewCsv('v1', []);
  await assert.rejects(attempt(), (error: unknown) => {
    assert.ok(error instanceof TableauError);
    assert.match(error.message, /redirect/);
    assert.doesNotMatch(error.message, /PAT-SECRET-VALUE/);
    return true;
  });
  signedIn = true;
  await assert.rejects(attempt(), /redirect/);
  tableau.stop();
  elsewhere.stop();
  assert.deepEqual(seen, []);
});

test('the configured address is reduced to its origin, and one with a username or password is refused', () => {
  const env = { CRM_TABLEAU: '1', CRM_TABLEAU_TOKEN_NAME: 'n', CRM_TABLEAU_TOKEN_SECRET: 's' };
  const load = (url: string) => loadTableauConfig({ ...env, CRM_TABLEAU_URL: url });
  assert.equal(load('https://t.example.org/some/path/?x=1#frag')?.baseUrl, 'https://t.example.org');
  assert.equal(load('http://localhost:8080/tableau')?.baseUrl, 'http://localhost:8080');
  assert.throws(
    () => load('https://reader:hunter2@t.example.org'),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /username or password/);
      assert.doesNotMatch(error.message, /hunter2/);
      return true;
    },
  );
  assert.throws(() => load('https://:hunter2@t.example.org'), /username or password/);
  assert.throws(() => load('http://localhost.evil.test'), /https/);
  assert.throws(() => load('not a url'), /web address/);
});

test('the startup line and the admin page show the origin only', async () => {
  const withPath = config('https://t.example.org/secret/path?token=abc');
  const refused: typeof fetch = async () => {
    throw new Error('no network');
  };
  const line = await tableauStartupLine({ config: withPath, fetch: refused });
  assert.match(line, /https:\/\/t\.example\.org\b/);
  assert.doesNotMatch(line, /secret|token=abc/);
  const demo = setup();
  const app = await startApp(
    demo,
    {},
    { config: { ...DEMO_TABLEAU_CONFIG, baseUrl: withPath.baseUrl }, fetch: refused },
  );
  try {
    const admin = await app.signIn('dana');
    const page = await (await app.get(admin, '/admin/tableau')).text();
    assert.match(page, /https:\/\/t\.example\.org/);
    assert.doesNotMatch(page, /secret\/path|token=abc/);
  } finally {
    app.close();
  }
});

test('a body that stalls past the time limit is the plain timeout sentence, not a raw error', async () => {
  const slow = await listen((req, res) => {
    if (req.url?.includes('signin')) {
      res.end(SIGN_IN_REPLY);
    } else if (req.url?.includes('signout')) {
      res.end();
    } else {
      res.write('A,B\n');
      const timer = setInterval(() => res.write('1,2\n'), 50);
      req.on('close', () => clearInterval(timer));
    }
  });
  const client = createTableauClient(config(slow.url, { timeoutMs: 300 }));
  await assert.rejects(client.viewCsv('v1', []), (error: unknown) => {
    assert.ok(error instanceof TableauError);
    assert.match(error.message, /did not answer/);
    return true;
  });
  slow.stop();
});

test('a malformed sign-in answer is a fixed sentence that quotes nothing from the answer', async () => {
  const bad: typeof fetch = async () =>
    new Response('{"credentials":{"token":"SESSION-TOKEN-abcdef", oops');
  await assert.rejects(
    createTableauClient(config('https://t.example.org'), bad).viewCsv('v', []),
    (error: unknown) => {
      assert.ok(error instanceof TableauError);
      assert.doesNotMatch(error.message, /SESSION-TOKEN|abcdef/);
      return true;
    },
  );
});

/** A fetch that serves `views` in pages of 1000 according to pageNumber. */
function pagedViews(total: number, asked: number[]): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/signin')) {
      return new Response(SIGN_IN_REPLY);
    }
    if (url.pathname.endsWith('/workbooks')) {
      return Response.json({ workbooks: { workbook: [] } });
    }
    const page = Number(url.searchParams.get('pageNumber') ?? '1');
    asked.push(page);
    const first = (page - 1) * 1000;
    const count = Math.max(0, Math.min(1000, total - first));
    const view = (index: number) => ({ id: `v${first + index}`, name: `View ${first + index}` });
    return Response.json({
      views: { view: Array.from({ length: count }, (_u, index) => view(index)) },
    });
  };
}

test('listViews reads every page of views, up to twenty pages', async () => {
  const asked: number[] = [];
  const client = createTableauClient(config('https://t.example.org'), pagedViews(2503, asked));
  const views = await client.listViews('');
  assert.equal(views.length, 2503);
  assert.deepEqual(asked, [1, 2, 3]);
  const endless: number[] = [];
  const capped = createTableauClient(
    config('https://t.example.org'),
    pagedViews(1_000_000, endless),
  );
  assert.equal((await capped.listViews('')).length, 20_000);
  assert.equal(endless.length, 20);
});
