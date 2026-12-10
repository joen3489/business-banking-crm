import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { createApp } from '../src/http/app.ts';
import { resolveObject } from '../src/reports/builder-custom.ts';
import { reportFilters } from '../src/reports/filters.ts';
import { missingFieldSections } from '../src/reports/missing-fields.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, freshDatabase, run, statusOf } from './helpers.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function client(harness: Harness, actor: Actor) {
  const token = createSession(harness.db, actor.id);
  const csrf = findSession(harness.db, token)?.csrfToken ?? '';
  const headers = { cookie: `crm_session=${token}` };
  return {
    get: (path: string) => fetch(`${harness.base}${path}`, { headers, redirect: 'manual' }),
    post: (path: string, fields: Record<string, string>) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
  };
}

function addField(db: DatabaseSync, object: string, label: string, kind: string, flags = {}) {
  return run(db, ADMIN, 'customField.create', { object, label, kind, ...flags }).id;
}

function addSource(db: DatabaseSync, name: string, custom?: unknown) {
  return run(db, BANKER, 'referralSource.create', { kind: 'cpa', name, custom });
}

function valueOf(db: DatabaseSync, fieldId: string, recordId: string): string | undefined {
  const row = db
    .prepare('SELECT value FROM custom_values WHERE field_id = ? AND record_id = ?')
    .get(fieldId, recordId) as { value: string } | undefined;
  return row?.value;
}

test('referral source custom field lifecycle: define, create, edit, archive', () => {
  const db = freshDatabase();
  const tier = addField(db, 'referral_source', 'Tier', 'text');
  const source = addSource(db, 'Baker CPA', [{ fieldId: tier, value: 'Gold' }]);
  assert.equal(valueOf(db, tier, source.id), 'Gold');
  run(db, BANKER, 'customValue.setMany', {
    object: 'referral_source',
    recordId: source.id,
    values: [{ fieldId: tier, value: 'Silver', version: 1 }],
  });
  assert.equal(valueOf(db, tier, source.id), 'Silver');
  run(db, ADMIN, 'customField.archive', { id: tier }, 1);
  assert.equal(valueOf(db, tier, source.id), 'Silver');
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'customField.create', {
        object: 'referral_source',
        label: 'X',
        kind: 'text',
      }),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'customValue.set', {
        recordId: source.id,
        fieldId: tier,
        value: 'x',
      }),
    ),
    403,
  );
});

test('a required referral source field is enforced on create and found by the report', () => {
  const db = freshDatabase();
  const region = addField(db, 'referral_source', 'Region', 'text', { required: true });
  assert.equal(
    statusOf(() => addSource(db, 'Bare', [{ fieldId: region, value: '' }])),
    400,
  );
  const bare = addSource(db, 'No custom input');
  addSource(db, 'Filled', [{ fieldId: region, value: 'North' }]);
  const today = '2026-12-10';
  const context = {
    db,
    actor: ADMIN,
    today,
    params: new URLSearchParams(),
    filters: reportFilters(new URLSearchParams(), today, ADMIN.id),
  };
  const section = missingFieldSections(context).find((one) => one.slug === 'referral_sources');
  const names = section?.rows.map((row) => (row[0] as { text: string }).text);
  assert.ok(names?.includes('No custom input'));
  assert.ok(!names?.includes('Filled'));
  assert.ok(bare.id);
});

test('the report builder offers referral source custom fields', () => {
  const db = freshDatabase();
  const tier = addField(db, 'referral_source', 'Tier', 'text');
  const object = resolveObject(db, 'referral_sources');
  assert.ok(object?.fields.some((field) => field.key === `custom:${tier}`));
});

test('referral list filters, columns, new form and crafted ids', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const tier = addField(db, 'referral_source', 'Tier', 'text', {
      filterable: true,
      showInList: true,
    });
    const dealField = addField(db, 'deal', 'Deal note', 'text', { filterable: true });
    addSource(db, 'Alpha CPA', [{ fieldId: tier, value: 'Gold' }]);
    addSource(db, 'Beta Attorney', [{ fieldId: tier, value: 'Bronze' }]);
    const banker = client(harness, BANKER);
    const list = await (await banker.get('/referral-sources')).text();
    assert.match(list, /Tier/);
    assert.match(list, /Gold/);
    const filtered = await (await banker.get(`/referral-sources?cf_${tier}=gold`)).text();
    assert.match(filtered, /Alpha CPA/);
    assert.doesNotMatch(filtered, /Beta Attorney/);
    // A field of another record type is ignored, as for a stale bookmark; a non-UUID id is refused.
    assert.equal((await banker.get(`/referral-sources?cf_${dealField}=x`)).status, 200);
    assert.equal((await banker.get('/referral-sources?cf_nope=x')).status, 400);
    const form = await (await banker.get('/referral-sources/new')).text();
    assert.match(form, /Tier/);
    const made = await banker.post('/referral-sources', {
      kind: 'cpa',
      name: 'Gamma',
      [`cf_${tier}`]: 'Platinum',
    });
    assert.equal(made.status, 303);
    const page = await (await banker.get(made.headers.get('location') ?? '')).text();
    assert.match(page, /More details/);
    assert.match(page, /Platinum/);
    const csv = await (await banker.get(`/referral-sources.csv?cf_${tier}=gold`)).text();
    assert.match(csv.split('\n')[0] ?? '', /Tier\r?$/);
    assert.match(csv, /Alpha CPA.*Gold/);
    assert.doesNotMatch(csv, /Beta Attorney/);
  } finally {
    harness.server.close();
  }
});

test('deal and loan CSV exports carry the show-in-list custom columns', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const dealFee = addField(db, 'deal', 'Fee', 'money', { showInList: true });
    const loanNote = addField(db, 'loan', 'Loan note', 'text', { showInList: true });
    const hidden = addField(db, 'deal', 'Hidden', 'text');
    const company = addCompany(db, 'Csv Co');
    const deal = run(db, BANKER, 'deal.create', {
      companyId: company,
      pipelineId: pipelineId(db),
      product: 'term_loan',
      custom: [
        { fieldId: dealFee, value: '125000' },
        { fieldId: hidden, value: 'secret' },
      ],
    });
    assert.ok(deal.id);
    const loan = run(db, BANKER, 'loan.create', {
      borrowerCompanyId: company,
      product: 'term_loan',
      originalAmountCents: 100000,
      loanNumber: 'L-9',
      rateBasisPoints: 650,
      rateType: 'fixed',
      paymentFrequency: 'monthly',
      status: 'booked',
    });
    run(db, BANKER, 'customValue.set', {
      recordId: loan.id,
      fieldId: loanNote,
      value: 'Watch list',
    });
    const banker = client(harness, BANKER);
    const deals = await (await banker.get('/deals.csv')).text();
    assert.match(deals.split('\n')[0] ?? '', /Fee\r?$/);
    assert.match(deals, /1250\.00|\$1,250\.00/);
    assert.doesNotMatch(deals, /Hidden|secret/);
    const loans = await (await banker.get('/loans.csv')).text();
    assert.match(loans.split('\n')[0] ?? '', /Loan note\r?$/);
    assert.match(loans, /Watch list/);
  } finally {
    harness.server.close();
  }
});

function schemaOf(db: DatabaseSync): string {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'custom_fields'").get() as {
    sql: string;
  };
  return row.sql
    .replace('"custom_fields"', 'custom_fields')
    .replace(/CHECK \(\s*object IN \([^)]*\)\s*\)/, 'CHECK (object)')
    .replace(/\s+/g, ' ');
}

test('the referral custom fields migration keeps rows and every other constraint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  try {
    const source = join(import.meta.dirname, '../src/db/migrations');
    const files = readdirSync(source).sort();
    const target = files.findIndex((file) => file.endsWith('_custom_fields_referrals.sql'));
    for (const file of files.slice(0, target)) {
      cpSync(join(source, file), join(dir, file));
    }
    const db = openDatabase(':memory:');
    migrate(db, dir);
    const before = schemaOf(db);
    db.exec(`INSERT INTO custom_fields (id, object, key, label, kind, position, created_at, updated_at, filterable)
      VALUES ('f1', 'deal', 'k', 'K', 'text', 0, 't', 't', 1)`);
    db.exec(
      "INSERT INTO custom_values (object, record_id, field_id, value, updated_at) VALUES ('deal', 'r1', 'f1', 'v', 't')",
    );
    cpSync(join(source, files[target] ?? ''), join(dir, files[target] ?? ''));
    assert.equal(migrate(db, dir), 1);
    assert.equal(schemaOf(db), before);
    const kept = db.prepare('SELECT filterable FROM custom_fields WHERE id = ?').get('f1') as {
      filterable: number;
    };
    assert.equal(kept.filterable, 1);
    assert.equal(
      (db.prepare('SELECT count(*) AS n FROM custom_values').get() as { n: number }).n,
      1,
    );
    db.exec(`INSERT INTO custom_fields (id, object, key, label, kind, position, created_at, updated_at)
      VALUES ('f2', 'referral_source', 'k', 'K', 'text', 0, 't', 't')`);
    assert.throws(() =>
      db.exec(`INSERT INTO custom_fields (id, object, key, label, kind, position, created_at, updated_at)
        VALUES ('f3', 'nonsense', 'k', 'K', 'text', 0, 't', 't')`),
    );
    assert.throws(
      () => db.exec("INSERT INTO custom_values VALUES ('deal', 'r', 'missing', 'v', 't', 1)"),
      /FOREIGN KEY/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
