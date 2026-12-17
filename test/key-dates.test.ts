import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, anniversaryIn, listKeyDates, nextAnniversary } from '../src/domain/key-dates.ts';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { keyDatesSection } from '../src/http/pages/key-dates.ts';
import { BANKER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import { addCompany, addMembership } from './loan-fixtures.ts';

const TODAY = '2026-12-09';

test('a Feb 29 anniversary falls on Feb 28 in non-leap years', () => {
  assert.equal(anniversaryIn('2020-02-29', 2027), '2027-02-28');
  assert.equal(anniversaryIn('2020-02-29', 2028), '2028-02-29');
  assert.equal(anniversaryIn('2020-02-29', 2100), '2100-02-28');
  assert.equal(nextAnniversary('2020-02-29', '2026-12-09'), '2027-02-28');
  assert.equal(nextAnniversary('2020-02-29', '2027-02-28'), '2027-02-28');
  assert.equal(nextAnniversary('2026-12-20', TODAY), '2027-12-20');
  assert.equal(nextAnniversary('2020-12-09', TODAY), TODAY);
  assert.equal(addDays('2026-12-09', 30), '2027-01-08');
});

function seed() {
  const db = freshDatabase();
  const acme = addCompany(db, 'Acme', BANKER.id);
  const birch = addCompany(db, 'Birch', OTHER_BANKER.id);
  const loan = (companyId: string, number: string, change: Record<string, unknown>) =>
    run(db, BANKER, 'loan.create', {
      borrowerCompanyId: companyId,
      product: 'term_loan',
      originalAmountCents: 100_000,
      loanNumber: number,
      status: 'booked',
      ...change,
    });
  loan(acme, 'A1', { maturityOn: '2026-12-20', nextReviewOn: '2027-03-01' });
  loan(birch, 'B1', { maturityOn: '2027-02-01', officerId: OTHER_BANKER.id });
  loan(birch, 'B2', { maturityOn: '2026-11-01', officerId: OTHER_BANKER.id });
  const closed = loan(acme, 'A2', { maturityOn: '2026-12-21' });
  run(db, BANKER, 'loan.close', { id: closed.id, status: 'paid_off', closedOn: TODAY }, 1);
  addMembership(db, acme, '2020-12-25', '100');
  addMembership(db, birch, '2026-12-25', '101');
  return db;
}

test('key dates respect the window, overdue first, closed loans and mine', () => {
  const db = seed();
  const titles = (days: number, extra = {}) =>
    listKeyDates(db, { sight: SYSTEM_SIGHT, today: TODAY, days, ...extra }).map(
      (date) => `${date.kind}:${date.on}`,
    );
  assert.deepEqual(titles(30), [
    'maturity:2026-11-01',
    'maturity:2026-12-20',
    'anniversary:2026-12-25',
  ]);
  assert.deepEqual(titles(90), [
    'maturity:2026-11-01',
    'maturity:2026-12-20',
    'anniversary:2026-12-25',
    'maturity:2027-02-01',
    'review:2027-03-01',
    // A1's annual review is Acme's first relationship review (seedFirstReview).
    'company_review:2027-03-01',
  ]);
  assert.deepEqual(titles(30, { upcomingOnly: true }).length, 2);
  assert.deepEqual(titles(90, { kind: 'review' }), ['review:2027-03-01']);
  assert.deepEqual(titles(90, { mineId: OTHER_BANKER.id }), [
    'maturity:2026-11-01',
    'maturity:2027-02-01',
  ]);
  assert.deepEqual(titles(90, { mineId: BANKER.id }), [
    'maturity:2026-12-20',
    'anniversary:2026-12-25',
    'review:2027-03-01',
    'company_review:2027-03-01',
  ]);
});

test('the Today section lists my next 30 days, at most ten, with a link to key dates', () => {
  const db = seed();
  const mine = keyDatesSection(db, BANKER, TODAY).toString();
  assert.match(mine, /Acme/);
  assert.match(mine, /href="\/key-dates\?owner=mine"/);
  assert.doesNotMatch(mine, /Birch/);
  const theirs = keyDatesSection(db, OTHER_BANKER, TODAY).toString();
  assert.doesNotMatch(theirs, /2026-11-01|Nov 1, 2026/);
  assert.match(keyDatesSection(freshDatabase(), BANKER, TODAY).toString(), /none in the next 30/);
  const crowded = freshDatabase();
  const company = addCompany(crowded, 'Many');
  for (let index = 0; index < 12; index += 1) {
    run(crowded, BANKER, 'loan.create', {
      borrowerCompanyId: company,
      product: 'term_loan',
      originalAmountCents: 1,
      status: 'booked',
      maturityOn: addDays(TODAY, index + 1),
    });
  }
  const shown = keyDatesSection(crowded, BANKER, TODAY).toString().match(/<li>/g);
  assert.equal(shown?.length, 10);
});
