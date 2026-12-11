import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { apolloOnly, companyId, enrichmentSetup } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import type { Actor } from '../src/auth/actor.ts';
import { run } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';
import { startApp } from './tableau-http.ts';

const closers: (() => void)[] = [];

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

const NAMES = ['Cobalt Ridge Machining', 'Brindle Creek Bakery', 'Meridian Point Logistics'];

async function boot(behavior?: Behavior, options?: { monthlyCap?: number }) {
  const made = await enrichmentSetup(behavior, options);
  const runtime = apolloOnly(made.apollo.baseUrl, options);
  const app = await startApp(made.demo, {}, undefined, runtime);
  closers.push(made.close, app.close);
  const ids = NAMES.map((name) => companyId(made.demo, name));
  return { ...made, app, ids };
}

type Run = { id: string; status: string; message: string };

function runs(demo: Awaited<ReturnType<typeof boot>>['demo']): Run[] {
  return demo.db.prepare('SELECT * FROM enrichment_runs ORDER BY started_at').all() as Run[];
}

async function finished(demo: Awaited<ReturnType<typeof boot>>['demo']): Promise<Run> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [run] = runs(demo);
    if (run && run.status !== 'running') {
      return run;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the run did not finish');
}

test('a manager starts a bulk run: one company at a time, a status page, and a double submit makes one run', async () => {
  const { app, demo, apollo, ids } = await boot();
  const marcus = await app.signIn('marcus');
  const form = {
    companyId: ids,
    provider: 'apollo',
    people: '1',
    idempotencyKey: 'bulk-run-1',
  };
  const started = await app.post(marcus, '/enrichment/runs', form);
  assert.equal(started.status, 303);
  const again = await app.post(marcus, '/enrichment/runs', form);
  assert.equal(again.status, 303);
  assert.equal(again.headers.get('location'), started.headers.get('location'));
  const run = await finished(demo);
  assert.equal(run.status, 'finished');
  assert.equal(runs(demo).length, 1);

  const order = apollo.seen
    .filter((request) => request.url.pathname.endsWith('/organizations/enrich'))
    .map((request) => request.url.searchParams.get('name'));
  assert.deepEqual([...order].sort(), [...NAMES].sort(), 'each company is looked up once');
  const first = apollo.seen.findIndex((request) => request.url.pathname.endsWith('/people/match'));
  const lastOrg = apollo.seen
    .map((r) => r.url.pathname)
    .lastIndexOf('/api/v1/organizations/enrich');
  assert.ok(first > -1 && first < lastOrg, 'the next company starts after the last one is done');

  const lookups = demo.db
    .prepare('SELECT count(*) AS n FROM enrichment_lookups WHERE run_id = ?')
    .get(run.id) as { n: number };
  assert.equal(lookups.n, 6, 'a company lookup and a people lookup for each company');
  const page = await app.get(marcus, String(started.headers.get('location')));
  assert.equal(page.status, 200);
  const text = await page.text();
  for (const name of NAMES) {
    assert.match(text, new RegExp(name));
  }
  assert.doesNotMatch(text, /demo-apollo-key/);
});

test('a banker is refused the bulk page and the run, and a run over the cap is refused with no run row', async () => {
  const { app, demo, ids } = await boot(undefined, { monthlyCap: 2 });
  const priya = await app.signIn('priya');
  assert.equal((await app.get(priya, '/enrichment/bulk?source=companies')).status, 403);
  assert.equal(
    (await app.post(priya, '/enrichment/runs', { companyId: ids, provider: 'apollo' })).status,
    403,
  );
  const marcus = await app.signIn('marcus');
  const refused = await app.post(marcus, '/enrichment/runs', {
    companyId: ids,
    provider: 'apollo',
  });
  assert.equal(refused.status, 409);
  assert.equal(runs(demo).length, 0);
  const none = demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as {
    n: number;
  };
  assert.equal(none.n, 0);
});

test('a run of more than 50 companies is refused, and the bulk page shows what it would use', async () => {
  const { app, demo, ids } = await boot();
  const marcus = await app.signIn('marcus');
  const many = Array.from({ length: 51 }, (_, index) => ids[index % ids.length]!);
  const refused = await app.post(marcus, '/enrichment/runs', {
    companyId: many,
    provider: 'apollo',
  });
  assert.equal(refused.status, 400);
  assert.equal(runs(demo).length, 0);
  const page = await (await app.get(marcus, '/enrichment/bulk?source=companies')).text();
  assert.match(page, /name="people" value="1"/);
  assert.match(page, /action="\/enrichment\/runs"/);
});

test('a rate limit stops the run with a plain message', async () => {
  const { app, demo, ids } = await boot((request, response) => {
    if (request.url.pathname.endsWith('/organizations/enrich')) {
      response.writeHead(429, { 'retry-after': '60', 'content-type': 'application/json' });
      response.end('{}');
      return true;
    }
    return false;
  });
  const marcus = await app.signIn('marcus');
  await app.post(marcus, '/enrichment/runs', { companyId: ids, provider: 'apollo' });
  const run = await finished(demo);
  assert.equal(run.status, 'stopped');
  assert.match(run.message, /^Stopped: /);
  const lookups = demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as {
    n: number;
  };
  assert.equal(lookups.n, 1, 'later companies are not tried');
});

test('a prospect list another team owns is a 404 on the bulk page, and the owner team sees it', async () => {
  const { db, actors, companyId } = buildTeams();
  const make = (owner: Actor, name: string) => {
    const list = run(db, owner, 'prospectList.create', { name }).id;
    run(db, owner, 'prospectEntry.add', { listId: list, companyIds: [companyId] });
    return list;
  };
  const north = make(actors.northBanker, 'North brokers');
  const east = make(actors.eastBanker, 'East secret brokers');
  const path = (list: string) => `/enrichment/bulk?source=list&list=${list}`;
  const pages = await crawl(db, actors.northManager, [path(north), path(east)]);
  assert.equal(pages[path(north)]?.status, 200);
  assert.equal(pages[path(east)]?.status, 404);
  assert.doesNotMatch(pages[path(east)]?.text ?? '', /East secret/);
});
