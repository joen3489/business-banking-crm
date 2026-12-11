import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { commandRegistry, isInternalCommand, runCommand } from '../src/commands/index.ts';
import { currentEnrichment, useEnrichment } from '../src/enrichment/config.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import { sweepEnrichment } from '../src/enrichment/sweep.ts';
import { PROVIDER_IDS } from '../src/enrichment/types.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, apolloOnly, companyId, enrichmentSetup } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import type { Demo } from './tableau-harness.ts';

const BRINDLE = 'Brindle Creek Bakery';

async function statusOfAsync(action: () => Promise<unknown>): Promise<number> {
  try {
    await action();
  } catch (error) {
    return error instanceof AppError ? error.status : -1;
  }
  return 0;
}

function lookup(demo: Demo, actor: Actor, name = BRINDLE) {
  return lookupCompany(demo.db, currentRuntime(), actor, companyId(demo, name), ['apollo']);
}

function currentRuntime() {
  const runtime = currentEnrichment();
  assert.ok(runtime);
  return runtime;
}

function run(demo: Demo, actor: Actor, command: string, input: unknown, expectedVersion?: number) {
  return runCommand(demo.db, actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion,
  }) as { id: string; version: number };
}

function scalar(demo: Demo, sql: string, ...args: string[]): unknown {
  const row = demo.db.prepare(sql).get(...args) as Record<string, unknown> | undefined;
  return Object.values(row ?? {})[0];
}

test('a manager looks up a company: facts, source record, usage and the log with the exact fields sent', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  const [summary] = await lookup(demo, marcus);
  assert.equal(summary?.outcome, 'ok');
  const company = companyId(demo, BRINDLE);
  const facts = demo.db
    .prepare(
      'SELECT field, value_cents, value_int, value_text FROM company_profile_facts WHERE company_id = ?',
    )
    .all(company) as { field: string; value_cents: number | null }[];
  assert.ok(facts.length > 10);
  assert.equal(facts.find((fact) => fact.field === 'annual_revenue')?.value_cents, 254_400_000);
  const log = demo.db.prepare('SELECT * FROM enrichment_lookups').get() as Record<string, unknown>;
  assert.equal(log.started_by, marcus.id);
  assert.equal(log.provider, 'apollo');
  assert.equal(log.outcome, 'ok');
  assert.equal(log.units, 1);
  assert.deepEqual(JSON.parse(String(log.sent_json)), { name: BRINDLE });
  assert.equal(scalar(demo, "SELECT units FROM enrichment_usage WHERE provider = 'apollo'"), 1);
  assert.equal(
    scalar(demo, "SELECT count(*) FROM source_records WHERE source_system = 'enrichment:apollo'"),
    1,
  );
  assert.equal(apollo.seen.length, 1);
  close();
});

test('only the allowed fields are sent: nothing from the notes, members, loans or deals reaches the provider', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const company = companyId(demo, BRINDLE);
  const notes = 'Tax ID 82-1040000, member M-1001, CONFIDENTIAL-NOTE';
  demo.db
    .prepare('UPDATE companies SET notes = ?, website = ?, naics_code = ? WHERE id = ?')
    .run(notes, 'https://www.Brindlecreekbakery.test/about', '311811', company);
  await lookup(demo, actorOf(demo, 'dana'));
  const [request] = apollo.seen;
  const allowed = new Set(['name', 'domain', 'city', 'state', 'naics']);
  const keys = [...request!.url.searchParams.keys()];
  assert.ok(
    keys.every((key) => allowed.has(key)),
    keys.join(),
  );
  assert.equal(request?.url.searchParams.get('domain'), 'brindlecreekbakery.test');
  const raw = decodeURIComponent(request!.url.toString());
  for (const secret of ['CONFIDENTIAL', '82-1040000', 'M-1001', 'priya', 'deposit']) {
    assert.doesNotMatch(raw, new RegExp(secret, 'i'));
  }
  assert.deepEqual(
    JSON.parse(String(scalar(demo, 'SELECT sent_json FROM enrichment_lookups'))),
    Object.fromEntries(request!.url.searchParams),
    'the log holds exactly what was sent',
  );
  close();
});

test('a banker cannot start a lookup: 403, and nothing is sent or logged', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  for (const key of ['priya', 'lena']) {
    assert.equal(await statusOfAsync(() => lookup(demo, actorOf(demo, key))), 403, key);
  }
  assert.equal(apollo.seen.length, 0);
  assert.equal(scalar(demo, 'SELECT count(*) FROM enrichment_lookups'), 0);
  close();
});

test('the lookup commands cannot be reached over the JSON API', () => {
  for (const name of [
    'enrichment.lookupCompany',
    'enrichment.applyLookup',
    'enrichment.abandonLookups',
  ]) {
    assert.ok(commandRegistry[name], name);
    assert.ok(isInternalCommand({ command: name }), name);
  }
  assert.ok(!isInternalCommand({ command: 'company.acceptProfileFact' }));
});

test('a company that does not exist is a 404 for a lookup, and nothing is logged', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const status = await statusOfAsync(() =>
    lookupCompany(demo.db, currentRuntime(), actorOf(demo, 'dana'), randomUUID(), ['apollo']),
  );
  assert.equal(status, 404);
  assert.equal(apollo.seen.length, 0);
  assert.equal(scalar(demo, 'SELECT count(*) FROM enrichment_lookups'), 0);
  close();
});

test('the monthly cap is refused before anything is sent, and counted units free the rest', async () => {
  const { demo, apollo, close } = await enrichmentSetup(undefined, { monthlyCap: 1 });
  const marcus = actorOf(demo, 'marcus');
  assert.equal((await lookup(demo, marcus))[0]?.outcome, 'ok');
  assert.equal(await statusOfAsync(() => lookup(demo, marcus, 'Cobalt Ridge Machining')), 409);
  assert.equal(apollo.seen.length, 1, 'the second lookup never left the credit union');
  assert.equal(scalar(demo, 'SELECT count(*) FROM enrichment_lookups'), 1);
  useEnrichment(apolloOnly(apollo.baseUrl, { monthlyCap: 2 }));
  assert.equal((await lookup(demo, marcus, 'Cobalt Ridge Machining'))[0]?.outcome, 'ok');
  close();
});

test('a rate limit ends the lookup with the fixed sentence and pauses Apollo until it has passed', async () => {
  const limited: Behavior = (_request, response) => {
    response.statusCode = 429;
    response.setHeader('retry-after', '300');
    response.end('{"error":"SECRET-BODY-TEXT"}');
    return true;
  };
  const { demo, apollo, close } = await enrichmentSetup(limited);
  const marcus = actorOf(demo, 'marcus');
  const [summary] = await lookup(demo, marcus);
  assert.equal(summary?.outcome, 'rate_limited');
  assert.equal(summary?.message, "Apollo's rate limit was reached; try again later");
  assert.equal(scalar(demo, 'SELECT count(*) FROM enrichment_usage'), 0, 'no credit was used');
  assert.equal(await statusOfAsync(() => lookup(demo, marcus)), 409);
  assert.equal(apollo.seen.length, 1);
  assert.doesNotMatch(String(scalar(demo, 'SELECT message FROM enrichment_lookups')), /SECRET/);
  close();
});

test('401 and 422 are logged as errors with their sentences and cost nothing', async () => {
  for (const [status, sentence] of [
    [401, 'Apollo refused the key'],
    [422, 'Apollo needs a domain or name'],
  ] as const) {
    const refuse: Behavior = (_request, response) => {
      response.statusCode = status;
      response.end('{}');
      return true;
    };
    const { demo, close } = await enrichmentSetup(refuse);
    const [summary] = await lookup(demo, actorOf(demo, 'dana'));
    assert.deepEqual([summary?.outcome, summary?.message], ['error', sentence]);
    assert.equal(scalar(demo, 'SELECT count(*) FROM company_profile_facts'), 0);
    close();
  }
});

test('vendor text that looks like an account or Social Security number is dropped, not stored', async () => {
  const dirty: Behavior = (_request, response) => {
    const organization = {
      id: 'org-x',
      name: 'Brindle Creek Bakery',
      city: 'Dayton',
      state: 'Ohio',
      phone: 'SSN 123-45-6789',
      industry: 'bakeries',
    };
    response.end(JSON.stringify({ organization }));
    return true;
  };
  const { demo, close } = await enrichmentSetup(dirty);
  const [summary] = await lookup(demo, actorOf(demo, 'dana'));
  assert.match(summary?.message ?? '', /1 not kept/);
  const fields = demo.db.prepare('SELECT field FROM company_profile_facts').all() as {
    field: string;
  }[];
  assert.ok(!fields.some((fact) => fact.field === 'phone'));
  assert.doesNotMatch(
    String(scalar(demo, 'SELECT group_concat(payload) FROM source_records')),
    /123-45/,
  );
  close();
});

test('a changed value replaces the latest one, and the earlier value lives on in its source record', async () => {
  let revenue = 1_000_000;
  const changing: Behavior = (_request, response) => {
    response.end(
      JSON.stringify({
        organization: {
          id: 'o',
          name: BRINDLE,
          city: 'Dayton',
          state: 'OH',
          annual_revenue: revenue,
        },
      }),
    );
    return true;
  };
  const { demo, close } = await enrichmentSetup(changing);
  const dana = actorOf(demo, 'dana');
  await lookup(demo, dana);
  revenue = 2_000_000;
  await lookup(demo, dana);
  const company = companyId(demo, BRINDLE);
  const sql =
    "SELECT value_cents FROM company_profile_facts WHERE company_id = ? AND field = 'annual_revenue'";
  assert.equal(scalar(demo, sql, company), 200_000_000);
  const kept = demo.db
    .prepare(
      "SELECT payload FROM source_records WHERE source_system = 'enrichment:apollo' ORDER BY created_at, rowid",
    )
    .all() as { payload: string }[];
  assert.deepEqual(
    kept.map((row) => (JSON.parse(row.payload) as { annual_revenue: number }).annual_revenue),
    [100_000_000, 200_000_000],
  );
  assert.equal(scalar(demo, 'SELECT count(*) FROM company_profile_facts WHERE version > 1'), 1);
  close();
});

test('pending lookups left by a restart are ended and free their units', async () => {
  const { demo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  const started = run(demo, marcus, 'enrichment.lookupCompany', {
    companyId: companyId(demo, BRINDLE),
    providers: ['apollo'],
  });
  assert.ok(started.id);
  assert.equal(scalar(demo, 'SELECT outcome FROM enrichment_lookups'), 'pending');
  const system: Actor = { id: 'system:enrichment', name: 'x', role: 'admin' };
  run(demo, system, 'enrichment.abandonLookups', {});
  assert.equal(scalar(demo, 'SELECT outcome FROM enrichment_lookups'), 'error');
  assert.throws(
    () => demo.db.prepare("UPDATE enrichment_lookups SET message = 'x'").run(),
    /cannot change/,
  );
  assert.throws(() => demo.db.prepare('DELETE FROM enrichment_lookups').run(), /append-only/);
  close();
});

test('the retention sweep deletes old provider data and keeps a value that was accepted', async () => {
  const { demo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  await lookup(demo, marcus);
  const company = companyId(demo, BRINDLE);
  const phone = demo.db
    .prepare("SELECT id, version, value_text FROM company_profile_facts WHERE field = 'phone'")
    .get() as { id: string; version: number; value_text: string };
  const version = scalar(demo, 'SELECT version FROM companies WHERE id = ?', company) as number;
  run(
    demo,
    marcus,
    'company.acceptProfileFact',
    { id: company, factId: phone.id, factVersion: phone.version },
    version,
  );
  const retain = Object.fromEntries(PROVIDER_IDS.map((id) => [id, 30])) as Record<
    (typeof PROVIDER_IDS)[number],
    number
  >;
  assert.equal(sweepEnrichment(demo.db, retain, new Date()), 0, 'fresh data stays');
  const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
  assert.ok(sweepEnrichment(demo.db, retain, later) > 0);
  assert.equal(scalar(demo, 'SELECT count(*) FROM company_profile_facts'), 0);
  assert.equal(
    scalar(demo, "SELECT count(*) FROM source_records WHERE source_system LIKE 'enrichment:%'"),
    0,
  );
  assert.equal(scalar(demo, 'SELECT phone FROM companies WHERE id = ?', company), phone.value_text);
  assert.equal(
    scalar(demo, 'SELECT count(*) FROM enrichment_lookups'),
    1,
    'the log of what was sent stays',
  );
  close();
});

test('only enrichment source records may be deleted; every other source record stays append-only', async () => {
  const { demo, close } = await enrichmentSetup();
  demo.db
    .prepare(
      `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
       VALUES ('b1', 'x', 'x', '2026-01-01', 'committed', 'x')`,
    )
    .run();
  demo.db
    .prepare(
      `INSERT INTO source_records (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256, payload, record_type, record_id, created_at)
       VALUES ('s1', 'b1', 'csv', 'f', '1', 'k', 'h', '{}', 'company', 'c', '2026-01-01')`,
    )
    .run();
  assert.throws(
    () => demo.db.prepare("DELETE FROM source_records WHERE id = 's1'").run(),
    /append-only/,
  );
  close();
});
