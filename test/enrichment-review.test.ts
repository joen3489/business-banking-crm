import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { currentEnrichment } from '../src/enrichment/config.ts';
import { domainOf } from '../src/enrichment/fields.ts';
import { abandonStaleLookups, lookupCompany } from '../src/enrichment/lookup.ts';
import type { EnrichmentProvider } from '../src/enrichment/types.ts';
import { AppError } from '../src/errors.ts';
import { actorOf, companyId, enrichmentSetup, infoOf } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import type { Demo } from './tableau-harness.ts';

const BRINDLE = 'Brindle Creek Bakery';
const REFUSAL =
  'The company name holds a number that must not leave the credit union; fix the name first';

type LogRow = { outcome: string; units: number; message: string; sent_json: string };

function runtime() {
  const current = currentEnrichment();
  assert.ok(current);
  return current;
}

function logRows(demo: Demo): LogRow[] {
  return demo.db
    .prepare('SELECT outcome, units, message, sent_json FROM enrichment_lookups ORDER BY rowid')
    .all() as LogRow[];
}

function count(demo: Demo, sql: string): number {
  return (demo.db.prepare(sql).get() as { n: number }).n;
}

function org(extra: Record<string, unknown>): Behavior {
  return (_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({ organization: { id: 'x1', name: 'Brindle', city: 'Dayton', ...extra } }),
    );
    return true;
  };
}

async function statusOf(action: () => Promise<unknown>): Promise<number> {
  try {
    await action();
  } catch (error) {
    return error instanceof AppError ? error.status : -1;
  }
  return 0;
}

function rename(demo: Demo, id: string, name: string, domain: string | null = null): string {
  demo.db
    .prepare('UPDATE companies SET legal_name = ?, website_domain = ? WHERE id = ?')
    .run(name, domain, id);
  return id;
}

function existingNumbers(demo: Demo): { member: string; loan: string } {
  const member = demo.db
    .prepare('SELECT member_number AS n FROM memberships WHERE company_id IS NOT NULL LIMIT 1')
    .get() as { n: string };
  const loan = demo.db
    .prepare('SELECT loan_number AS n FROM loans WHERE loan_number IS NOT NULL LIMIT 1')
    .get() as { n: string };
  return { member: member.n, loan: loan.n };
}

test('a number typed into the company name is never sent: the lookup is skipped and the log says so', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  const brindle = companyId(demo, BRINDLE);
  const { member, loan } = existingNumbers(demo);
  const owner = demo.db
    .prepare('SELECT company_id AS id FROM memberships WHERE member_number = ?')
    .get(member) as { id: string };
  const ownMember = demo.db
    .prepare('SELECT legal_name AS n FROM companies WHERE id = ?')
    .get(owner.id);
  const names = [
    `${BRINDLE} EIN 12-3456789`,
    `${BRINDLE} 123456789`,
    `${BRINDLE} 1234567`,
    `${BRINDLE} $1,250,000`,
    `${BRINDLE} routing number`,
    `${BRINDLE} loan ${loan}`,
  ];
  for (const name of names) {
    const id = rename(demo, brindle, name);
    await lookupCompany(demo.db, runtime(), marcus, id, ['apollo']);
  }
  const own = (ownMember as { n: string }).n;
  demo.db
    .prepare('UPDATE companies SET legal_name = ? WHERE id = ?')
    .run(`${own} ${member}`, owner.id);
  await lookupCompany(demo.db, runtime(), marcus, owner.id, ['apollo']);
  assert.equal(apollo.seen.length, 0, 'nothing reached Apollo');
  const rows = logRows(demo);
  assert.equal(rows.length, names.length + 1);
  for (const row of rows) {
    assert.equal(row.outcome, 'skipped');
    assert.equal(row.units, 0);
    assert.equal(row.message, REFUSAL);
    assert.equal(row.sent_json, '{}');
  }
  const clean = rename(demo, brindle, BRINDLE);
  await lookupCompany(demo.db, runtime(), marcus, clean, ['apollo']);
  assert.equal(apollo.seen.length, 1, 'a clean name still goes out');
  close();
});

test('a domain that holds a long number is refused too', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const id = rename(demo, companyId(demo, BRINDLE), BRINDLE, 'abcdefghijkl123456.com');
  await lookupCompany(demo.db, runtime(), actorOf(demo, 'marcus'), id, ['apollo']);
  assert.equal(apollo.seen.length, 0);
  assert.equal(logRows(demo)[0]?.outcome, 'skipped');
  close();
});

test('domainOf reads the host only and refuses what is not a company domain', () => {
  assert.equal(domainOf('https://www.Acme.com/path?x=1#y'), 'acme.com');
  assert.equal(domainOf('acme.com:8080/x'), 'acme.com');
  assert.equal(domainOf('ACME.com.'), 'acme.com');
  const refused = [
    'https://u.ser:pw@acme.com/x',
    'https://user@acme.com',
    '12-3456789.com',
    '123456.com',
    'acme.123',
    'acme.c',
    'acme.' + 'x'.repeat(25),
    '10.0.0.1',
    'https://[::1]/x',
    'acme.com\r\nX: y',
    'javascript:alert(1)//x.com',
    'ftp://acme.com',
    'localhost',
    '',
  ];
  for (const text of refused) {
    assert.equal(domainOf(text), null, JSON.stringify(text));
  }
});

test('out-of-range numbers are dropped, and a failing write ends the lookup as an error with the units charged', async () => {
  const wild = { annual_revenue: 1e20, estimated_num_employees: 1e12, founded_year: 0 };
  const { demo, close } = await enrichmentSetup(org(wild));
  const marcus = actorOf(demo, 'marcus');
  const id = rename(demo, companyId(demo, BRINDLE), BRINDLE, 'brindle.test');
  const [summary] = await lookupCompany(demo.db, runtime(), marcus, id, ['apollo']);
  assert.equal(summary?.outcome, 'ok');
  const fields = demo.db.prepare('SELECT field FROM company_profile_facts').all() as {
    field: string;
  }[];
  assert.ok(!fields.some((row) => /revenue|employees|founded/.test(row.field)));
  assert.equal(
    count(demo, "SELECT count(*) AS n FROM enrichment_lookups WHERE outcome = 'pending'"),
    0,
  );
  demo.db.exec(
    `CREATE TRIGGER boom BEFORE INSERT ON company_profile_facts
     BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`,
  );
  const second: EnrichmentProvider = {
    id: 'relpro',
    requires: 'a company name',
    unitsPerLookup: 1,
    sent: (query) => ({ name: query.name }),
    lookupCompany: () => Promise.resolve({ match: false, facts: [], units: 0, code: null }),
  };
  runtime().providers.relpro = { info: infoOf('relpro', true), client: second };
  const summaries = await lookupCompany(demo.db, runtime(), marcus, id, ['apollo', 'relpro']);
  assert.deepEqual(
    summaries.map((item) => [item.provider, item.outcome]),
    [
      ['apollo', 'error'],
      ['relpro', 'no_match'],
    ],
  );
  const rows = demo.db
    .prepare('SELECT outcome, units, message FROM enrichment_lookups ORDER BY rowid DESC LIMIT 2')
    .all() as LogRow[];
  assert.equal(rows[1]?.outcome, 'error');
  assert.equal(rows[1]?.units, 1, 'Apollo charged the credit');
  assert.doesNotMatch(String(rows[1]?.message), /disk trouble/);
  assert.equal(
    count(demo, "SELECT count(*) AS n FROM enrichment_lookups WHERE outcome = 'pending'"),
    0,
  );
  close();
});

test('the daily housekeeping ends only lookups that have been pending for over ten minutes', async () => {
  const { demo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  const id = companyId(demo, BRINDLE);
  const started = (key: string) =>
    runCommand(demo.db, marcus, {
      command: 'enrichment.lookupCompany',
      idempotencyKey: key,
      input: { companyId: id, providers: ['apollo'] },
    });
  started(randomUUID());
  demo.db
    .prepare('UPDATE enrichment_lookups SET started_at = ?')
    .run(new Date(Date.now() - 11 * 60_000).toISOString());
  await assert.doesNotReject(async () => {
    started(randomUUID());
  });
  abandonStaleLookups(demo.db, 10);
  const rows = demo.db
    .prepare('SELECT outcome FROM enrichment_lookups ORDER BY started_at')
    .all() as { outcome: string }[];
  assert.deepEqual(
    rows.map((row) => row.outcome),
    ['error', 'pending'],
  );
  close();
});

test('a name-only answer from elsewhere costs the unit and is not kept', async () => {
  const { demo, close } = await enrichmentSetup(org({ city: 'Elsewhere', state: 'Ohio' }));
  const id = companyId(demo, BRINDLE);
  const [summary] = await lookupCompany(demo.db, runtime(), actorOf(demo, 'marcus'), id, [
    'apollo',
  ]);
  assert.equal(summary?.outcome, 'no_match');
  assert.equal(summary?.message, 'Apollo found a company with that name elsewhere; not kept');
  const row = logRows(demo)[0];
  assert.equal(row?.units, 1);
  assert.equal(count(demo, 'SELECT count(*) AS n FROM company_profile_facts'), 0);
  const usage = demo.db.prepare('SELECT units FROM enrichment_usage').get() as { units: number };
  assert.equal(usage.units, 1);
  close();
});

test('the same form submitted twice looks up once; a second lookup while one runs is a 409', async () => {
  const { demo, apollo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  const id = companyId(demo, BRINDLE);
  const key = randomUUID();
  await Promise.all([
    lookupCompany(demo.db, runtime(), marcus, id, ['apollo'], key),
    lookupCompany(demo.db, runtime(), marcus, id, ['apollo'], key),
  ]);
  await lookupCompany(demo.db, runtime(), marcus, id, ['apollo'], key);
  assert.equal(apollo.seen.length, 1);
  assert.equal(logRows(demo).length, 1);
  close();
  const other = await enrichmentSetup();
  const second = companyId(other.demo, BRINDLE);
  const first = lookupCompany(other.demo.db, runtime(), actorOf(other.demo, 'marcus'), second, [
    'apollo',
  ]);
  const refused = lookupCompany(other.demo.db, runtime(), actorOf(other.demo, 'dana'), second, [
    'apollo',
  ]);
  assert.equal(await statusOf(() => refused), 409);
  await first;
  assert.equal(other.apollo.seen.length, 1);
  other.close();
});

test('the cap is checked and reserved with the provider’s own units a lookup', async () => {
  const { demo, close } = await enrichmentSetup();
  const marcus = actorOf(demo, 'marcus');
  let release: (value: void) => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const priced: EnrichmentProvider = {
    id: 'relpro',
    requires: 'a company name',
    unitsPerLookup: 3,
    sent: (query) => ({ name: query.name }),
    lookupCompany: async () => {
      await gate;
      return { match: false, facts: [], units: 3, code: null };
    },
  };
  runtime().providers.relpro = { info: infoOf('relpro', true, 5), client: priced };
  const id = companyId(demo, BRINDLE);
  const running = lookupCompany(demo.db, runtime(), marcus, id, ['relpro']);
  const held = demo.db.prepare('SELECT units_reserved AS n FROM enrichment_lookups').get() as {
    n: number;
  };
  assert.equal(held.n, 3);
  release();
  await running;
  const another = companyId(demo, 'Meridian Point Logistics');
  assert.equal(
    await statusOf(() => lookupCompany(demo.db, runtime(), marcus, another, ['relpro'])),
    409,
  );
  close();
});

test('retry-after as an HTTP date is honoured, capped at a day; unexpected errors log only their name', async () => {
  const dated =
    (date: Date): Behavior =>
    (_request, response) => {
      response.statusCode = 429;
      response.setHeader('retry-after', date.toUTCString());
      response.end('{}');
      return true;
    };
  const { demo, close } = await enrichmentSetup(dated(new Date(Date.now() + 120_000)));
  const marcus = actorOf(demo, 'marcus');
  await lookupCompany(demo.db, runtime(), marcus, companyId(demo, BRINDLE), ['apollo']);
  const row = demo.db
    .prepare('SELECT started_at AS s, retry_after_at AS r FROM enrichment_lookups')
    .get() as { s: string; r: string };
  const seconds = (Date.parse(row.r) - Date.parse(row.s)) / 1000;
  assert.ok(seconds > 100 && seconds < 130, String(seconds));
  close();
  const far = await enrichmentSetup(dated(new Date(Date.now() + 10 * 86_400_000)));
  const farActor = actorOf(far.demo, 'marcus');
  await lookupCompany(far.demo.db, runtime(), farActor, companyId(far.demo, BRINDLE), ['apollo']);
  const wait = far.demo.db
    .prepare('SELECT started_at AS s, retry_after_at AS r FROM enrichment_lookups')
    .get() as { s: string; r: string };
  assert.ok((Date.parse(wait.r) - Date.parse(wait.s)) / 1000 <= 86_400 + 1);
  far.close();
  const broken = await enrichmentSetup();
  runtime().providers.apollo.client = {
    id: 'apollo',
    requires: 'a company name',
    unitsPerLookup: 1,
    sent: (query) => ({ name: query.name }),
    lookupCompany: () => Promise.reject(new TypeError('key-abc123 was in the request')),
  };
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    const id = companyId(broken.demo, BRINDLE);
    await lookupCompany(broken.demo.db, runtime(), actorOf(broken.demo, 'marcus'), id, ['apollo']);
  } finally {
    console.error = original;
  }
  assert.ok(logged.length > 0);
  assert.doesNotMatch(JSON.stringify(logged), /abc123/);
  assert.match(JSON.stringify(logged), /TypeError/);
  broken.close();
});
