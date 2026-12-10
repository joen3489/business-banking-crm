import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import {
  companyLoansPanel,
  contactLoansPanel,
  dealLoansPanel,
} from '../src/http/pages/loan-panels.ts';
import { createApp } from '../src/http/app.ts';
import { ANALYST, BANKER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';
import { addCompany, addContact, addDeal } from './loan-fixtures.ts';

type Fixture = ReturnType<typeof seed>;

function seed() {
  const db = freshDatabase();
  const today = configuredToday();
  const acme = addCompany(db, 'Acme Fabrication');
  const birch = addCompany(db, 'Birch Bakery');
  const contact = addContact(db, 'Pat Owner');
  const make = (companyId: string, number: string, change: Record<string, unknown>) =>
    run(db, BANKER, 'loan.create', {
      borrowerCompanyId: companyId,
      product: 'term_loan',
      originalAmountCents: 10_000_000,
      loanNumber: number,
      status: 'booked',
      ...change,
    });
  const soon = make(acme, 'SOON-1', { maturityOn: addDays(today, 20) });
  const later = make(birch, 'LATER-2', {
    maturityOn: addDays(today, 400),
    officerId: OTHER_BANKER.id,
  });
  const pending = make(acme, 'PEND-3', { status: 'pending', product: 'equipment' });
  const gone = make(birch, 'GONE-4', {});
  run(db, BANKER, 'loan.close', { id: gone.id, status: 'paid_off', closedOn: today }, 1);
  run(db, BANKER, 'loanGuarantor.add', {
    loanId: soon.id,
    contactId: contact,
    guarantee: 'unlimited',
  });
  run(
    db,
    BANKER,
    'loan.updateBalance',
    { id: soon.id, currentBalanceCents: 9_000_000, balanceAsOf: today },
    1,
  );
  const won = addDeal(db, acme, true);
  const open = addDeal(db, acme, false);
  return { db, acme, contact, soon, later, pending, won, open };
}

async function get(fixture: Fixture, actor: Actor, path: string) {
  const token = createSession(fixture.db, actor.id);
  const server: Server = createApp(fixture.db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return {
      status: response.status,
      body: (await response.text()).replace(/<datalist[\s\S]*?<\/datalist>/, ''),
      type: response.headers.get('content-type'),
    };
  } finally {
    server.close();
  }
}

test('the loans list defaults to active loans and totals the balance, else original', async () => {
  const fixture = seed();
  const { status, body } = await get(fixture, BANKER, '/loans?officer=');
  assert.equal(status, 200);
  assert.match(body, /SOON-1/);
  assert.match(body, /PEND-3/);
  assert.match(body, /LATER-2/);
  assert.doesNotMatch(body, /GONE-4/);
  assert.match(body, /\$290,000/);
});

test('loan list filters: status, product, officer, mine and maturity window', async () => {
  const fixture = seed();
  const ids = async (query: string, actor: Actor = BANKER) => {
    const { body } = await get(
      fixture,
      actor,
      `/loans${query}${query.includes('officer') ? '' : `${query ? '&' : '?'}officer=`}`,
    );
    return ['SOON-1', 'LATER-2', 'PEND-3', 'GONE-4'].filter((number) => body.includes(number));
  };
  assert.deepEqual(await ids('?status=paid_off'), ['GONE-4']);
  assert.deepEqual(await ids('?status=all'), ['SOON-1', 'LATER-2', 'PEND-3', 'GONE-4']);
  assert.deepEqual(await ids('?status=pending'), ['PEND-3']);
  assert.deepEqual(await ids('?product=equipment'), ['PEND-3']);
  assert.deepEqual(await ids('?officer=mine', OTHER_BANKER), ['LATER-2']);
  assert.deepEqual(await ids('?officer=mine'), ['SOON-1', 'PEND-3']);
  assert.deepEqual(await ids('?maturingWithin=30'), ['SOON-1']);
});

test('loans.csv downloads the filtered list', async () => {
  const fixture = seed();
  const { status, body, type } = await get(fixture, ANALYST, '/loans.csv?status=pending');
  assert.equal(status, 200);
  assert.match(type ?? '', /text\/csv/);
  assert.match(body, /PEND-3/);
  assert.doesNotMatch(body, /SOON-1/);
});

test('the loan page shows the summary, guarantors, forms and panels; analysts get no forms', async () => {
  const fixture = seed();
  const banker = await get(fixture, BANKER, `/loans/${fixture.soon.id}`);
  assert.equal(banker.status, 200);
  assert.match(banker.body, /Pat Owner/);
  assert.match(banker.body, /Unlimited/);
  assert.match(banker.body, /Update balance/);
  assert.match(banker.body, /Close loan/);
  const analyst = await get(fixture, ANALYST, `/loans/${fixture.soon.id}`);
  assert.equal(analyst.status, 200);
  assert.doesNotMatch(analyst.body, /Update balance|Close loan|Add guarantor/);
  assert.equal((await get(fixture, BANKER, '/loans/missing')).status, 404);
});

test('new loan pages: plain form, booking form for a won deal, notice for an open one', async () => {
  const fixture = seed();
  const plain = await get(fixture, BANKER, `/loans/new?companyId=${fixture.acme}`);
  assert.match(plain.body, /Create loan/);
  assert.match(plain.body, /name="borrowerCompanyId"[^>]*value="Acme Fabrication"/s);
  const book = await get(fixture, BANKER, `/loans/new?dealId=${fixture.won}`);
  assert.match(book.body, /Book loan/);
  assert.match(book.body, new RegExp(`/loans/book/${fixture.won}`));
  const open = await get(fixture, BANKER, `/loans/new?dealId=${fixture.open}`);
  assert.match(open.body, /not won yet/);
  assert.equal((await get(fixture, ANALYST, '/loans/new')).status, 403);
});

test('the key dates page filters by window, kind and mine', async () => {
  const fixture = seed();
  const page = await get(fixture, BANKER, '/key-dates');
  assert.equal(page.status, 200);
  assert.match(page.body, /Acme Fabrication/);
  assert.doesNotMatch(page.body, /Birch Bakery/);
  const narrow = await get(fixture, BANKER, '/key-dates?days=30&kind=review');
  assert.doesNotMatch(narrow.body, /Acme Fabrication/);
  const mine = await get(fixture, OTHER_BANKER, '/key-dates?owner=mine&days=180');
  assert.doesNotMatch(mine.body, /Acme Fabrication/);
});

test('Today lists only my key dates', async () => {
  const fixture = seed();
  const today = await get(fixture, BANKER, '/');
  assert.match(today.body, /Key dates/);
  assert.match(today.body, /Acme Fabrication/);
  const otherToday = await get(fixture, OTHER_BANKER, '/');
  assert.doesNotMatch(otherToday.body, /Acme Fabrication/);
});

test('loan panels list the borrower, deal and guarantor loans', () => {
  const fixture = seed();
  const { db } = fixture;
  const company = companyLoansPanel(db, BANKER, fixture.acme).toString();
  assert.match(company, /SOON-1/);
  assert.match(company, /Add a loan/);
  const wonPanel = dealLoansPanel(db, BANKER, fixture.won).toString();
  assert.match(wonPanel, /Book a loan/);
  assert.equal(dealLoansPanel(db, BANKER, fixture.open), '');
  assert.doesNotMatch(dealLoansPanel(db, ANALYST, fixture.won).toString(), /Book a loan/);
  const guaranteed = contactLoansPanel(db, BANKER, fixture.contact).toString();
  assert.match(guaranteed, /SOON-1/);
  assert.equal(contactLoansPanel(db, BANKER, 'nobody'), '');
});
