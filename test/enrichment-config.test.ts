import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadEnrichmentRuntime, retentionOf } from '../src/enrichment/config.ts';
import { mappingReady } from '../src/enrichment/mapped.ts';
import { RELPRO_MAP } from '../src/enrichment/relpro-map.ts';
import { VIQ_MAP } from '../src/enrichment/viq-map.ts';

test('everything is off by default, with Apollo capped at 500 a month and a year of retention', () => {
  const runtime = loadEnrichmentRuntime({});
  for (const slot of Object.values(runtime.providers)) {
    assert.equal(slot.info.enabled, false);
    assert.equal(slot.client, null);
    assert.equal(slot.info.retainDays, 365);
  }
  assert.equal(runtime.providers.apollo.info.monthlyCap, 500);
  assert.equal(runtime.providers.relpro.info.monthlyCap, 0);
  assert.equal(runtime.providers.viq.info.monthlyCap, 0);
});

test('Apollo on needs its key; the key is held by the client and never by the info the pages read', () => {
  assert.throws(() => loadEnrichmentRuntime({ CRM_APOLLO: '1' }), /CRM_APOLLO_API_KEY/);
  const runtime = loadEnrichmentRuntime({
    CRM_APOLLO: '1',
    CRM_APOLLO_API_KEY: 'sk-secret-key',
    CRM_APOLLO_MONTHLY_CAP: '40',
    CRM_APOLLO_RETAIN_DAYS: '90',
  });
  const { info, client } = runtime.providers.apollo;
  assert.ok(client);
  assert.deepEqual(
    [info.enabled, info.keyPresent, info.monthlyCap, info.retainDays],
    [true, true, 40, 90],
  );
  assert.doesNotMatch(JSON.stringify(runtime.providers.apollo.info), /sk-secret-key/);
  assert.deepEqual(retentionOf(runtime), { apollo: 90, relpro: 365, viq: 365 });
});

test('RelPro and Vertical IQ refuse to start while their mapping is a placeholder', () => {
  assert.equal(mappingReady(RELPRO_MAP), false);
  assert.equal(mappingReady(VIQ_MAP), false);
  const relpro = {
    CRM_RELPRO: '1',
    CRM_RELPRO_API_KEY: 'k',
    CRM_RELPRO_BASE_URL: 'https://x.test',
  };
  assert.throws(
    () => loadEnrichmentRuntime(relpro),
    /CRM_RELPRO=1 is set, but the RelPro field mapping .* waiting for the vendor's documentation/,
  );
  const viq = { CRM_VIQ: '1', CRM_VIQ_API_KEY: 'k', CRM_VIQ_BASE_URL: 'https://x.test' };
  assert.throws(() => loadEnrichmentRuntime(viq), /Vertical IQ field mapping/);
  const off = loadEnrichmentRuntime({});
  assert.equal(off.providers.relpro.info.mapping, 'awaiting');
});

test('bad caps and retention are refused at startup', () => {
  assert.throws(() => loadEnrichmentRuntime({ CRM_APOLLO_MONTHLY_CAP: '-1' }), /MONTHLY_CAP/);
  assert.throws(() => loadEnrichmentRuntime({ CRM_APOLLO_RETAIN_DAYS: '0' }), /RETAIN_DAYS/);
  assert.throws(() => loadEnrichmentRuntime({ CRM_VIQ_RETAIN_DAYS: 'soon' }), /RETAIN_DAYS/);
});

test('a filled-in vendor map drives the thin adapter; the placeholder maps send nothing', async () => {
  const { createMappedProvider } = await import('../src/enrichment/mapped.ts');
  const { fakeApollo } = await import('./enrichment-harness.ts');
  const server = await fakeApollo((_request, response) => {
    response.end(
      JSON.stringify({ data: { company: { employees: '12', sales: 2.5, nm: 'Acme' } } }),
    );
    return true;
  });
  const map = {
    vendor: 'Test vendor',
    path: '/v1/company',
    keyHeader: 'x-test-key',
    params: { name: 'q', domain: null, city: null, state: null, naics: null },
    resultPath: 'data.company',
    fields: { name: 'nm', estimated_num_employees: 'employees', annual_revenue: 'sales' },
    unitsPerLookup: 2,
  };
  assert.equal(mappingReady(map), true);
  const provider = createMappedProvider('relpro', map, 'a name', {
    apiKey: 'k',
    baseUrl: server.baseUrl,
  });
  const query = { name: 'Acme', domain: 'acme.test', city: 'X', state: 'OH', naics: '1' };
  assert.deepEqual(provider.sent(query), { q: 'Acme' }, 'only what the map names is sent');
  const result = await provider.lookupCompany(query);
  assert.deepEqual(result.facts, [
    { field: 'name', text: 'Acme' },
    { field: 'estimated_num_employees', int: 12 },
    { field: 'annual_revenue', cents: 250 },
  ]);
  assert.equal(result.units, 2);
  assert.equal(server.seen[0]?.headers['x-test-key'], 'k');
  assert.deepEqual(
    createMappedProvider('viq', VIQ_MAP, 'a NAICS code', {
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).sent(query),
    {},
  );
  server.close();
});
