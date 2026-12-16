import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays, listKeyDates } from '../src/domain/key-dates.ts';
import { renewalsOf } from '../src/domain/renewals.ts';
import { count, run } from './helpers.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

function setUp() {
  const fixture = buildTeams();
  const { db, actors, companyId, deals } = fixture;
  const today = configuredToday();
  const book = (number: string, dealId: string, banker = actors.northBanker) =>
    run(db, banker, 'loan.create', {
      borrowerCompanyId: companyId,
      dealId,
      product: 'term_loan',
      originalAmountCents: 4_444_400,
      loanNumber: number,
      status: 'booked',
      maturityOn: addDays(today, 40),
    });
  const north = book('NORTH-7', deals.north);
  const east = book('EASTLOAN-7', deals.east, actors.eastBanker);
  run(db, actors.eastBanker, 'loanTickler.add', {
    loanId: east.id,
    kind: 'site_visit',
    frequency: 'annual',
    nextDueOn: addDays(today, 10),
    note: 'Walled site visit',
  });
  return { ...fixture, today, north: north.id, east: east.id };
}

test("another team's tickler never reaches a Commercial banker's key dates, Today or reports", async () => {
  const { db, actors, today, east } = setUp();
  const dates = listKeyDates(db, { sight: sightOf(db, actors.northBanker), today, days: 180 });
  assert.equal(
    dates.some((date) => date.kind === 'tickler'),
    false,
  );
  const paths = [
    '/key-dates?days=180&kind=tickler',
    '/',
    '/reports/maturities',
    '/reports/maturities.csv?section=ticklers',
    `/loans/${east}`,
  ];
  const statements = await unguardedSql(db, () => crawl(db, actors.northBanker, paths));
  assert.deepEqual(statements, []);
  const pages = await crawl(db, actors.northBanker, paths);
  for (const [path, page] of Object.entries(pages)) {
    assert.doesNotMatch(page.text, /Site visit|Walled site visit|EASTLOAN-7/, path);
  }
  assert.equal(pages[`/loans/${east}`]?.status, 404);
  const own = await crawl(db, actors.eastBanker, ['/key-dates?days=180&kind=tickler']);
  assert.match(own['/key-dates?days=180&kind=tickler']?.text ?? '', /Site visit/);
});

test("a tickler route under another team's loan answers 404 and changes nothing", async () => {
  const { db, actors, east } = setUp();
  const tickler = db.prepare('SELECT id FROM loan_ticklers').get() as { id: string };
  const client = await startClient(db);
  try {
    const before = count(db, 'audit_log');
    const add = await client.post(actors.northBanker, `/loans/${east}/ticklers`, {
      kind: 'rent_roll',
      frequency: 'once',
      nextDueOn: '2027-01-01',
    });
    assert.equal(add.status, 404);
    const receive = `/loans/${east}/ticklers/${tickler.id}/receive`;
    const done = await client.post(actors.northBanker, receive, { receivedOn: '2026-12-16' });
    assert.equal(done.status, 404);
    assert.equal(count(db, 'audit_log'), before);
  } finally {
    client.close();
  }
});

test('a hidden renewal deal shows only "Renewal in progress": no stage, link or amount', async () => {
  const { db, actors, deals, north } = setUp();
  // East's deal renews North's loan: North may learn a renewal exists, nothing more.
  db.prepare('UPDATE deals SET renews_loan_id = ? WHERE id = ?').run(north, deals.east);
  const renewal = renewalsOf(db, sightOf(db, actors.northBanker), [north]).get(north);
  assert.deepEqual(renewal, { state: 'hidden' });
  const paths = ['/key-dates?days=90&kind=maturity', '/reports/maturities', `/loans/${north}`, '/'];
  const statements = await unguardedSql(db, () => crawl(db, actors.northBanker, paths));
  assert.deepEqual(statements, []);
  const pages = await crawl(db, actors.northBanker, paths);
  for (const path of paths.slice(0, 3)) {
    const text = pages[path]?.text ?? '';
    assert.match(text, /Renewal in progress/, path);
    assert.doesNotMatch(
      text,
      new RegExp(`/deals/${deals.east}|East deal|Renewal in progress:`),
      path,
    );
  }
  assert.doesNotMatch(pages['/']?.text ?? '', /Maturing with no renewal started/);
  const eastView = renewalsOf(db, sightOf(db, actors.eastManager), [north]).get(north);
  assert.equal(eastView?.state, 'open');
});
