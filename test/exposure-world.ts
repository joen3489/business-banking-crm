import type { Actor } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID } from '../src/auth/sight.ts';
import { run } from './helpers.ts';
import { addMember, buildTeams } from './sight-harness.ts';

type World = ReturnType<typeof buildTeams>;

function company(world: World, name: string): string {
  return run(world.db, world.actors.northBanker, 'company.create', { legalName: name }).id;
}

/** A booked term loan; North's banker books it unless another actor is named. */
export function bookLoan(
  world: World,
  borrower: string,
  cents: number,
  number: string,
  actor?: Actor,
): string {
  return run(world.db, actor ?? world.actors.northBanker, 'loan.create', {
    borrowerCompanyId: borrower,
    product: 'term_loan',
    originalAmountCents: cents,
    loanNumber: number,
    status: 'booked',
  }).id;
}

/**
 * Shared Co borrows 10,000; its affiliate 20,000 with 50% sold; Other Co 5,000 under the same
 * personal guarantor as Shared Co; the affiliate guarantees Outside Co's 8,000 up to 3,000. North's
 * deal on Shared Co is 4,000 of lending pipeline; East (walled) has a deal and a loan in the family.
 */
export function exposureWorld() {
  const world = buildTeams();
  const { db, actors, companyId, deals } = world;
  const affiliate = company(world, 'Affiliate Holdings');
  const other = company(world, 'Other Co');
  const outside = company(world, 'Outside Co');
  run(db, actors.northBanker, 'companyRelation.add', {
    companyId,
    otherCompanyId: affiliate,
    kind: 'affiliate',
  });
  const gina = run(db, actors.northBanker, 'contact.create', {
    firstName: 'Gina',
    lastName: 'Guarantor',
  }).id;
  const own = bookLoan(world, companyId, 1_000_000, 'OWN-1');
  const sold = run(db, actors.northBanker, 'loan.create', {
    borrowerCompanyId: affiliate,
    product: 'term_loan',
    originalAmountCents: 2_000_000,
    loanNumber: 'AFF-1',
    status: 'booked',
    participation: 'sold',
    participationShareBasisPoints: 5000,
    collateralType: 'equipment',
  }).id;
  const shares = bookLoan(world, other, 500_000, 'OTHER-1');
  const guaranteed = bookLoan(world, outside, 800_000, 'OUT-1');
  for (const loanId of [own, shares]) {
    run(db, actors.northBanker, 'loanGuarantor.add', {
      loanId,
      contactId: gina,
      guarantee: 'unlimited',
    });
  }
  run(db, actors.northBanker, 'loanGuarantor.add', {
    loanId: guaranteed,
    companyId: affiliate,
    guarantee: 'limited',
    limitCents: 300_000,
  });
  db.prepare('UPDATE deals SET amount_cents = 400000 WHERE id = ?').run(deals.north);
  db.prepare('UPDATE deals SET amount_cents = 999000 WHERE id = ?').run(deals.east);
  bookLoan(world, affiliate, 7_000_000, 'EASTLOAN-1', actors.eastBanker);
  const admin = addMember(db, 'admin', 'admin', ROOT_UNIT_ID);
  return { ...world, admin, affiliate, other, outside, sold };
}
