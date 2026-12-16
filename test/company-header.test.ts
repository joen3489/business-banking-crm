import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { run } from './helpers.ts';
import { addMembership } from './loan-fixtures.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const TODAY = configuredToday();

function book(
  fixture: ReturnType<typeof buildTeams>,
  actor: Actor,
  dealId: string,
  loan: { number: string; cents: number; maturity: string },
) {
  return run(fixture.db, actor, 'loan.create', {
    borrowerCompanyId: fixture.companyId,
    dealId,
    product: 'term_loan',
    originalAmountCents: loan.cents,
    loanNumber: loan.number,
    status: 'booked',
    maturityOn: loan.maturity,
    nextReviewOn: addDays(TODAY, 40),
  });
}

/** A shared company with work in North (the viewer's team), South (open) and walled East. */
function setUp() {
  const fixture = buildTeams();
  const { db, actors, deals, companyId } = fixture;
  db.prepare('UPDATE deals SET amount_cents = 100000000 WHERE id = ?').run(deals.north);
  db.prepare('UPDATE deals SET amount_cents = 20000000 WHERE id = ?').run(deals.south);
  db.prepare('UPDATE deals SET amount_cents = 777700000 WHERE id = ?').run(deals.east);
  const north = book(fixture, actors.northBanker, deals.north, {
    number: 'NORTH-7',
    cents: 50_000_000,
    maturity: addDays(TODAY, 90),
  });
  book(fixture, actors.eastBanker, deals.east, {
    number: 'EASTLOAN-3',
    cents: 99_900_000,
    maturity: addDays(TODAY, 5),
  });
  const later = addDays(TODAY, 200);
  addMembership(db, companyId, `${Number(later.slice(0, 4)) - 3}${later.slice(4)}`, 'M-77');
  run(db, actors.eastBanker, 'activity.log', { kind: 'call', subject: 'Walled call', companyId });
  return { ...fixture, northLoan: north.id as string };
}

async function pageFor(fixture: ReturnType<typeof setUp>, actor: Actor): Promise<string> {
  const path = `/companies/${fixture.companyId}`;
  const pages = await crawl(fixture.db, actor, [path]);
  assert.equal(pages[path]?.status, 200);
  return pages[path]?.text ?? '';
}

function stripOf(page: string): string {
  const found = /<dl class="relationship-strip"[\s\S]*?<\/dl>/.exec(page);
  assert.ok(found, 'the relationship strip is drawn');
  return found[0];
}

test('the relationship strip sizes the relationship, each figure with a tip and an as-of line', async () => {
  const fixture = setUp();
  const strip = stripOf(await pageFor(fixture, fixture.actors.northBanker));
  for (const label of [
    'Relationship manager',
    'Deposits',
    'Loans',
    'Open pipeline',
    'Last contact',
    'Next key date',
  ]) {
    assert.match(strip, new RegExp(`<span class="strip-label">${label}</span>`), label);
  }
  assert.equal(strip.match(/class="tip-text"/g)?.length, 6);
  assert.equal(strip.match(/class="strip-as-of"/g)?.length, 6);
  assert.match(strip, /\$500,000/);
  assert.match(strip, /1 open loan/);
  assert.match(strip, /\$1,200,000/);
  assert.match(strip, /2 open deals, as of/);
  assert.match(strip, /Never/);
  assert.match(strip, new RegExp(`href="/loans/${fixture.northLoan}"`));
  assert.match(strip, /Loan NORTH-7 annual review, in 40 days/);
});

test('a walled team adds nothing to the strip: no deal, loan, key date or call of East', async () => {
  const fixture = setUp();
  const page = await pageFor(fixture, fixture.actors.northBanker);
  const strip = stripOf(page);
  assert.doesNotMatch(strip, /EASTLOAN-3|\$7,777,000|\$999,000|\$1,499,000|Today|Yesterday/);
  assert.match(strip, /Never/);
  assert.doesNotMatch(page, /EASTLOAN-3/);
  const east = stripOf(await pageFor(fixture, fixture.actors.eastBanker));
  assert.match(east, /Loan EASTLOAN-3 matures, in 5 days/);
  assert.match(east, /Today/);
});

test('company page tidy: details without blanks, key dates, member link, folded close, one New deal', async () => {
  const fixture = setUp();
  const page = await pageFor(fixture, fixture.actors.northBanker);
  assert.doesNotMatch(page, /<h2>Summary<\/h2>/);
  assert.doesNotMatch(page, /<dt>Branch<\/dt>|<dt>Website<\/dt>|<dt>Notes<\/dt>/);
  assert.match(page, /<h3>Key dates<\/h3>/);
  assert.match(page, /<a href="\/loans\/[0-9a-f-]+">Loan NORTH-7 matures<\/a>/);
  assert.match(page, /<a href="\/members\/[0-9a-f-]+">M-77<\/a>/);
  assert.match(page, /<summary>Close membership<\/summary>/);
  assert.equal(page.match(/href="\/deals\/new\?companyId=/g)?.length, 1);
  assert.equal(page.match(/href="\/meetings\/after\?company=/g)?.length, 1);
  assert.match(page, /class="timeline-log bar-led"/);
});

test('an empty fold says what is missing in its one-line header', async () => {
  const fixture = setUp();
  const page = await pageFor(fixture, fixture.actors.northBanker);
  assert.match(
    page,
    /<details\s+class="fold fold-empty"\s+id="sec-related"\s*>\s*<summary>Related companies <span class="fold-note">No related companies<\/span>/,
  );
});
