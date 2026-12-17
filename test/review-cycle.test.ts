import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { REVIEW_CYCLE_MONTHS, nextReviewAfter } from '../src/domain/relationship-review.ts';
import { run } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';

type World = ReturnType<typeof buildTeams>;

function newCompany(world: World, name: string): string {
  return run(world.db, world.actors.northBanker, 'company.create', { legalName: name }).id;
}

function loan(
  world: World,
  borrower: string | null,
  review: string,
  number: string,
  actor?: Actor,
) {
  return run(world.db, actor ?? world.actors.northBanker, 'loan.create', {
    borrowerCompanyId: borrower,
    product: 'term_loan',
    originalAmountCents: 1_000_000,
    loanNumber: number,
    status: 'booked',
    nextReviewOn: review,
  }).id;
}

function reviewOf(world: World, companyId: string): string | null {
  const row = world.db
    .prepare('SELECT next_review_on FROM companies WHERE id = ?')
    .get(companyId) as {
    next_review_on: string | null;
  };
  return row.next_review_on;
}

test('the cycle is twelve months from the review that was due, or from today once that has passed', () => {
  assert.equal(REVIEW_CYCLE_MONTHS, 12);
  assert.equal(nextReviewAfter('2027-03-15', '2027-03-20'), '2028-03-15');
  assert.equal(nextReviewAfter('2027-03-15', '2027-01-10'), '2028-03-15');
  assert.equal(nextReviewAfter('2026-01-15', '2027-03-20'), '2028-03-20');
  assert.equal(nextReviewAfter(null, '2027-03-20'), '2028-03-20');
});

test('a company’s first review comes from its earliest open loan review, and then stays put', () => {
  const world = buildTeams();
  const company = newCompany(world, 'Birchwood Cabinetry LLC');
  assert.equal(reviewOf(world, company), null);
  loan(world, company, '2027-05-01', 'BW-1');
  assert.equal(reviewOf(world, company), '2027-05-01');
  loan(world, company, '2027-02-01', 'BW-2');
  assert.equal(reviewOf(world, company), '2027-05-01', 'a set date is never replaced by a loan');

  const later = newCompany(world, 'Quarry Lane Dental PLLC');
  const pending = loan(world, null, '2027-04-10', 'QL-1');
  run(
    world.db,
    world.actors.northBanker,
    'loan.linkBorrower',
    {
      id: pending,
      borrowerCompanyId: later,
    },
    1,
  );
  assert.equal(reviewOf(world, later), '2027-04-10', 'linking the borrower seeds it too');
});

test('a walled team’s loan never sets the shared company’s review date', () => {
  const world = buildTeams();
  const company = newCompany(world, 'Harbor Glass Works Inc');
  loan(world, company, '2027-03-01', 'HG-1', world.actors.eastBanker);
  assert.equal(reviewOf(world, company), null);
  loan(world, company, '2027-06-01', 'HG-2');
  assert.equal(reviewOf(world, company), '2027-06-01');
});
