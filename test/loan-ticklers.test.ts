import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { nextDueAfter } from '../src/commands/loan-ticklers.ts';
import { buildDigest } from '../src/digest/content.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays, listKeyDates } from '../src/domain/key-dates.ts';
import { keyDatesPage, keyDateQuery } from '../src/http/pages/key-dates.ts';
import { ANALYST, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { addCompany } from './loan-fixtures.ts';
import { csvLines, reader, start } from './reports-harness.ts';

const TODAY = '2026-12-16';

function seed() {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme Fabrication', BANKER.id);
  const loan = run(db, BANKER, 'loan.create', {
    borrowerCompanyId: company,
    product: 'term_loan',
    originalAmountCents: 500_000,
    loanNumber: 'TK-1',
    status: 'booked',
  });
  return { db, loanId: loan.id };
}

const annual = {
  kind: 'annual_financials',
  frequency: 'annual',
  nextDueOn: '2027-03-31',
  note: 'CPA-reviewed',
};

test('a tickler shows in key dates, rolls a year on when received, and is audited', () => {
  const { db, loanId } = seed();
  const tickler = run(db, BANKER, 'loanTickler.add', { loanId, ...annual });
  const overdue = run(db, BANKER, 'loanTickler.add', {
    loanId,
    kind: 'insurance',
    frequency: 'once',
    nextDueOn: '2026-12-01',
  });
  const dates = listKeyDates(db, { sight: SYSTEM_SIGHT, today: TODAY, days: 180, kind: 'tickler' });
  assert.deepEqual(
    dates.map((date) => `${date.on} ${date.detail}`),
    [
      '2026-12-01 Loan TK-1: Insurance certificate',
      '2027-03-31 Loan TK-1: Annual financial statements',
    ],
  );
  const page = keyDatesPage(
    db,
    BANKER,
    TODAY,
    keyDateQuery(new URLSearchParams('days=180&kind=tickler')),
  );
  assert.match(page.toString(), /Tickler[\s\S]*Loan TK-1: Annual financial statements/);

  run(db, BANKER, 'loanTickler.receive', { id: tickler.id, receivedOn: '2027-03-20' }, 1);
  const row = db
    .prepare('SELECT next_due_on, last_received_on FROM loan_ticklers WHERE id = ?')
    .get(tickler.id);
  assert.deepEqual({ ...row }, { next_due_on: '2028-03-31', last_received_on: '2027-03-20' });
  const audit = db
    .prepare("SELECT before_json, after_json FROM audit_log WHERE command = 'loanTickler.receive'")
    .get() as { before_json: string; after_json: string };
  assert.match(audit.before_json, /2027-03-31/);
  assert.match(audit.after_json, /2028-03-31/);

  run(db, BANKER, 'loanTickler.receive', { id: overdue.id, receivedOn: TODAY }, 1);
  const done = { id: overdue.id, receivedOn: TODAY };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loanTickler.receive', done, 2)),
    409,
  );
});

test('next due dates roll by frequency; a one-time tickler ends', () => {
  assert.equal(nextDueAfter('monthly', '2027-01-31'), '2027-02-28');
  assert.equal(nextDueAfter('quarterly', '2027-03-31'), '2027-06-30');
  assert.equal(nextDueAfter('annual', '2028-02-29'), '2029-02-28');
  assert.equal(nextDueAfter('once', '2027-03-31'), null);
});

test('ticklers: writers only, an unknown kind refused, closed loans refuse changes', () => {
  const { db, loanId } = seed();
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loanTickler.add', { loanId, ...annual })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loanTickler.add', { loanId, ...annual, kind: 'covenant' })),
    400,
  );
  const tickler = run(db, BANKER, 'loanTickler.add', { loanId, ...annual });
  const change = { id: tickler.id, ...annual, kind: 'rent_roll', frequency: 'quarterly' };
  assert.equal(run(db, BANKER, 'loanTickler.update', change, 1).version, 2);
  run(db, BANKER, 'loan.close', { id: loanId, status: 'paid_off', closedOn: TODAY }, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'loanTickler.add', { loanId, ...annual })),
    409,
  );
  assert.equal(listKeyDates(db, { sight: SYSTEM_SIGHT, today: TODAY, days: 180 }).length, 0);
  run(db, BANKER, 'loanTickler.remove', { id: tickler.id }, 2);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'loanTickler.remove', { id: tickler.id }, 2)),
    404,
  );
});

test('the loan page adds and receives ticklers, and Maturities counts them', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const today = configuredToday();
    const company = addCompany(db, 'Harbor Freight Lines', BANKER.id);
    const loan = run(db, BANKER, 'loan.create', {
      borrowerCompanyId: company,
      product: 'term_loan',
      originalAmountCents: 100_000,
      loanNumber: 'TK-9',
      status: 'booked',
      officerId: BANKER.id,
    });
    run(db, BANKER, 'loanTickler.add', {
      loanId: loan.id,
      kind: 'rent_roll',
      frequency: 'quarterly',
      nextDueOn: addDays(today, 20),
    });
    const get = reader(harness, BANKER);
    const page = (await get(`/loans/${loan.id}`)).text;
    assert.match(page, /id="sec-ticklers"|Ticklers/);
    assert.match(page, /Rent roll/);
    assert.match(page, /Mark received/);
    const counts = csvLines((await get('/reports/maturities.csv?section=ticklers')).text);
    assert.deepEqual(counts[1], ['Test Banker', '', '0', '1', '0', '0', '0']);
    const detail = (await get('/reports/maturities.csv?section=loans')).text;
    assert.match(detail, /Tickler: Rent roll/);
  } finally {
    harness.server.close();
  }
});

test('the plain new-loan form requires a borrower company; the command still allows none', async () => {
  const db = freshDatabase();
  const client = await startClient(db);
  try {
    const fields = { product: 'term_loan', originalAmountDollars: '1000', status: 'booked' };
    const refused = await client.post(BANKER, '/loans', fields);
    assert.equal(refused.status, 400);
    assert.match(refused.text, /Choose the borrower company/);
    assert.equal(count(db, 'loans'), 0);
    const borrowerCompanyId = addCompany(db, 'Named Borrower Co');
    const saved = await client.post(BANKER, '/loans', { ...fields, borrowerCompanyId });
    assert.equal(saved.status, 303);
    const form = await client.get(BANKER, '/loans/new');
    assert.match(form.text, /Borrower \(required\)/);
  } finally {
    client.close();
  }
  const imported = { product: 'term_loan', originalAmountCents: 1, status: 'booked' };
  assert.ok(run(db, BANKER, 'loan.create', imported).id);
});

test("the officer's digest lists ticklers due in the next 30 days", () => {
  const { db, loanId } = seed();
  run(db, BANKER, 'loanTickler.add', { loanId, ...annual, nextDueOn: addDays(TODAY, 12) });
  const digest = buildDigest(db, BANKER, TODAY, new Date('2026-12-16T13:30:00Z'));
  const ticklers = digest.sections.find((part) => part.title.startsWith('Ticklers due'));
  assert.match(JSON.stringify(ticklers), /Loan TK-1: Annual financial statements/);
});
