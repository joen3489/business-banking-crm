import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { commandRegistry, isInternalCommand } from '../src/commands/index.ts';
import { demoEnrichmentRuntime } from '../src/demo/enrichment.ts';
import { useEnrichment } from '../src/enrichment/config.ts';
import type { EnrichmentRuntime } from '../src/enrichment/config.ts';
import {
  industriesDue,
  industryWeeklyOn,
  refreshIndustriesInUse,
  refreshIndustry,
} from '../src/enrichment/industry.ts';
import { sweepEnrichment } from '../src/enrichment/sweep.ts';
import type { IndustryResult } from '../src/enrichment/types.ts';
import { createIndustryLookup, industryMappingReady } from '../src/enrichment/viq-industry.ts';
import type { IndustryMap } from '../src/enrichment/viq-map.ts';
import { VIQ_INDUSTRY_MAP } from '../src/enrichment/viq-map.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import { setup } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const TRUCKING = '484121';

/** The demo providers, with Vertical IQ's industry call replaced by `answer` and every call recorded. */
function runtimeWith(answer: (naics: string) => Partial<IndustryResult>, cap = 0) {
  const asked: unknown[][] = [];
  const runtime = demoEnrichmentRuntime();
  const viq = runtime.providers.viq;
  const base = viq.client?.industry;
  assert.ok(base);
  const client = {
    ...viq.client!,
    industry: async (...args: [string]) => {
      asked.push(args);
      return { ...(await base(args[0])), ...answer(args[0]) };
    },
  };
  const next: EnrichmentRuntime = {
    providers: { ...runtime.providers, viq: { info: { ...viq.info, monthlyCap: cap }, client } },
  };
  useEnrichment(next);
  return { runtime: next, asked };
}

function count(demo: ReturnType<typeof setup>, sql: string): number {
  return Number((demo.db.prepare(sql).get() as Record<string, number>)['n']);
}

test('a manager refreshes an industry: only the NAICS code is sent, logged with no company, and stored with its source', async () => {
  const demo = setup();
  const { runtime, asked } = runtimeWith(() => ({}));
  const summary = await refreshIndustry(demo.db, runtime, actorOf(demo, 'marcus'), TRUCKING);
  assert.equal(summary.outcome, 'ok');
  assert.deepEqual(asked, [[TRUCKING]], 'the provider is handed the NAICS code and nothing else');
  const log = demo.db
    .prepare(
      'SELECT provider, company_id, sent_json, outcome, units, started_by FROM enrichment_lookups',
    )
    .get() as Record<string, unknown>;
  assert.equal(log.provider, 'viq');
  assert.equal(log.company_id, null);
  assert.equal(log.sent_json, JSON.stringify({ naics: TRUCKING }));
  assert.equal(log.units, 1);
  assert.equal(log.started_by, actorOf(demo, 'marcus').id);
  const profile = demo.db.prepare('SELECT * FROM industry_profiles').get() as Record<
    string,
    string
  >;
  assert.equal(profile.outlook, 'declining');
  assert.equal((JSON.parse(profile.talking_points) as string[]).length, 3);
  const source = demo.db
    .prepare('SELECT source_system, record_type, source_key FROM source_records WHERE id = ?')
    .get(profile.source_record_id) as Record<string, string>;
  assert.deepEqual(
    { ...source },
    {
      source_system: 'enrichment:viq',
      record_type: 'industry_profile',
      source_key: `industry:${TRUCKING}`,
    },
  );
  assert.equal(count(demo, "SELECT units AS n FROM enrichment_usage WHERE provider = 'viq'"), 1);
});

test('a banker cannot start an industry lookup, over the page or the command; the commands are internal', async () => {
  const demo = setup();
  const app = await startApp(demo);
  try {
    const priya = await app.signIn('priya');
    const company = companyId(demo, 'Meridian Point Logistics');
    const refused = await app.post(priya, `/companies/${company}/refresh-industry`, { to: 'prep' });
    assert.equal(refused.status, 403);
    assert.equal(count(demo, 'SELECT count(*) AS n FROM enrichment_lookups'), 0);
    const marcus = await app.signIn('marcus');
    const done = await app.post(marcus, `/companies/${company}/refresh-industry`, { to: 'prep' });
    assert.equal(done.status, 303);
    assert.match(done.headers.get('location') ?? '', /\/prep#industry$/);
    assert.equal(count(demo, 'SELECT count(*) AS n FROM industry_profiles'), 1);
  } finally {
    app.close();
  }
  for (const name of ['enrichment.startIndustryLookup', 'enrichment.applyIndustry']) {
    assert.ok(commandRegistry[name], name);
    assert.equal(isInternalCommand({ command: name }), true, `${name} is refused over HTTP`);
  }
});

test('the cap is obeyed: a refresh that would pass it is refused before anything is sent or logged', async () => {
  const demo = setup();
  const { runtime, asked } = runtimeWith(() => ({}), 1);
  const marcus = actorOf(demo, 'marcus');
  await refreshIndustry(demo.db, runtime, marcus, TRUCKING);
  await assert.rejects(
    refreshIndustry(demo.db, runtime, marcus, '621210'),
    (error) =>
      error instanceof AppError && error.status === 409 && /monthly limit of 1/.test(error.message),
  );
  assert.equal(asked.length, 1);
  assert.equal(count(demo, 'SELECT count(*) AS n FROM enrichment_lookups'), 1);
});

test('vendor text is screened and capped before it is stored', async () => {
  const demo = setup();
  const long = 'Sample sentence. '.repeat(40);
  const { runtime } = runtimeWith(() => ({
    points: ['Fine point.', 'Account number 123456789012 is on file.', long],
    title: 'Trucking',
  }));
  const summary = await refreshIndustry(demo.db, runtime, actorOf(demo, 'marcus'), TRUCKING);
  assert.match(summary.message, /1 not kept because it looked like an account number/);
  const row = demo.db.prepare('SELECT talking_points FROM industry_profiles').get() as {
    talking_points: string;
  };
  const points = JSON.parse(row.talking_points) as string[];
  assert.equal(points.length, 2);
  assert.equal(points[0], 'Fine point.');
  assert.ok((points[1] ?? '').length <= 300);
});

test('the weekly runner refreshes each NAICS code in use once, skips fresh content and archived companies', async () => {
  const demo = setup();
  const { runtime, asked } = runtimeWith(() => ({}));
  const due = industriesDue(demo.db, new Date());
  assert.ok(due.includes(TRUCKING));
  assert.equal(new Set(due).size, due.length, 'one entry per code');
  const done = await refreshIndustriesInUse(demo.db, runtime);
  assert.equal(done, due.length);
  assert.equal(asked.length, due.length);
  const sent = demo.db.prepare('SELECT DISTINCT sent_json FROM enrichment_lookups').all();
  assert.equal(sent.length, due.length, 'each lookup sent one NAICS code and nothing else');
  assert.equal(await refreshIndustriesInUse(demo.db, runtime), 0, 'fresh content is left alone');
  const later = new Date(Date.now() + 8 * 86_400_000);
  assert.equal(industriesDue(demo.db, later).length, due.length, 'a week later all are due again');
  demo.db.prepare("UPDATE companies SET archived_at = '2026-01-01T00:00:00.000Z'").run();
  assert.deepEqual(industriesDue(demo.db, later), []);
  assert.equal(industryWeeklyOn({}), true);
  assert.equal(industryWeeklyOn({ CRM_VIQ_WEEKLY: '0' }), false);
});

test('the weekly runner stops at the cap without failing', async () => {
  const demo = setup();
  const { runtime } = runtimeWith(() => ({}), 3);
  assert.equal(await refreshIndustriesInUse(demo.db, runtime), 3);
  assert.equal(count(demo, 'SELECT count(*) AS n FROM industry_profiles'), 3);
});

test('retention removes old industry content and its source records', async () => {
  const demo = setup();
  const { runtime } = runtimeWith(() => ({}));
  await refreshIndustry(demo.db, runtime, actorOf(demo, 'marcus'), TRUCKING);
  const retain = { apollo: 30, relpro: 30, viq: 30 };
  assert.equal(sweepEnrichment(demo.db, retain, new Date()), 0);
  const later = new Date(Date.now() + 31 * 86_400_000);
  assert.ok(sweepEnrichment(demo.db, retain, later) >= 2);
  assert.equal(count(demo, 'SELECT count(*) AS n FROM industry_profiles'), 0);
  assert.equal(
    count(demo, "SELECT count(*) AS n FROM source_records WHERE source_system = 'enrichment:viq'"),
    0,
  );
  assert.equal(count(demo, 'SELECT count(*) AS n FROM enrichment_lookups'), 1, 'the log stays');
});

const TEST_MAP: IndustryMap = {
  path: '/v1/industries',
  naicsParam: 'code',
  resultPath: 'industry',
  fields: { outlook: 'trend', title: 'name', ref: 'id', points: 'tips' },
  outlookWords: { up: 'growing', flat: 'stable', down: 'declining' },
  unitsPerLookup: 2,
};

async function fakeVendor(reply: (res: http.ServerResponse) => void) {
  const seen: { url: URL; key: string | undefined }[] = [];
  const server = http.createServer((req, res) => {
    seen.push({
      url: new URL(req.url ?? '/', 'http://x'),
      key: req.headers['x-viq-key'] as string,
    });
    reply(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, baseUrl, close: () => server.closeAllConnections() ?? server.close() };
}

test('the mapped Vertical IQ adapter sends the NAICS code only, in the vendor header, and reads the vendor words', async () => {
  const vendor = await fakeVendor((res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        industry: { trend: 'DOWN', name: 'Trucking', id: 'p-9', tips: ['a', 'b'] },
      }),
    );
  });
  try {
    const lookup = createIndustryLookup(TEST_MAP, 'x-viq-key', {
      apiKey: 'k-1',
      baseUrl: vendor.baseUrl,
    });
    const result = await lookup.industry!(TRUCKING);
    assert.deepEqual(
      vendor.seen.map((item) => [item.url.pathname, item.url.search, item.key]),
      [['/v1/industries', `?code=${TRUCKING}`, 'k-1']],
    );
    assert.deepEqual(
      [result.outlook, result.title, result.ref, result.points, result.units],
      ['declining', 'Trucking', 'p-9', ['a', 'b'], 2],
    );
  } finally {
    vendor.close();
  }
});

test('the mapped adapter reports a rate limit as a pause, an unknown outlook as no match, and the placeholder map as not ready', async () => {
  assert.equal(industryMappingReady(VIQ_INDUSTRY_MAP), false);
  assert.equal(industryMappingReady(TEST_MAP), true);
  const limited = await fakeVendor((res) => {
    res.statusCode = 429;
    res.setHeader('retry-after', '120');
    res.end('{"secret":"not quoted"}');
  });
  try {
    const lookup = createIndustryLookup(TEST_MAP, 'x-viq-key', {
      apiKey: 'k',
      baseUrl: limited.baseUrl,
    });
    await assert.rejects(
      lookup.industry!(TRUCKING),
      (error: Error & { kind?: string; retryAfterSeconds?: number }) => {
        assert.equal(error.kind, 'rate_limited');
        assert.equal(error.retryAfterSeconds, 120);
        assert.doesNotMatch(error.message, /secret/);
        return true;
      },
    );
  } finally {
    limited.close();
  }
  const odd = await fakeVendor((res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ industry: { trend: 'sideways' } }));
  });
  try {
    const lookup = createIndustryLookup(TEST_MAP, 'x-viq-key', {
      apiKey: 'k',
      baseUrl: odd.baseUrl,
    });
    assert.equal((await lookup.industry!(TRUCKING)).match, false);
  } finally {
    odd.close();
  }
});
