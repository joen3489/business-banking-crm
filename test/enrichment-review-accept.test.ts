import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { currentEnrichment } from '../src/enrichment/config.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import { sweepEnrichment } from '../src/enrichment/sweep.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, companyId, enrichmentSetup } from './enrichment-harness.ts';
import { setup } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const BRINDLE = 'Brindle Creek Bakery';

function runtime() {
  const current = currentEnrichment();
  assert.ok(current);
  return current;
}

function setFact(demo: Demo, field: string, column: string, value: string | number): void {
  demo.db
    .prepare(`UPDATE company_profile_facts SET ${column} = ? WHERE field = ?`)
    .run(value, field);
}

function acceptStatus(demo: Demo, company: string, field: string): number {
  const fact = demo.db
    .prepare('SELECT id, version FROM company_profile_facts WHERE field = ?')
    .get(field) as { id: string; version: number };
  const row = demo.db.prepare('SELECT version FROM companies WHERE id = ?').get(company) as {
    version: number;
  };
  try {
    runCommand(demo.db, actorOf(demo, 'marcus'), {
      command: 'company.acceptProfileFact',
      idempotencyKey: randomUUID(),
      expectedVersion: row.version,
      input: { id: company, factId: fact.id, factVersion: fact.version },
    });
  } catch (error) {
    return error instanceof AppError ? error.status : -1;
  }
  return 0;
}

test('accepting follows the company field rules: website scheme, state, NAICS and founded year', async () => {
  const { demo, close } = await enrichmentSetup();
  const company = companyId(demo, BRINDLE);
  await lookupCompany(demo.db, runtime(), actorOf(demo, 'marcus'), company, ['apollo']);
  const bad: [string, string, string | number][] = [
    ['website_url', 'value_text', 'javascript:alert(1)//x.com'],
    ['website_url', 'value_text', 'ftp://files.example.com'],
    ['state', 'value_text', 'Ontario'],
    ['state', 'value_text', 'Zz'],
    ['naics_codes', 'value_text', '1234567890'],
    ['naics_codes', 'value_text', '12a4'],
    ['founded_year', 'value_int', 1500],
    ['founded_year', 'value_int', 0],
  ];
  for (const [field, column, value] of bad) {
    setFact(demo, field, column, value);
    assert.equal(acceptStatus(demo, company, field), 400, `${field} ${value}`);
  }
  setFact(demo, 'website_url', 'value_text', 'https://www.brindle.test/about');
  setFact(demo, 'state', 'value_text', 'Ohio');
  setFact(demo, 'naics_codes', 'value_text', '311811, 311812');
  setFact(demo, 'founded_year', 'value_int', 1985);
  for (const field of ['website_url', 'state', 'naics_codes', 'founded_year']) {
    assert.equal(acceptStatus(demo, company, field), 0, field);
  }
  const row = demo.db
    .prepare(
      'SELECT website, website_domain, state, naics_code, founded_year FROM companies WHERE id = ?',
    )
    .get(company);
  assert.deepEqual(
    { ...row },
    {
      website: 'https://www.brindle.test/about',
      website_domain: 'brindle.test',
      state: 'OH',
      naics_code: '311811',
      founded_year: 1985,
    },
  );
  close();
});

test('the panel offers no Accept for a value the company field would refuse, and says why', async () => {
  const demo = setup();
  const app = await startApp(demo);
  try {
    const company = companyId(demo, BRINDLE);
    const marcus = await app.signIn('marcus');
    await app.post(marcus, `/companies/${company}/enrich`, { provider: 'apollo' });
    setFact(demo, 'website_url', 'value_text', 'javascript:alert(1)//x.com');
    const fact = demo.db
      .prepare("SELECT id FROM company_profile_facts WHERE field = 'website_url'")
      .get() as { id: string };
    const page = await (await app.get(marcus, `/companies/${company}`)).text();
    assert.doesNotMatch(page, new RegExp(`profile-facts/${fact.id}/accept`));
    assert.match(page, /This value doesn&#39;t fit the company field/);
    assert.match(page, /profile-facts\/[0-9a-f-]+\/accept/, 'other values still offer Accept');
  } finally {
    app.close();
  }
});

test('the same form key submitted twice over HTTP looks up once', async () => {
  const demo = setup();
  const app = await startApp(demo);
  try {
    const company = companyId(demo, BRINDLE);
    const marcus = await app.signIn('marcus');
    const form = { provider: 'apollo', idempotencyKey: randomUUID() };
    await app.post(marcus, `/companies/${company}/enrich`, form);
    await app.post(marcus, `/companies/${company}/enrich`, form);
    const row = demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as {
      n: number;
    };
    assert.equal(row.n, 1);
  } finally {
    app.close();
  }
});

test('the retention sweep is a command run as system:enrichment, counts in the audit, and clears emptied batches', async () => {
  const { demo, close } = await enrichmentSetup();
  const company = companyId(demo, BRINDLE);
  await lookupCompany(demo.db, runtime(), actorOf(demo, 'marcus'), company, ['apollo']);
  const retain = { apollo: 30, relpro: 30, viq: 30 };
  const later = new Date(Date.now() + 31 * 86_400_000);
  const removed = sweepEnrichment(demo.db, retain, later);
  assert.ok(removed > 0);
  const audit = demo.db
    .prepare("SELECT actor_id, after_json FROM audit_log WHERE command = 'enrichment.sweep'")
    .get() as { actor_id: string; after_json: string };
  assert.equal(audit.actor_id, 'system:enrichment');
  const counts = JSON.parse(audit.after_json) as Record<string, number>;
  assert.ok(counts.facts > 0 && counts.sources > 0 && counts.batches > 0);
  const batches = demo.db
    .prepare("SELECT count(*) AS n FROM import_batches WHERE source_dir_name = 'enrichment'")
    .get() as { n: number };
  assert.equal(batches.n, 0);
  const lookups = demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as {
    n: number;
  };
  assert.equal(lookups.n, 1, 'the log stays');
  close();
});
