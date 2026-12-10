import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { missingFieldSections } from '../src/reports/missing-fields.ts';
import { reportFilters } from '../src/reports/filters.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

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

function addDeal(db: DatabaseSync, actor: Actor, custom?: unknown) {
  return run(db, actor, 'deal.create', {
    companyId: addCompany(db, `Co ${Math.random()}`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    custom,
  });
}

test('a create with custom values saves them with the record and enforces required fields', () => {
  const db = freshDatabase();
  const state = addField(db, 'deal', 'Region', 'text', { required: true });
  const size = addField(db, 'deal', 'Fee', 'money');
  assert.equal(
    statusOf(() => addDeal(db, BANKER, [{ fieldId: state, value: '' }])),
    400,
  );
  assert.equal(
    statusOf(() => addDeal(db, BANKER, [{ fieldId: size, value: '1250' }])),
    400,
  );
  assert.equal((db.prepare('SELECT count(*) AS n FROM deals').get() as { n: number }).n, 0);
  const deal = addDeal(db, BANKER, [
    { fieldId: state, value: 'North' },
    { fieldId: size, value: '125000' },
  ]);
  const held = db
    .prepare('SELECT field_id, value FROM custom_values WHERE record_id = ?')
    .all(deal.id) as { field_id: string; value: string }[];
  assert.equal(held.find((row) => row.field_id === state)?.value, 'North');
  assert.equal(held.find((row) => row.field_id === size)?.value, '125000');
  const audits = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_id = ? AND command = 'deal.create'")
    .get(deal.id) as { n: number };
  assert.equal(audits.n, 2);
  assert.equal(
    statusOf(() => addDeal(db, ANALYST, [])),
    403,
  );
  assert.equal(
    statusOf(() => addDeal(db, BANKER)),
    0,
  );
});

test('company and contact creates take custom values too', () => {
  const db = freshDatabase();
  const company = addField(db, 'company', 'Tier', 'text', { required: true });
  const made = run(db, BANKER, 'company.create', {
    legalName: 'Tiered LLC',
    custom: [{ fieldId: company, value: 'Gold' }],
  });
  assert.equal(
    (
      db.prepare('SELECT value FROM custom_values WHERE record_id = ?').get(made.id) as {
        value: string;
      }
    ).value,
    'Gold',
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'company.create', { legalName: 'Bare LLC', custom: [] })),
    400,
  );
  const contact = addField(db, 'contact', 'Nickname', 'text');
  run(db, BANKER, 'contact.create', {
    lastName: 'Baker',
    custom: [{ fieldId: contact, value: 'Bake' }],
  });
  assert.equal(
    (
      db.prepare('SELECT count(*) AS n FROM custom_values WHERE field_id = ?').get(contact) as {
        n: number;
      }
    ).n,
    1,
  );
});

test('new-record forms show the fields and a missing required value is a plain 400', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const field = addField(db, 'deal', 'Region', 'text', { required: true });
    addField(db, 'contact', 'Nickname', 'text');
    addField(db, 'company', 'Tier', 'text');
    addField(db, 'loan', 'Collateral note', 'text');
    const banker = client(harness, BANKER);
    for (const [path, label] of [
      ['/deals/new', 'Region'],
      ['/contacts/new', 'Nickname'],
      ['/companies/new', 'Tier'],
      ['/loans/new', 'Collateral note'],
    ]) {
      assert.match(await (await banker.get(path ?? '')).text(), new RegExp(label ?? ''));
    }
    const company = addCompany(db);
    const base = { companyId: company, pipelineId: pipelineId(db), product: 'term_loan' };
    const refused = await banker.post('/deals', base);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /Region: required/);
    const ok = await banker.post('/deals', { ...base, [`cf_${field}`]: 'North' });
    assert.equal(ok.status, 303);
  } finally {
    harness.server.close();
  }
});

test('list filters by choice option, text and range; columns show; a crafted id is refused', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const flags = { filterable: true, showInList: true };
    const kind = addField(db, 'deal', 'Segment', 'choice', flags);
    run(db, ADMIN, 'choice.add', { list: 'custom:deal:segment', label: 'Retail' });
    run(db, ADMIN, 'choice.add', { list: 'custom:deal:segment', label: 'Farm' });
    const fee = addField(db, 'deal', 'Fee', 'money', { filterable: true });
    const hidden = addField(db, 'deal', 'Internal', 'text');
    const note = addField(db, 'deal', 'Note', 'text', { filterable: true });
    const first = addDeal(db, BANKER, [
      { fieldId: kind, value: 'retail' },
      { fieldId: fee, value: '50000' },
      { fieldId: note, value: 'Needs Appraisal' },
    ]);
    const second = addDeal(db, BANKER, [
      { fieldId: kind, value: 'farm' },
      { fieldId: fee, value: '500000' },
    ]);
    const banker = client(harness, BANKER);
    const all = await (await banker.get('/deals')).text();
    assert.match(all, /<th[^>]*>Segment/);
    assert.match(all, /Retail/);
    assert.doesNotMatch(all, /Internal/);
    const byChoice = await (await banker.get(`/deals?cf_${kind}=farm`)).text();
    assert.match(byChoice, new RegExp(second.id));
    assert.doesNotMatch(byChoice, new RegExp(first.id));
    const byRange = await (await banker.get(`/deals?cf_${fee}_min=1000&cf_${fee}_max=6000`)).text();
    assert.match(byRange, new RegExp(second.id));
    assert.doesNotMatch(byRange, new RegExp(first.id));
    const byText = await (await banker.get(`/deals?cf_${note}=appraisal`)).text();
    assert.match(byText, new RegExp(first.id));
    assert.doesNotMatch(byText, new RegExp(second.id));
    assert.match(all, new RegExp(`name="cf_${kind}"`));
    for (const crafted of [`cf_x'%20OR%201=1--`, 'cf_not-a-uuid_min']) {
      assert.equal((await banker.get(`/deals?${crafted}=1`)).status, 400);
    }
    // Stale links: a field that is not filterable, of another record type, or archived is ignored.
    assert.equal((await banker.get(`/deals?cf_${hidden}=1`)).status, 200);
    assert.equal((await banker.get(`/contacts?cf_${kind}=farm`)).status, 200);
    const stale = await (await banker.get(`/deals?cf_${hidden}=zzz`)).text();
    assert.match(stale, new RegExp(first.id));
    run(db, ADMIN, 'customField.archive', { id: note }, 1);
    const archived = await (await banker.get(`/deals?cf_${note}=nomatch`)).text();
    assert.match(archived, new RegExp(first.id));
  } finally {
    harness.server.close();
  }
});

test('only filterable and listed fields change the contact, company and loan lists', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const flags = { filterable: true, showInList: true };
    const contact = addField(db, 'contact', 'Nickname', 'text', flags);
    const company = addField(db, 'company', 'Tier', 'text', flags);
    const loan = addField(db, 'loan', 'Pledge', 'text', flags);
    run(db, BANKER, 'contact.create', {
      lastName: 'Baker',
      custom: [{ fieldId: contact, value: 'Bake' }],
    });
    run(db, BANKER, 'company.create', {
      legalName: 'Tiered LLC',
      custom: [{ fieldId: company, value: 'Gold' }],
    });
    run(db, BANKER, 'loan.create', {
      borrowerCompanyId: addCompany(db),
      product: 'term_loan',
      originalAmountCents: 1_000_000,
      loanNumber: 'L-1',
      rateBasisPoints: 650,
      rateType: 'fixed',
      paymentFrequency: 'monthly',
      status: 'booked',
      custom: [{ fieldId: loan, value: 'Truck' }],
    });
    const banker = client(harness, BANKER);
    assert.match(await (await banker.get('/contacts')).text(), /Bake/);
    assert.match(
      await (await banker.get(`/contacts?cf_${contact}=zzz`)).text(),
      /No contacts match/,
    );
    assert.match(await (await banker.get('/companies')).text(), /Gold/);
    assert.match(await (await banker.get(`/companies?cf_${company}=gol`)).text(), /Tiered LLC/);
    assert.match(await (await banker.get('/loans')).text(), /Truck/);
    assert.match(await (await banker.get(`/loans?cf_${loan}=zzz`)).text(), /No loans match/);
  } finally {
    harness.server.close();
  }
});

test('the missing-fields report lists open records by owner; bankers see only their own', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const field = addField(db, 'deal', 'Region', 'text', { required: true });
    addDeal(db, BANKER);
    addDeal(db, OTHER_BANKER);
    addDeal(db, MANAGER, [{ fieldId: field, value: 'East' }]);
    const rowsFor = (actor: Actor) => {
      const today = '2026-12-10';
      const context = {
        db,
        actor,
        today,
        params: new URLSearchParams(),
        filters: reportFilters(new URLSearchParams(), today, actor.id),
      };
      return missingFieldSections(context).find((section) => section.slug === 'deals')?.rows ?? [];
    };
    assert.equal(rowsFor(BANKER).length, 1);
    assert.equal(rowsFor(OTHER_BANKER).length, 1);
    assert.equal(rowsFor(MANAGER).length, 2);
    assert.equal(rowsFor(ADMIN).length, 2);
    assert.equal(rowsFor(ANALYST).length, 2);
    const page = await (await client(harness, MANAGER).get('/reports/missing-fields')).text();
    assert.match(page, /Missing required fields/);
    assert.match(page, /Region/);
    assert.match(page, /Test Banker/);
    const csv = await client(harness, BANKER).get('/reports/missing-fields.csv?section=deals');
    assert.equal(csv.status, 200);
  } finally {
    harness.server.close();
  }
});

test('the list flags are admin-only and editable', () => {
  const db = freshDatabase();
  const id = addField(db, 'deal', 'Segment', 'text');
  assert.equal(
    statusOf(() =>
      run(db, MANAGER, 'customField.relabel', { id, label: 'Segment', filterable: true }, 1),
    ),
    403,
  );
  run(
    db,
    ADMIN,
    'customField.relabel',
    { id, label: 'Segment', filterable: true, showInList: true },
    1,
  );
  const row = db.prepare('SELECT filterable, show_in_list FROM custom_fields WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { filterable: 1, show_in_list: 1 });
});
