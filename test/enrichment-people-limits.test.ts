import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { isInternalCommand, runCommand } from '../src/commands/index.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import type { Demo } from './tableau-harness.ts';
import { AppError } from '../src/errors.ts';
import type { Behavior } from './enrichment-harness.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import {
  BRINDLE,
  COBALT,
  closers,
  found,
  people,
  peopleRow,
  runtime,
  setup,
  statusOf,
} from './enrichment-people-harness.ts';

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

test('the cap reserves 10 units while people are matched and gives the unused ones back', async () => {
  let reservedWhileMatching = -1;
  let refusedWhileMatching = 0;
  let sawMatch = false;
  const holder: { demo: Demo | null } = { demo: null };
  const behavior: Behavior = (request) => {
    const demo = holder.demo;
    if (!demo || !request.url.pathname.endsWith('/people/match') || sawMatch) {
      return false;
    }
    sawMatch = true;
    const row = demo.db
      .prepare('SELECT units_reserved AS n FROM enrichment_lookups WHERE people = 1')
      .get() as { n: number };
    reservedWhileMatching = row.n;
    refusedWhileMatching = statusOf(() =>
      runCommand(demo.db, actorOf(demo, 'marcus'), {
        command: 'enrichment.lookupCompany',
        idempotencyKey: randomUUID(),
        input: { companyId: companyId(demo, COBALT), providers: ['apollo'] },
      }),
    );
    return false;
  };
  const { demo } = await setup(behavior, { monthlyCap: 11 });
  holder.demo = demo;
  await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  assert.equal(reservedWhileMatching, 10);
  assert.equal(refusedWhileMatching, 409, 'the reserve counts against the cap while matching');
  const row = peopleRow(demo);
  assert.equal(row.units, 4);
  assert.equal(row.units_reserved, 0, 'the unused six are given back');
  const used = demo.db
    .prepare("SELECT units FROM enrichment_usage WHERE provider = 'apollo'")
    .get();
  assert.deepEqual({ ...used }, { units: 5 });
});

test('a lookup that would pass the monthly cap is refused before anything is sent or logged', async () => {
  const { demo, apollo } = await setup(undefined, { monthlyCap: 10 });
  const status = await people(demo, actorOf(demo, 'marcus'), COBALT).then(
    () => 0,
    (error: unknown) => (error instanceof AppError ? error.status : -1),
  );
  assert.equal(status, 409, 'the company lookup (1) and 10 for people need 11');
  assert.equal(apollo.seen.length, 0);
  assert.equal(
    (demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as { n: number }).n,
    0,
  );
});

test('a rate limit on the search ends the lookup with the pause noted and creates nothing', async () => {
  const behavior: Behavior = (request, response) => {
    if (!request.url.pathname.endsWith('/api_search')) {
      return false;
    }
    response.statusCode = 429;
    response.setHeader('retry-after', '120');
    response.end(JSON.stringify({ error_details: { code: 'RATE_LIMITED' } }));
    return true;
  };
  const { demo } = await setup(behavior);
  const summaries = await people(demo, actorOf(demo, 'marcus'), COBALT);
  assert.equal(summaries[1]?.outcome, 'rate_limited');
  assert.equal(summaries[1]?.message, "Apollo's rate limit was reached; try again later");
  const row = peopleRow(demo);
  assert.equal(row.units, 0);
  assert.equal(row.error_code, 'RATE_LIMITED');
  assert.ok(row.retry_after_at);
  assert.equal(found(demo, COBALT).length, 0);
});

test('a rate limit part way through keeps the people matched so far and charges only those', async () => {
  let matches = 0;
  const behavior: Behavior = (request, response) => {
    if (!request.url.pathname.endsWith('/people/match')) {
      return false;
    }
    matches += 1;
    if (matches < 3) {
      return false;
    }
    response.statusCode = 429;
    response.end('{}');
    return true;
  };
  const { demo } = await setup(behavior);
  const summaries = await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  assert.equal(summaries[1]?.outcome, 'rate_limited');
  assert.equal(found(demo, BRINDLE).length, 2);
  assert.equal(peopleRow(demo).units, 2);
});

test('a company whose name holds a number is refused by the outbound screen: nothing is sent', async () => {
  const { demo, apollo } = await setup();
  demo.db
    .prepare("UPDATE companies SET legal_name = 'Brindle 12-3456789 Bakery' WHERE legal_name = ?")
    .run(BRINDLE);
  const summaries = await lookupCompany(
    demo.db,
    runtime(),
    actorOf(demo, 'marcus'),
    companyId(demo, 'Brindle 12-3456789 Bakery'),
    [],
    undefined,
    { people: true },
  );
  assert.deepEqual(summaries, []);
  assert.equal(apollo.seen.length, 0);
  const rows = demo.db
    .prepare('SELECT people, outcome FROM enrichment_lookups ORDER BY people')
    .all();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { people: 0, outcome: 'skipped' },
      { people: 1, outcome: 'skipped' },
    ],
  );
});

test('a banker cannot start a people lookup, and the people commands are not reachable over HTTP', async () => {
  const { demo } = await setup();
  const priya = actorOf(demo, 'priya');
  const asBanker = () =>
    runCommand(demo.db, priya, {
      command: 'enrichment.lookupCompany',
      idempotencyKey: randomUUID(),
      input: { companyId: companyId(demo, COBALT), providers: [], people: true },
    });
  assert.equal(statusOf(asBanker), 403);
  const names = ['enrichment.lookupCompany', 'enrichment.planPeople', 'enrichment.applyPeople'];
  for (const name of [...names, 'enrichment.startRun', 'enrichment.finishRun']) {
    assert.ok(isInternalCommand({ command: name }), name);
  }
  assert.equal(
    (demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as { n: number }).n,
    0,
  );
});
