import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { runCommand } from '../src/commands/index.ts';
import { currentEnrichment } from '../src/enrichment/config.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, companyId, enrichmentSetup } from './enrichment-harness.ts';
import type { Demo } from './tableau-harness.ts';

type Fact = { id: string; version: number };

async function looked(name = 'Brindle Creek Bakery') {
  const setup = await enrichmentSetup();
  const runtime = currentEnrichment()!;
  const company = companyId(setup.demo, name);
  await lookupCompany(setup.demo.db, runtime, actorOf(setup.demo, 'marcus'), company, ['apollo']);
  return { ...setup, company };
}

function factOf(demo: Demo, company: string, field: string): Fact {
  return demo.db
    .prepare('SELECT id, version FROM company_profile_facts WHERE company_id = ? AND field = ?')
    .get(company, field) as Fact;
}

function companyRow(demo: Demo, company: string): Record<string, unknown> {
  return demo.db.prepare('SELECT * FROM companies WHERE id = ?').get(company) as Record<
    string,
    unknown
  >;
}

function accept(demo: Demo, actor: Actor, company: string, field: string, version?: number) {
  const fact = factOf(demo, company, field);
  const row = companyRow(demo, company);
  return runCommand(demo.db, actor, {
    command: 'company.acceptProfileFact',
    idempotencyKey: randomUUID(),
    expectedVersion: version ?? (row.version as number),
    input: { id: company, factId: fact.id, factVersion: fact.version },
  });
}

function statusOf(action: () => unknown): number {
  try {
    action();
  } catch (error) {
    return error instanceof AppError ? error.status : -1;
  }
  return 0;
}

test('accepting copies the provider value into the company on the version the banker saw', async () => {
  const { demo, company, close } = await looked();
  const before = companyRow(demo, company);
  accept(demo, actorOf(demo, 'priya'), company, 'phone');
  const after = companyRow(demo, company);
  const phone = demo.db
    .prepare("SELECT value_text FROM company_profile_facts WHERE field = 'phone'")
    .get() as { value_text: string };
  assert.equal(after.phone, phone.value_text);
  assert.equal(after.version, (before.version as number) + 1);
  const audits = demo.db
    .prepare(
      "SELECT record_type, after_json FROM audit_log WHERE command = 'company.acceptProfileFact' ORDER BY id",
    )
    .all() as { record_type: string; after_json: string }[];
  assert.deepEqual(
    audits.map((entry) => entry.record_type),
    ['company', 'company_profile_fact'],
  );
  const note = JSON.parse(audits[1]!.after_json) as { provider: string; field: string };
  assert.deepEqual([note.provider, note.field], ['apollo', 'phone']);
  close();
});

test('accepting needs the company version, and refuses a stale company or a suggestion that changed', async () => {
  const { demo, company, close } = await looked();
  const priya = actorOf(demo, 'priya');
  const fact = factOf(demo, company, 'phone');
  const send = (expectedVersion: number | undefined, factVersion: number) =>
    statusOf(() =>
      runCommand(demo.db, priya, {
        command: 'company.acceptProfileFact',
        idempotencyKey: randomUUID(),
        expectedVersion,
        input: { id: company, factId: fact.id, factVersion },
      }),
    );
  const version = companyRow(demo, company).version as number;
  assert.equal(send(undefined, fact.version), 400, 'a version is required');
  assert.equal(send(version + 5, fact.version), 409, 'stale company');
  assert.equal(send(version, fact.version + 1), 409, 'the suggestion changed');
  assert.equal(companyRow(demo, company).phone, null, 'nothing was written');
  assert.equal(send(version, fact.version), 0);
  close();
});

test('values land in the right company fields: revenue in cents, state as a code, first NAICS code, website and domain', async () => {
  const { demo, company, close } = await looked();
  const dana = actorOf(demo, 'dana');
  for (const field of [
    'annual_revenue',
    'state',
    'naics_codes',
    'website_url',
    'estimated_num_employees',
    'founded_year',
    'street_address',
  ]) {
    accept(demo, dana, company, field);
  }
  const row = companyRow(demo, company);
  assert.equal(row.annual_revenue_cents, 254_400_000);
  assert.equal(row.state, 'OH');
  assert.equal(row.naics_code, '311811');
  assert.equal(row.website, 'https://www.brindlecreekbakery.test');
  assert.equal(row.website_domain, 'brindlecreekbakery.test');
  assert.equal(row.employee_count, 27);
  assert.equal(row.founded_year, 1978);
  assert.equal(row.street, '100 Commerce Way');
  close();
});

test('a value with no company field is refused, an analyst may not accept, and another company has no such value', async () => {
  const { demo, company, close } = await looked();
  assert.equal(
    statusOf(() => accept(demo, actorOf(demo, 'dana'), company, 'linkedin_url')),
    400,
  );
  assert.equal(
    statusOf(() => accept(demo, actorOf(demo, 'lena'), company, 'phone')),
    403,
  );
  const other = companyId(demo, 'Cobalt Ridge Machining');
  const fact = factOf(demo, company, 'phone');
  const status = statusOf(() =>
    runCommand(demo.db, actorOf(demo, 'dana'), {
      command: 'company.acceptProfileFact',
      idempotencyKey: randomUUID(),
      expectedVersion: companyRow(demo, other).version as number,
      input: { id: other, factId: fact.id, factVersion: fact.version },
    }),
  );
  assert.equal(status, 404);
  close();
});

test('editing a company without the two new fields keeps them; the form value replaces them', async () => {
  const { demo, company, close } = await looked();
  accept(demo, actorOf(demo, 'dana'), company, 'founded_year');
  const row = companyRow(demo, company);
  const run = (input: Record<string, unknown>) =>
    runCommand(demo.db, actorOf(demo, 'priya'), {
      command: 'company.update',
      idempotencyKey: randomUUID(),
      expectedVersion: companyRow(demo, company).version as number,
      input: { id: company, legalName: row.legal_name, ...input },
    });
  run({ city: 'Dayton' });
  assert.equal(companyRow(demo, company).founded_year, 1978, 'left out, so kept');
  run({ foundedYear: 1990, websiteDomain: 'example.test' });
  assert.equal(companyRow(demo, company).founded_year, 1990);
  assert.equal(companyRow(demo, company).website_domain, 'example.test');
  run({ foundedYear: null });
  assert.equal(companyRow(demo, company).founded_year, null);
  close();
});
