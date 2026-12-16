import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { configuredToday } from '../src/dates.ts';
import { addCompany, dealRow, pipelineId } from './deal-helpers.ts';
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

function makeDeal(db: DatabaseSync, name: string, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000,
    ...extra,
  });
}

const TERMS = {
  rateBasisPoints: 625,
  termMonths: 84,
  amortizationMonths: 240,
  purpose: 'Buy a delivery van',
  collateral: 'The van',
  propertyAddress: '12 Elm Street',
  nextStep: 'Collect tax returns',
  nextStepOn: '2030-01-15',
};

test('a deal stores its terms on create and update, and update can clear them', () => {
  const db = freshDatabase();
  const created = makeDeal(db, 'Terms', TERMS);
  const row = dealRow(db, created.id);
  assert.equal(row.rate_bps, 625);
  assert.equal(row.term_months, 84);
  assert.equal(row.amortization_months, 240);
  assert.equal(row.next_step_on, '2030-01-15');
  assert.equal(row.property_address, '12 Elm Street');
  const base = { id: created.id, name: 'Terms', product: 'term_loan', amountCents: 100_000 };
  const kept = run(db, BANKER, 'deal.update', { ...base, purpose: 'Changed' }, 1);
  assert.equal(dealRow(db, created.id).rate_bps, 625);
  assert.equal(dealRow(db, created.id).purpose, 'Changed');
  run(db, BANKER, 'deal.update', { ...base, rateBasisPoints: null, nextStep: '' }, kept.version);
  assert.equal(dealRow(db, created.id).rate_bps, null);
  assert.equal(dealRow(db, created.id).next_step, null);
});

test('terms are validated: rate 0 to 30 percent, months 1 to 480', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => makeDeal(db, 'A', { rateBasisPoints: 3001 })),
    400,
  );
  assert.equal(
    statusOf(() => makeDeal(db, 'B', { rateBasisPoints: -1 })),
    400,
  );
  assert.equal(
    statusOf(() => makeDeal(db, 'C', { termMonths: 0 })),
    400,
  );
  assert.equal(
    statusOf(() => makeDeal(db, 'D', { amortizationMonths: 481 })),
    400,
  );
  assert.equal(
    statusOf(() => makeDeal(db, 'E', { nextStepOn: 'soon' })),
    400,
  );
  assert.equal(
    statusOf(() => makeDeal(db, 'F', { rateBasisPoints: 3000, termMonths: 480 })),
    0,
  );
});

test('the forms post terms; the page shows them; bad values are refused', async () => {
  const harness = await start();
  try {
    const web = client(harness, BANKER);
    const form = await (await web.get('/deals/new')).text();
    assert.match(form, /Loan terms/);
    assert.match(form, /name="ratePercent"/);
    const created = await web.post('/deals', {
      companyId: addCompany(harness.db, 'Forms Co'),
      pipelineId: pipelineId(harness.db),
      product: 'term_loan',
      ratePercent: '6.5',
      termMonths: '60',
      amortizationMonths: '120',
      purpose: 'Expansion',
      nextStep: 'Call the owner',
      nextStepOn: '2020-01-01',
    });
    assert.equal(created.status, 303);
    const path = created.headers.get('location') ?? '';
    const id = path.split('/').pop() ?? '';
    assert.equal(dealRow(harness.db, id).rate_bps, 650);
    const text = await (await web.get(path)).text();
    assert.match(text, /6\.50%/);
    assert.match(text, /60 months/);
    assert.match(text, /Call the owner/);
    assert.match(text, /overdue/);
    const refused = await web.post('/deals', {
      companyId: addCompany(harness.db, 'Bad Co'),
      pipelineId: pipelineId(harness.db),
      product: 'term_loan',
      ratePercent: '45',
    });
    assert.equal(refused.status, 400);
    assert.equal((await client(harness, ANALYST).post('/deals', {})).status, 403);
  } finally {
    harness.server.close();
  }
});

test('the list shows terms columns on request and the CSV always has them', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Listed', TERMS);
    const web = client(harness, ANALYST);
    const plain = await (await web.get('/deals')).text();
    assert.doesNotMatch(plain, /<th[^>]*>Next step/);
    const withTerms = await (await web.get('/deals?terms=1')).text();
    assert.match(withTerms, /Next step on/);
    assert.match(withTerms, /6\.25%/);
    assert.match(withTerms, /84 mo/);
    const csv = await (await web.get('/deals.csv')).text();
    assert.match(csv, /Rate \(%\),Term \(months\),Amortization \(months\),Purpose,Collateral/);
    assert.match(csv, /6\.25,84,240,Buy a delivery van,The van,12 Elm Street,Collect tax returns/);
  } finally {
    harness.server.close();
  }
});

test('the board card shows the next step, overdue in the warning style', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Late', { nextStep: 'Chase the appraisal', nextStepOn: '2020-02-02' });
    makeDeal(harness.db, 'Later', { nextStep: 'Sign the note', nextStepOn: '2099-02-02' });
    const text = await (await client(harness, BANKER).get('/boards/commercial')).text();
    assert.match(text, /Chase the appraisal/);
    assert.match(text, /Sign the note/);
    assert.equal(text.match(/board-next-step overdue/g)?.length, 1);
    assert.match(text, /title="Next: Chase the appraisal, [^"]*\(overdue\)"/);
    assert.ok(configuredToday() < '2099-02-02');
  } finally {
    harness.server.close();
  }
});

test('booking a loan prefills the rate and collateral and shows the deal terms', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Booked', TERMS);
    run(harness.db, BANKER, 'deal.win', { id: deal.id, closedAmountCents: 90_000 }, 1);
    const text = await (await client(harness, BANKER).get(`/loans/new?dealId=${deal.id}`)).text();
    assert.match(text, /name="ratePercent"[^>]*value="6\.25"/);
    assert.match(text, /name="collateral"[^>]*value="The van"/);
    assert.match(text, /240 months/);
    assert.match(text, /Buy a delivery van/);
  } finally {
    harness.server.close();
  }
});

function productField(db: DatabaseSync, products: string[]) {
  return run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Appraised value',
    kind: 'text',
    products,
  });
}

test('a field limited to products shows only for them and keeps its values', async () => {
  const harness = await start();
  try {
    const field = productField(harness.db, ['commercial_real_estate']);
    assert.equal(
      statusOf(() =>
        run(harness.db, ADMIN, 'customField.create', {
          object: 'loan',
          label: 'Limited',
          kind: 'text',
          products: ['term_loan'],
        }),
      ),
      400,
    );
    assert.equal(
      statusOf(() =>
        run(harness.db, BANKER, 'customField.create', { object: 'deal', label: 'X', kind: 'text' }),
      ),
      403,
    );
    const deal = makeDeal(harness.db, 'Building', { product: 'commercial_real_estate' });
    run(harness.db, BANKER, 'customValue.set', {
      fieldId: field.id,
      recordId: deal.id,
      value: '$1.2M',
    });
    const web = client(harness, BANKER);
    assert.match(await (await web.get(`/deals/${deal.id}`)).text(), /<dt>Appraised value/);
    const loan = makeDeal(harness.db, 'Van');
    assert.doesNotMatch(await (await web.get(`/deals/${loan.id}`)).text(), /<dt>Appraised value/);
    const base = { name: 'Building', product: 'term_loan', amountDollars: '1000.00' };
    await web.post(`/deals/${deal.id}/update`, { ...base, expectedVersion: '1' });
    const stored = harness.db
      .prepare('SELECT value FROM custom_values WHERE record_id = ?')
      .get(deal.id) as { value: string };
    assert.equal(stored.value, '$1.2M');
    assert.doesNotMatch(await (await web.get(`/deals/${deal.id}`)).text(), /<dt>Appraised value/);
    const newForm = await (await web.get('/deals/new')).text();
    assert.match(newForm, /Appraised value \(Owner-occupied commercial real estate only\)/);
    const admin = await (await client(harness, ADMIN).get('/admin/custom-fields')).text();
    assert.match(admin, /Products: Owner-occupied commercial real estate/);
  } finally {
    harness.server.close();
  }
});

test('a limited field is not saved or required for another product on create', () => {
  const db = freshDatabase();
  const field = productField(db, ['commercial_real_estate']);
  run(
    db,
    ADMIN,
    'customField.relabel',
    { id: field.id, label: 'Appraised value', required: true },
    1,
  );
  const create = (product: string, value: string) =>
    run(db, BANKER, 'deal.create', {
      companyId: addCompany(db, `${product} Co`),
      pipelineId: pipelineId(db),
      product,
      custom: [{ fieldId: field.id, value }],
    });
  const term = create('term_loan', '');
  assert.equal(db.prepare('SELECT count(*) AS n FROM custom_values').get()?.n, 0);
  assert.ok(term.id);
  assert.equal(
    statusOf(() => create('commercial_real_estate', '')),
    400,
  );
  create('commercial_real_estate', '$2M');
  assert.equal(db.prepare('SELECT count(*) AS n FROM custom_values').get()?.n, 1);
});
