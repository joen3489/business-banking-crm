import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApolloProvider, sameCityAndState } from '../src/enrichment/apollo.ts';
import { DEMO_APOLLO_KEY } from '../src/demo/enrichment.ts';
import { EnrichmentError } from '../src/enrichment/types.ts';
import type { CompanyQuery } from '../src/enrichment/types.ts';
import { fakeApollo } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';

const BRINDLE: CompanyQuery = {
  name: 'Brindle Creek Bakery',
  domain: 'brindlecreekbakery.test',
  city: 'Dayton',
  state: 'OH',
  naics: '311811',
};

async function lookup(behavior: Behavior | undefined, query: CompanyQuery, limits = {}) {
  const apollo = await fakeApollo(behavior);
  const provider = createApolloProvider(
    { apiKey: DEMO_APOLLO_KEY, baseUrl: apollo.baseUrl, ...limits },
    fetch,
  );
  try {
    return { apollo, result: await provider.lookupCompany(query) };
  } finally {
    apollo.close();
  }
}

async function failure(behavior: Behavior, limits = {}): Promise<EnrichmentError> {
  const apollo = await fakeApollo(behavior);
  const provider = createApolloProvider(
    { apiKey: DEMO_APOLLO_KEY, baseUrl: apollo.baseUrl, ...limits },
    fetch,
  );
  try {
    await provider.lookupCompany(BRINDLE);
  } catch (error) {
    assert.ok(error instanceof EnrichmentError, 'a fixed-sentence error');
    return error;
  } finally {
    apollo.close();
  }
  throw new Error('the lookup should have failed');
}

test('the request is a GET to organizations/enrich with the key in x-api-key and only name and domain', async () => {
  const { apollo, result } = await lookup(undefined, BRINDLE);
  const [request] = apollo.seen;
  assert.equal(apollo.seen.length, 1);
  assert.equal(request?.method, 'GET');
  assert.equal(request?.url.pathname, '/api/v1/organizations/enrich');
  assert.equal(request?.headers['x-api-key'], DEMO_APOLLO_KEY);
  assert.equal(request?.headers.accept, 'application/json');
  assert.deepEqual([...request!.url.searchParams.keys()].sort(), ['domain', 'name']);
  assert.equal(request?.url.searchParams.get('domain'), 'brindlecreekbakery.test');
  assert.equal(result.match, true);
  assert.equal(result.units, 1);
});

test('the kept fields are the allow-list: revenue in cents, ten keywords at most, nothing else', async () => {
  const org = {
    id: 'org-1',
    name: 'Acme',
    annual_revenue: 1234567.89,
    estimated_num_employees: 40,
    keywords: Array.from({ length: 14 }, (_unused, index) => `kw${index}`),
    naics_codes: ['311811', '311812'],
    founded_year: 1990,
    owner_secret: 'must not be kept',
    employee_emails: ['a@b.test'],
  };
  const behavior: Behavior = (_request, response) => {
    response.end(JSON.stringify({ organization: org }));
    return true;
  };
  const { result } = await lookup(behavior, BRINDLE);
  const byField = Object.fromEntries(result.facts.map((fact) => [fact.field, fact]));
  assert.equal(byField.annual_revenue?.cents, 123456789);
  assert.equal(byField.estimated_num_employees?.int, 40);
  assert.equal(byField.organization_id?.text, 'org-1');
  assert.equal(byField.keywords?.text?.split(', ').length, 10);
  assert.equal(byField.naics_codes?.text, '311811, 311812');
  assert.deepEqual(Object.keys(byField).sort(), [
    'annual_revenue',
    'estimated_num_employees',
    'founded_year',
    'keywords',
    'naics_codes',
    'name',
    'organization_id',
  ]);
});

test('without a domain only the name is sent, and the result must be in the same city and state', async () => {
  const noDomain = { ...BRINDLE, domain: null };
  const found = await lookup(undefined, noDomain);
  assert.deepEqual([...found.apollo.seen[0]!.url.searchParams.keys()], ['name']);
  assert.equal(found.result.match, true, 'Dayton, OH matches the result "Dayton, Ohio"');
  for (const other of [{ city: 'Toledo' }, { state: 'IN' }, { city: null }, { state: null }]) {
    const { result } = await lookup(undefined, { ...noDomain, ...other });
    assert.equal(result.match, false, JSON.stringify(other));
    assert.equal(result.units, 1, 'Apollo charged for the company it returned');
  }
  assert.equal(sameCityAndState(noDomain, { city: 'dayton', state: 'Ohio' }), true);
});

test('no match is a plain no-match and costs nothing', async () => {
  const query = { ...BRINDLE, name: 'Nobody Inc', domain: 'nobody.test' };
  const { result } = await lookup(undefined, query);
  assert.deepEqual([result.match, result.units, result.facts.length], [false, 0, 0]);
});

test('a redirect is refused and never followed', async () => {
  const target = await fakeApollo();
  const behavior: Behavior = (_request, response) => {
    response.statusCode = 302;
    response.setHeader('location', `${target.baseUrl}/api/v1/organizations/enrich?domain=x.test`);
    response.end();
    return true;
  };
  const error = await failure(behavior);
  assert.match(error.message, /redirect/);
  assert.equal(target.seen.length, 0, 'the key never reached the other address');
  target.close();
});

test('401, 403, 422 and 429 are told in fixed sentences that never quote the response', async () => {
  const answer = (status: number, headers: Record<string, string> = {}): Behavior => {
    return (_request, response) => {
      response.statusCode = status;
      for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
      }
      response.end(JSON.stringify({ error: 'SECRET-BODY-TEXT', error_code: 'ROOT_CODE' }));
      return true;
    };
  };
  for (const status of [401, 403]) {
    assert.equal((await failure(answer(status))).message, 'Apollo refused the key');
  }
  assert.equal((await failure(answer(422))).message, 'Apollo needs a domain or name');
  const limited = await failure(answer(429, { 'retry-after': '120' }));
  assert.equal(limited.message, "Apollo's rate limit was reached; try again later");
  assert.equal(limited.kind, 'rate_limited');
  assert.equal(limited.retryAfterSeconds, 120);
  for (const status of [400, 500]) {
    const error = await failure(answer(status));
    assert.doesNotMatch(error.message, /SECRET-BODY-TEXT/);
  }
});

test('the error code is read from error_details.code, then from the root error_code', async () => {
  const body = (json: object): Behavior => {
    return (_request, response) => {
      response.statusCode = 422;
      response.end(JSON.stringify(json));
      return true;
    };
  };
  assert.equal(
    (await failure(body({ error_details: { code: 'NESTED' }, error_code: 'ROOT' }))).code,
    'NESTED',
  );
  assert.equal((await failure(body({ error_code: 'ROOT' }))).code, 'ROOT');
  assert.equal((await failure(body({ error_code: 'has spaces and <markup>' }))).code, null);
});

test('a slow or oversized answer is a fixed sentence', async () => {
  const slow: Behavior = () => true;
  assert.match(
    (await failure(slow, { timeoutMs: 80 })).message,
    /did not answer within 30 seconds/,
  );
  const large: Behavior = (_request, response) => {
    response.end(JSON.stringify({ organization: { name: 'x'.repeat(5000) } }));
    return true;
  };
  assert.match((await failure(large, { maxBytes: 1000 })).message, /more than 1 KB/);
  const notJson: Behavior = (_request, response) => {
    response.end('<html>SECRET-BODY-TEXT</html>');
    return true;
  };
  const error = await failure(notJson);
  assert.match(error.message, /form the CRM does not know/);
  assert.doesNotMatch(error.message, /SECRET-BODY-TEXT/);
});
