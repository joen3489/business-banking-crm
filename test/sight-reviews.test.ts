import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { run } from './helpers.ts';
import { addCompany } from './deal-helpers.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';

/** Pages with the per-session tokens and the print time blanked, so two crawls compare byte for byte. */
function stable(crawls: unknown): unknown {
  return JSON.parse(
    JSON.stringify(crawls)
      .replaceAll(/name=\\"(_csrf|idempotencyKey)\\" value=\\"[0-9a-f-]+\\"/g, 'token')
      .replaceAll(/suggest-(\w+)-\d+/g, 'suggest-$1')
      .replaceAll(/Printed by ([^<]+), on <time datetime=\\"[^"\\]+\\">[^<]*/g, 'Printed by $1'),
  );
}

const CANARIES = /987,654|EASTLOAN-9|Walled rent roll|East workout review/;

function eastWork(fixture: ReturnType<typeof buildTeams>) {
  const { db, actors, companyId, deals } = fixture;
  const today = configuredToday();
  db.prepare('UPDATE deals SET amount_cents = 98765400 WHERE id = ?').run(deals.east);
  const loan = run(db, actors.eastBanker, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId: deals.east,
    product: 'term_loan',
    originalAmountCents: 98_765_400,
    loanNumber: 'EASTLOAN-9',
    status: 'booked',
    maturityOn: addDays(today, 40),
    nextReviewOn: addDays(today, 5),
  });
  run(db, actors.eastBanker, 'loanTickler.add', {
    loanId: loan.id,
    kind: 'rent_roll',
    frequency: 'annual',
    nextDueOn: addDays(today, 10),
    note: 'Walled rent roll',
  });
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'call',
    companyId,
    occurredAt: `${addDays(today, -1)}T09:00`,
    subject: 'East workout review',
  });
}

test("East's loans, ticklers, deals and calls never reach North's review, summary or key dates", async () => {
  const fixture = buildTeams();
  const { db, actors, companyId } = fixture;
  run(
    db,
    actors.northBanker,
    'company.setNextReview',
    {
      id: companyId,
      nextReviewOn: addDays(configuredToday(), 20),
    },
    1,
  );
  const paths = [
    `/companies/${companyId}/review`,
    `/companies/${companyId}/prep?view=summary`,
    `/companies/${companyId}`,
    '/key-dates?days=90',
    '/',
  ];
  const viewers = [actors.northBanker, actors.northManager];
  const before = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
  eastWork(fixture);
  const unguarded = await unguardedSql(db, async () => {
    const after = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
    assert.deepEqual(stable(after), stable(before));
    for (const pages of after) {
      for (const path of paths) {
        assert.doesNotMatch(pages[path]?.text ?? '', CANARIES, path);
      }
    }
  });
  assert.deepEqual(unguarded, []);
  const east = await crawl(db, actors.eastBanker, paths.slice(0, 2));
  for (const path of paths.slice(0, 2)) {
    assert.match(east[path]?.text ?? '', /EASTLOAN-9/, path);
  }
  assert.match(east[paths[0]!]?.text ?? '', /Rent roll/);
});

test("a walled banker's company review stays off another team's key dates", async () => {
  const { db, actors } = buildTeams();
  const walled = addCompany(db, 'Workout Holdings');
  db.prepare('UPDATE companies SET owner_id = ? WHERE id = ?').run(actors.eastBanker.id, walled);
  run(
    db,
    actors.eastBanker,
    'company.setNextReview',
    {
      id: walled,
      nextReviewOn: addDays(configuredToday(), 10),
    },
    1,
  );
  const path = '/key-dates?kind=company_review';
  const north = await crawl(db, actors.northManager, [path, '/?scope=team']);
  assert.doesNotMatch(north[path]?.text ?? '', /Workout Holdings/);
  assert.doesNotMatch(north['/?scope=team']?.text ?? '', /Workout Holdings/);
  const east = await crawl(db, actors.eastManager, [path]);
  assert.match(east[path]?.text ?? '', /Workout Holdings/);
});

test('the relationship summary carries the sections and a Printed by, on footer', async () => {
  const { db, actors, companyId } = buildTeams();
  const path = `/companies/${companyId}/prep?view=summary`;
  const page = (await crawl(db, actors.northBanker, [path]))[path]!;
  assert.equal(page.status, 200);
  for (const section of [
    'Relationship summary: Shared Co',
    'Relationship team',
    'Total exposure',
    'Holdings and share of basket',
    'Open deals',
    'Recent activity and open tasks',
  ]) {
    assert.ok(page.text.includes(section), section);
  }
  assert.match(page.text, /Printed by north-banker, on <time datetime="[^"]+">/);
  assert.match(page.text, /class="prep print-view relationship-summary"/);
  assert.doesNotMatch(page.text, /Talking points|<h2>Industry<\/h2>/);
});

test('a referral out stays out of the summary exposure and share of basket', async () => {
  const { db, actors, companyId } = buildTeams();
  const path = `/companies/${companyId}/prep?view=summary`;
  const pageText = async () => (await crawl(db, actors.northBanker, [path]))[path]!.text;
  const totalsOf = (text: string) =>
    text.slice(text.indexOf('Total exposure'), text.indexOf('Open deals'));
  const before = totalsOf(await pageText());
  const referral = run(db, actors.northBanker, 'referralOut.create', {
    companyId,
    product: 'referral_mortgage',
  });
  db.prepare('UPDATE deals SET amount_cents = 5555500 WHERE id = ?').run(referral.id);
  const page = await pageText();
  assert.match(page, /55,555/, 'the referral is listed with the open deals');
  const after = totalsOf(page);
  assert.ok(after.includes('Holdings and share of basket'));
  assert.doesNotMatch(after, /55,555/);
  assert.equal(after, before);
});
