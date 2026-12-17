import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { SYSTEM_SIGHT, sightOf } from '../src/auth/sight.ts';
import { listKeyDates } from '../src/domain/key-dates.ts';
import { count, run, statusOf } from './helpers.ts';
import { addMembership } from './loan-fixtures.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';

function setUp() {
  const fixture = buildTeams();
  const { db, actors, companyId, deals } = fixture;
  const book = (actor: Actor, number: string, dealId: string) =>
    run(db, actor, 'loan.create', {
      borrowerCompanyId: companyId,
      dealId,
      product: 'term_loan',
      originalAmountCents: 12_345_600,
      loanNumber: number,
      status: 'booked',
      maturityOn: '2026-12-20',
      nextReviewOn: '2026-12-22',
    });
  const north = book(actors.northBanker, 'NORTH-1', deals.north);
  const east = book(actors.eastBanker, 'EASTLOAN-9', deals.east);
  addMembership(db, companyId, '2020-12-25', '555');
  const member = db.prepare('SELECT id FROM memberships').get() as { id: string };
  return { ...fixture, north: north.id, east: east.id, memberId: member.id };
}

/** Each crawl signs in afresh, so its CSRF tokens, form keys and picker counters differ; everything else must match. */
function stable(text: string | undefined): string {
  return (text ?? '')
    .replace(/name="_csrf" value="[0-9a-f]+"/g, 'name="_csrf"')
    .replace(/name="idempotencyKey" value="[0-9a-f-]+"/g, 'name="idempotencyKey"')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
}

function pathsFor(loanId: string, companyId: string, memberId: string): string[] {
  return [
    '/loans?status=all',
    '/loans.csv?status=all',
    `/loans/${loanId}`,
    '/loans/new',
    '/key-dates?days=180',
    `/members/${memberId}`,
    `/companies/${companyId}`,
    '/',
  ];
}

test('a walled loan never reaches another team: lists, CSV, record, key dates', async () => {
  const { db, actors, east, north, companyId, memberId, deals } = setUp();
  const paths = [...pathsFor(east, companyId, memberId), `/loans/new?dealId=${deals.east}`];
  const pages = await crawl(db, actors.northBanker, paths);
  for (const [path, page] of Object.entries(pages)) {
    assert.doesNotMatch(page.text, /EASTLOAN-9/, path);
    if (path.startsWith('/loans')) {
      assert.doesNotMatch(page.text, /East deal/, path);
    }
  }
  assert.equal(pages[`/loans/${east}`]?.status, 404);
  assert.match(pages['/loans?status=all']?.text ?? '', /NORTH-1/);
  assert.match(pages['/loans.csv?status=all']?.text ?? '', /NORTH-1/);
  const own = await crawl(db, actors.northBanker, [`/loans/${north}`]);
  assert.equal(own[`/loans/${north}`]?.status, 200);
});

test('the list shows each team only its own loans', async () => {
  const { db, actors } = setUp();
  const list = '/loans?status=all';
  const north = await crawl(db, actors.northBanker, [list]);
  const east = await crawl(db, actors.eastBanker, [list]);
  assert.match(north[list]?.text ?? '', /NORTH-1/);
  assert.match(east[list]?.text ?? '', /EASTLOAN-9/);
  assert.doesNotMatch(east[list]?.text ?? '', /NORTH-1/);
});

test("work done in another team leaves a viewer's pages byte for byte the same", async () => {
  const { db, actors, east, companyId, memberId, deals } = setUp();
  const paths = pathsFor(east, companyId, memberId);
  const before = await crawl(db, actors.northBanker, paths);
  run(db, actors.eastBanker, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId: deals.east,
    product: 'term_loan',
    originalAmountCents: 999_900,
    loanNumber: 'EASTLOAN-10',
    status: 'booked',
    maturityOn: '2026-12-21',
  });
  const balance = { id: east, currentBalanceCents: 5, balanceAsOf: '2026-12-09' };
  run(db, actors.eastBanker, 'loan.updateBalance', balance, 1);
  const after = await crawl(db, actors.northBanker, paths);
  for (const path of paths) {
    assert.equal(stable(after[path]?.text), stable(before[path]?.text), path);
  }
});

test('anniversaries are shown to every team, loan dates only to the loan team', () => {
  const { db, actors } = setUp();
  const kinds = (actor: Actor) =>
    listKeyDates(db, { sight: sightOf(db, actor), today: '2026-12-10', days: 90 }).map(
      (date) => `${date.kind}:${date.detail}`,
    );
  const anniversaries = (actor: Actor) =>
    kinds(actor).filter((entry) => entry.startsWith('anniversary')).length;
  assert.equal(anniversaries(actors.northBanker), 1);
  assert.equal(anniversaries(actors.eastBanker), 1);
  assert.equal(
    kinds(actors.northBanker).some((entry) => entry.includes('EASTLOAN-9')),
    false,
  );
  assert.equal(
    kinds(actors.eastBanker).some((entry) => entry.includes('NORTH-1')),
    false,
  );
  const all = listKeyDates(db, { sight: SYSTEM_SIGHT, today: '2026-12-10', days: 90 });
  assert.equal(all.filter((date) => date.kind !== 'anniversary').length, 5);
  // The shared company's first relationship review comes from North's loan, never East's walled one.
  const reviews = all.filter((date) => date.kind === 'company_review');
  assert.deepEqual(
    reviews.map((date) => date.on),
    ['2026-12-22'],
  );
});

test('commands on a walled loan answer 404 and change nothing', () => {
  const { db, actors, east } = setUp();
  const audits = count(db, 'audit_log');
  const balance = { id: east, currentBalanceCents: 1, balanceAsOf: '2026-12-09' };
  const close = { id: east, status: 'paid_off', closedOn: '2026-12-09' };
  const guarantor = { loanId: east, contactId: null, companyId: null, guarantee: 'unlimited' };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'loan.updateBalance', balance, 1)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'loan.close', close, 1)),
    404,
  );
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'loanGuarantor.add', guarantor)),
    400,
  );
  assert.equal(count(db, 'audit_log'), audits);
});

test('booking from a walled deal is refused; a loan number used elsewhere is a duplicate', () => {
  const { db, actors, deals, companyId } = setUp();
  const refused = statusOf(() =>
    run(db, actors.northBanker, 'loan.bookFromDeal', { dealId: deals.east, status: 'booked' }),
  );
  assert.equal(refused, 404);
  const duplicate = statusOf(() =>
    run(db, actors.northBanker, 'loan.create', {
      borrowerCompanyId: companyId,
      product: 'term_loan',
      originalAmountCents: 1,
      loanNumber: 'EASTLOAN-9',
      status: 'booked',
    }),
  );
  assert.equal(duplicate, 409);
});

test('loan pages and panels read through the sight helper', async () => {
  const { db, actors, east, companyId, memberId } = setUp();
  const unguarded = await unguardedSql(db, () =>
    crawl(db, actors.northBanker, pathsFor(east, companyId, memberId).slice(0, 6)),
  );
  assert.deepEqual(unguarded, []);
});
