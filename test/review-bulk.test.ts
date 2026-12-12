import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { useEnrichment } from '../src/enrichment/config.ts';
import { apolloOnly, actorOf, companyId, enrichmentSetup } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import { startApp } from './tableau-http.ts';
import type { Demo } from './tableau-harness.ts';

const closers: (() => void)[] = [];

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

const NAMES = [
  'Cobalt Ridge Machining',
  'Brindle Creek Bakery',
  'Meridian Point Logistics',
  'Larkspur Dental Group',
  'Tallgrass Farm Supply',
];

async function boot(behavior?: Behavior, pauseMs = 0) {
  const made = await enrichmentSetup(behavior);
  const runtime = { ...apolloOnly(made.apollo.baseUrl), pauseMs };
  useEnrichment(runtime);
  const app = await startApp(made.demo, {}, undefined, runtime);
  closers.push(made.close, app.close);
  const ids = NAMES.map((name) => companyId(made.demo, name));
  return { ...made, app, ids, runtime };
}

type Run = { id: string; status: string; message: string };

function runsOf(demo: Demo): Run[] {
  return demo.db.prepare('SELECT * FROM enrichment_runs ORDER BY started_at').all() as Run[];
}

async function finished(demo: Demo): Promise<Run> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const [run] = runsOf(demo);
    if (run && run.status !== 'running') {
      return run;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the run did not finish');
}

const orgCalls = (apollo: { seen: { url: URL }[] }) =>
  apollo.seen.filter((request) => request.url.pathname.endsWith('/organizations/enrich')).length;

const answering =
  (status: number): Behavior =>
  (request, response) => {
    if (!request.url.pathname.endsWith('/organizations/enrich')) {
      return false;
    }
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end('{}');
    return true;
  };

test('a run stops at a 401 or 403: it does not go on asking with a key Apollo refused', async () => {
  for (const status of [401, 403]) {
    const { app, demo, apollo, ids } = await boot(answering(status));
    const marcus = await app.signIn('marcus');
    await app.post(marcus, '/enrichment/runs', { companyId: ids, provider: 'apollo' });
    const run = await finished(demo);
    assert.equal(run.status, 'stopped', `status ${status}`);
    assert.equal(orgCalls(apollo), 1, `status ${status}: only the first company was tried`);
    closers.splice(0).forEach((close) => close());
  }
});

test('a run stops after three companies in a row fail', async () => {
  const { app, demo, apollo, ids } = await boot(answering(500));
  const marcus = await app.signIn('marcus');
  await app.post(marcus, '/enrichment/runs', { companyId: ids, provider: 'apollo' });
  const run = await finished(demo);
  assert.equal(run.status, 'stopped');
  assert.equal(orgCalls(apollo), 3, 'three failures, then the run ends');
});

test('a company that is already being looked up is skipped with that reason, and the run goes on', async () => {
  const { app, demo, apollo, ids } = await boot();
  const first = ids[0] ?? '';
  demo.db
    .prepare(
      `INSERT INTO enrichment_lookups (id, provider, company_id, started_by, started_at, sent_json, outcome, units_reserved)
       VALUES (?, 'apollo', ?, ?, ?, '{}', 'pending', 1)`,
    )
    .run(randomUUID(), first, actorOf(demo, 'marcus').id, new Date().toISOString());
  const marcus = await app.signIn('marcus');
  await app.post(marcus, '/enrichment/runs', { companyId: ids.slice(0, 3), provider: 'apollo' });
  const run = await finished(demo);
  assert.equal(run.status, 'finished', run.message);
  assert.equal(orgCalls(apollo), 2, 'the other two companies were looked up');
  const skipped = demo.db
    .prepare(
      "SELECT message FROM enrichment_lookups WHERE run_id = ? AND company_id = ? AND outcome = 'skipped'",
    )
    .all(run.id, first) as { message: string }[];
  assert.equal(skipped.length, 1);
  assert.match(skipped[0]?.message ?? '', /already running/);
});

test('a people lookup pauses between its match calls, a quarter of the pause between companies', async () => {
  const times: number[] = [];
  const behavior: Behavior = (request) => {
    if (request.url.pathname.endsWith('/people/match')) {
      times.push(Date.now());
    }
  };
  const { app, demo, ids } = await boot(behavior, 400);
  const marcus = await app.signIn('marcus');
  await app.post(marcus, '/enrichment/runs', {
    companyId: ids.slice(0, 1),
    provider: 'apollo',
    people: '1',
  });
  await finished(demo);
  assert.ok(times.length >= 3, 'the demo company has several people');
  const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
  assert.ok(Math.min(...gaps) >= 90, `gaps of ${gaps.join(', ')} ms, expected 100 or more`);
});

test('a run that dies on something unexpected is marked stopped with a notice, not left running', async () => {
  const { demo, runtime } = await boot();
  const bulk = await import('../src/enrichment/bulk.ts');
  const runId = randomUUID();
  demo.db
    .prepare(
      `INSERT INTO enrichment_runs (id, started_by, started_at, status, providers, people, company_ids)
       VALUES (?, ?, ?, 'running', '["apollo"]', 0, '["a"]')`,
    )
    .run(runId, actorOf(demo, 'marcus').id, new Date().toISOString());
  demo.db
    .prepare('UPDATE enrichment_runs SET company_ids = ? WHERE id = ?')
    .run('"not a list"', runId);
  await bulk.startBulk(demo.db, runtime, actorOf(demo, 'marcus'), runId);
  const [run] = runsOf(demo);
  assert.equal(run?.status, 'stopped');
  assert.match(run?.message ?? '', /internal problem/);
});

test('a shutdown waits for a lookup in flight, and a bulk run ends at its next safe point', async () => {
  const call = await import('../src/enrichment/call.ts');
  call.inFlight.add('held');
  setTimeout(() => call.inFlight.delete('held'), 120);
  const started = Date.now();
  await call.settleEnrichment(3000);
  const waited = Date.now() - started;
  assert.ok(waited >= 100 && waited < 2000, `waited ${waited} ms`);
  call.resumeEnrichment();

  const { app, demo, apollo, ids } = await boot(undefined, 200);
  const marcus = await app.signIn('marcus');
  await app.post(marcus, '/enrichment/runs', { companyId: ids, provider: 'apollo' });
  for (let tries = 0; tries < 100 && orgCalls(apollo) === 0; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await call.settleEnrichment(3000);
  call.resumeEnrichment();
  assert.ok(orgCalls(apollo) < ids.length, 'the run did not go on after the shutdown began');
  assert.equal(runsOf(demo)[0]?.status, 'running', 'it is left for the restart to mark stopped');
});

test('the prospect list page links to Look up these companies for a manager, and not for a banker', async () => {
  const { app, demo } = await boot();
  const marcus = await app.signIn('marcus');
  const listing = await (await app.get(marcus, '/prospecting')).text();
  const found = /href="\/prospecting\/([0-9a-f-]{36})"/.exec(listing);
  assert.ok(found, 'a list is open to the manager');
  const listId = found[1] ?? '';
  const page = await (await app.get(marcus, `/prospecting/${listId}`)).text();
  assert.match(page, /Look up these companies/);
  assert.match(page, new RegExp(`href="/enrichment/bulk\\?[^"]*source=list[^"]*list=${listId}`));
  const priya = await app.signIn('priya');
  const banker = await app.get(priya, `/prospecting/${listId}`);
  if (banker.status === 200) {
    assert.doesNotMatch(await banker.text(), /Look up these companies/);
  }
  void demo;
});
