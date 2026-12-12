import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { demoEnrichmentRuntime } from '../src/demo/enrichment.ts';
import { useEnrichment } from '../src/enrichment/config.ts';
import type { EnrichmentRuntime } from '../src/enrichment/config.ts';
import {
  industriesDue,
  refreshIndustriesInUse,
  refreshIndustry,
} from '../src/enrichment/industry.ts';
import { EnrichmentError } from '../src/enrichment/types.ts';
import type { IndustryResult } from '../src/enrichment/types.ts';
import { createIndustryLookup } from '../src/enrichment/viq-industry.ts';
import type { IndustryMap } from '../src/enrichment/viq-map.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import { setup } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const DAY = 86_400_000;
const NO_MATCH: IndustryResult = {
  match: false,
  outlook: null,
  title: '',
  ref: '',
  points: [],
  units: 1,
  code: null,
};

function runtimeWith(industry: (naics: string) => Promise<IndustryResult>): EnrichmentRuntime {
  const base = demoEnrichmentRuntime();
  const viq = base.providers.viq;
  const next: EnrichmentRuntime = {
    providers: { ...base.providers, viq: { info: viq.info, client: { ...viq.client!, industry } } },
  };
  useEnrichment(next);
  return next;
}

function demoIndustry(): (naics: string) => Promise<IndustryResult> {
  const industry = demoEnrichmentRuntime().providers.viq.client?.industry;
  assert.ok(industry);
  return industry;
}

test('an error ends the weekly run at the first code, and that code is not retried for a day', async () => {
  const demo = setup();
  const codes = industriesDue(demo.db, new Date()).length;
  assert.ok(codes > 1, 'the demo has several codes in use');
  const asked: string[] = [];
  const runtime = runtimeWith(async (naics) => {
    asked.push(naics);
    throw new EnrichmentError('Vertical IQ had an internal problem.');
  });
  const start = new Date();
  await refreshIndustriesInUse(demo.db, runtime, start);
  assert.equal(asked.length, 1, 'the run stops on the first error instead of trying every code');
  const [failed] = asked;
  const hourLater = new Date(start.getTime() + 3_600_000);
  assert.ok(!industriesDue(demo.db, hourLater).includes(failed ?? ''));
  await refreshIndustriesInUse(demo.db, runtime, hourLater);
  assert.equal(asked.filter((naics) => naics === failed).length, 1, 'not retried an hour later');
  assert.equal(asked.length, 2, 'one code per run, each stopped by its error');
  const nextDay = new Date(start.getTime() + DAY + 60_000);
  assert.ok(industriesDue(demo.db, nextDay).includes(failed ?? ''));
  await refreshIndustriesInUse(demo.db, runtime, nextDay);
  assert.equal(asked.filter((naics) => naics === failed).length, 2, 'a day on it is tried again');
});

test('a code with no match waits a week before it is asked about again', async () => {
  const demo = setup();
  const asked: string[] = [];
  const runtime = runtimeWith(async (naics) => {
    asked.push(naics);
    return NO_MATCH;
  });
  const start = new Date();
  const first = await refreshIndustriesInUse(demo.db, runtime, start);
  assert.equal(first, asked.length);
  const total = asked.length;
  await refreshIndustriesInUse(demo.db, runtime, new Date(start.getTime() + 3 * DAY));
  assert.equal(asked.length, total, 'three days later nothing is asked');
  const used = demo.db
    .prepare("SELECT units FROM enrichment_usage WHERE provider = 'viq'")
    .get() as {
    units: number;
  };
  assert.equal(used.units, total, 'one unit for each code, once');
  await refreshIndustriesInUse(demo.db, runtime, new Date(start.getTime() + 8 * DAY));
  assert.equal(asked.length, total * 2, 'a week on, each is asked again');
});

const MAP: IndustryMap = {
  path: '/v1/industries',
  naicsParam: 'code',
  resultPath: 'industry',
  fields: { outlook: 'trend', title: 'name', ref: 'id', points: 'tips' },
  outlookWords: { up: 'growing', flat: 'stable', down: 'declining' },
  unitsPerLookup: 1,
};

test('a 401 from Vertical IQ pauses the provider for 24 hours, as a rate limit does', async () => {
  const seen: string[] = [];
  const server = http.createServer((request, response) => {
    seen.push(request.url ?? '');
    response.statusCode = 401;
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const demo = setup();
    const adapter = createIndustryLookup(MAP, 'x-viq-key', { apiKey: 'k', baseUrl });
    const runtime = runtimeWith(adapter.industry!);
    const marcus = actorOf(demo, 'marcus');
    const first = await refreshIndustry(demo.db, runtime, marcus, '484121');
    assert.equal(first.outcome, 'error');
    const row = demo.db
      .prepare('SELECT retry_after_at, started_at FROM enrichment_lookups')
      .get() as { retry_after_at: string | null; started_at: string };
    assert.ok(row.retry_after_at, 'the pause is recorded on the log row');
    const hours = (Date.parse(row.retry_after_at) - Date.parse(row.started_at)) / 3_600_000;
    assert.ok(hours > 23.9 && hours < 24.1, `paused for a day, not ${hours} hours`);
    await assert.rejects(
      refreshIndustry(demo.db, runtime, marcus, '621210'),
      (error) => error instanceof AppError && error.status === 409,
    );
    assert.equal(seen.length, 1, 'nothing more is sent while the provider is paused');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a malformed NAICS code does not abort the run: it is skipped and the others are refreshed', async () => {
  const demo = setup();
  const [first] = demo.db
    .prepare('SELECT id FROM companies WHERE naics_code IS NOT NULL')
    .all() as {
    id: string;
  }[];
  demo.db.prepare("UPDATE companies SET naics_code = '48-49' WHERE id = ?").run(first?.id);
  demo.db
    .prepare(
      "UPDATE companies SET naics_code = '5412x' WHERE id = (SELECT id FROM companies WHERE naics_code = '484121' LIMIT 1)",
    )
    .run();
  const due = industriesDue(demo.db, new Date());
  assert.ok(!due.includes('48-49') && !due.includes('5412x'));
  const asked: string[] = [];
  const base = demoIndustry();
  const runtime = runtimeWith(async (naics) => {
    asked.push(naics);
    return base(naics);
  });
  const done = await refreshIndustriesInUse(demo.db, runtime, new Date());
  assert.equal(done, due.length, 'every valid code was refreshed');
  assert.deepEqual(asked.sort(), [...due].sort());
});

test('an unexpected error on one code is logged by name and the run goes on to the next', async () => {
  const demo = setup();
  const due = industriesDue(demo.db, new Date());
  const real = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    const runtime = runtimeWith(demoIndustry());
    const failing = { ...runtime };
    const original = demo.db.prepare.bind(demo.db);
    let broke = false;
    (demo.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (!broke && sql.includes('INSERT INTO industry_profiles')) {
        broke = true;
        throw new TypeError('secret detail that must not be logged');
      }
      return original(sql);
    };
    const done = await refreshIndustriesInUse(demo.db, failing, new Date());
    assert.ok(done >= due.length - 1, 'the run went on past the failing code');
    assert.ok(logged.some((line) => line.includes('TypeError')));
    assert.ok(!JSON.stringify(logged).includes('secret detail'));
  } finally {
    console.error = real;
  }
});

test('company.create and company.update accept only a NAICS code of 2 to 6 digits', () => {
  const demo = setup();
  const priya = actorOf(demo, 'priya');
  const id = companyId(demo, 'Meridian Point Logistics');
  const update = (naicsCode: string | null) =>
    runCommand(demo.db, priya, {
      command: 'company.update',
      idempotencyKey: randomUUID(),
      expectedVersion: (
        demo.db.prepare('SELECT version FROM companies WHERE id = ?').get(id) as { version: number }
      ).version,
      input: { id, legalName: 'Meridian Point Logistics', naicsCode },
    });
  for (const bad of ['48-49', '4', '1234567', 'abc', '4841 21']) {
    assert.throws(
      () => update(bad),
      (error) => error instanceof AppError && error.status === 400,
      bad,
    );
  }
  update('484121');
  update(null);
  const create = (naicsCode: string) =>
    runCommand(demo.db, priya, {
      command: 'company.create',
      idempotencyKey: randomUUID(),
      input: { legalName: `Code Test ${naicsCode}`, naicsCode },
    });
  assert.throws(
    () => create('48-49'),
    (error) => error instanceof AppError && error.status === 400,
  );
  create('48');
});

test('refresh industry: a double submit with one key makes one call, and a pending lookup of that NAICS is a 409', async () => {
  const demo = setup();
  const asked: string[] = [];
  const base = demoIndustry();
  const runtime = runtimeWith(async (naics) => {
    asked.push(naics);
    return base(naics);
  });
  const app = await startApp(demo, {}, undefined, runtime);
  try {
    const marcus = await app.signIn('marcus');
    const company = companyId(demo, 'Meridian Point Logistics');
    const form = { to: 'prep', idempotencyKey: 'refresh-once' };
    const first = await app.post(marcus, `/companies/${company}/refresh-industry`, form);
    const again = await app.post(marcus, `/companies/${company}/refresh-industry`, form);
    assert.equal(first.status, 303);
    assert.equal(again.status, 303);
    assert.equal(asked.length, 1, 'the second submission made no second call');
    const naics = (
      demo.db.prepare('SELECT naics_code AS n FROM companies WHERE id = ?').get(company) as {
        n: string;
      }
    ).n;
    demo.db
      .prepare(
        `INSERT INTO enrichment_lookups (id, provider, company_id, started_by, started_at, sent_json, outcome, units_reserved)
         VALUES (?, 'viq', NULL, ?, ?, ?, 'pending', 1)`,
      )
      .run(
        randomUUID(),
        actorOf(demo, 'marcus').id,
        new Date().toISOString(),
        JSON.stringify({ naics }),
      );
    const refused = await app.post(marcus, `/companies/${company}/refresh-industry`, {
      to: 'prep',
      idempotencyKey: 'another',
    });
    assert.equal(refused.status, 409);
    assert.equal(asked.length, 1);
  } finally {
    app.close();
  }
});
