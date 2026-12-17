import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyId } from './enrichment-harness.ts';
import { setup } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const MERIDIAN = 'Meridian Point Logistics';

async function withApp(run: (ctx: Awaited<ReturnType<typeof boot>>) => Promise<void>) {
  const ctx = await boot();
  try {
    await run(ctx);
  } finally {
    ctx.app.close();
  }
}

async function boot() {
  const demo = setup();
  const app = await startApp(demo);
  return { demo, app, company: companyId(demo, MERIDIAN) };
}

test('a manager sees the Look up form with what will be sent; a banker sees none', async () => {
  await withApp(async ({ app, company }) => {
    const marcus = await app.signIn('marcus');
    const page = await (await app.get(marcus, `/companies/${company}`)).text();
    assert.match(page, /Business profile/);
    assert.match(page, /name="provider" value="apollo"/);
    assert.match(page, /500 of 500 left this month/);
    assert.match(page, /Apollo is sent: name &quot;Meridian Point Logistics&quot;/);
    assert.match(
      page,
      /Nothing about the\s+member, accounts, deals or notes leaves the credit union/,
    );
    const priya = await app.signIn('priya');
    const banker = await (await app.get(priya, `/companies/${company}`)).text();
    assert.doesNotMatch(
      banker,
      /Business profile/,
      'nothing looked up yet, and no form for a banker',
    );
    assert.doesNotMatch(banker, /name="provider"/);
  });
});

test('a banker gets 403 on a lookup; a manager looks up and bankers then see the facts', async () => {
  await withApp(async ({ app, company, demo }) => {
    const priya = await app.signIn('priya');
    const refused = await app.post(priya, `/companies/${company}/enrich`, { provider: 'apollo' });
    assert.equal(refused.status, 403);
    assert.equal(
      (demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as { n: number }).n,
      0,
    );
    const marcus = await app.signIn('marcus');
    const done = await app.post(marcus, `/companies/${company}/enrich`, { provider: 'apollo' });
    assert.equal(done.status, 303);
    const page = await (await app.get(priya, `/companies/${company}`)).text();
    assert.match(page, /Business profile/);
    assert.match(page, /Apollo, [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    assert.match(page, /\$52,000,000(?!\.)/);
    assert.match(page, /data-label="Apollo says"/);
    assert.doesNotMatch(page, /name="provider"/);
    assert.match(page, /\/profile-facts\/[0-9a-f-]+\/accept/, 'a banker may accept');
  });
});

test('the panel puts the CRM value next to the provider value, and Accept changes the company', async () => {
  await withApp(async ({ app, company, demo }) => {
    const marcus = await app.signIn('marcus');
    await app.post(marcus, `/companies/${company}/enrich`, { provider: 'apollo' });
    const page = await (await app.get(marcus, `/companies/${company}`)).text();
    assert.match(page, /Annual revenue/);
    assert.match(page, /\$14,200,000(?!\.)/, 'the CRM figure is shown beside the suggestion');
    const fact = demo.db
      .prepare("SELECT id, version FROM company_profile_facts WHERE field = 'annual_revenue'")
      .get() as { id: string; version: number };
    const version = (
      demo.db.prepare('SELECT version FROM companies WHERE id = ?').get(company) as {
        version: number;
      }
    ).version;
    const stale = await app.post(marcus, `/companies/${company}/profile-facts/${fact.id}/accept`, {
      idempotencyKey: 'stale-key',
      expectedVersion: String(version + 1),
      factVersion: String(fact.version),
    });
    assert.equal(stale.status, 409);
    const accepted = await app.post(
      marcus,
      `/companies/${company}/profile-facts/${fact.id}/accept`,
      {
        idempotencyKey: 'good-key',
        expectedVersion: String(version),
        factVersion: String(fact.version),
      },
    );
    assert.equal(accepted.status, 303);
    const row = demo.db
      .prepare('SELECT annual_revenue_cents AS cents FROM companies WHERE id = ?')
      .get(company) as { cents: number };
    assert.equal(row.cents, 5_200_000_000);
    const after = await (await app.get(marcus, `/companies/${company}`)).text();
    assert.match(after, /Matches/);
  });
});

test('every provider answers in demo mode and Vertical IQ keeps its industry reference', async () => {
  await withApp(async ({ app, company, demo }) => {
    const dana = await app.signIn('dana');
    for (const provider of ['apollo', 'relpro', 'viq']) {
      const response = await app.post(dana, `/companies/${company}/enrich`, { provider });
      assert.equal(response.status, 303, provider);
    }
    const rows = demo.db
      .prepare(
        'SELECT provider, count(*) AS n FROM company_profile_facts GROUP BY provider ORDER BY provider',
      )
      .all() as { provider: string; n: number }[];
    assert.deepEqual(
      rows.map((row) => row.provider),
      ['apollo', 'relpro', 'viq'],
    );
    const sql = "SELECT value_text FROM company_profile_facts WHERE provider = 'viq'";
    const reference = demo.db.prepare(sql).get() as { value_text: string };
    assert.equal(reference.value_text, 'viq-industry-484121');
  });
});

test('a company that does not exist is a 404 for the page and for a lookup', async () => {
  await withApp(async ({ app }) => {
    const marcus = await app.signIn('marcus');
    const missing = '00000000-0000-4000-8000-000000000000';
    assert.equal((await app.get(marcus, `/companies/${missing}`)).status, 404);
    assert.equal(
      (await app.post(marcus, `/companies/${missing}/enrich`, { provider: 'apollo' })).status,
      404,
    );
  });
});

test('Settings, Enrichment is for admins: states, usage, retention and the last lookups, never a key', async () => {
  await withApp(async ({ app, company }) => {
    const dana = await app.signIn('dana');
    const marcus = await app.signIn('marcus');
    await app.post(marcus, `/companies/${company}/enrich`, { provider: 'apollo' });
    const page = await (await app.get(dana, '/admin/enrichment')).text();
    assert.match(page, /Last 50 lookups/);
    assert.match(page, /Marcus Oyelaran/);
    assert.match(page, /name &quot;Meridian Point Logistics&quot;/);
    assert.match(page, /1 of 500/);
    assert.match(page, /365 days/);
    assert.match(page, /Demo fake, nothing leaves the machine/);
    assert.doesNotMatch(page, /demo-apollo-key/);
    assert.equal((await app.get(marcus, '/admin/enrichment')).status, 403);
    const priya = await app.signIn('priya');
    assert.equal((await app.get(priya, '/admin/enrichment')).status, 403);
  });
});
