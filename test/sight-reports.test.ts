import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { BUILDER_OBJECTS } from '../src/reports/builder-fields.ts';
import { REPORTS } from '../src/reports/registry.ts';
import { run } from './helpers.ts';
import { addDealFor, buildTeams, crawl, steadyLogClock, unguardedSql } from './sight-harness.ts';
import type { Page, TeamsFixture } from './sight-harness.ts';

const RANGE = 'from=2026-01-01&to=2026-12-31';
const MULTI_SECTION = [
  'conversion:lost-reasons',
  'conversion:lost-competitors',
  'activity:call-types',
  'maturities:loans',
  'maturities:reviews',
];

type Fixture = TeamsFixture & { savedEast: string };

function work(fixture: TeamsFixture, actor: Actor, dealId: string, tag: string): void {
  const { db, companyId } = fixture;
  run(db, actor, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId,
    product: 'term_loan',
    originalAmountCents: 12_345_600,
    loanNumber: `${tag}-LOAN`,
    status: 'booked',
    maturityOn: '2026-12-20',
    nextReviewOn: '2026-12-22',
  });
  run(db, actor, 'activity.log', { kind: 'call', subject: `${tag} call`, companyId, dealId });
  run(db, actor, 'task.create', { title: `${tag} task`, companyId, dealId });
}

function build(): Fixture {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  work(fixture, actors.northBanker, deals.north, 'North');
  work(fixture, actors.eastBanker, deals.east, 'East');
  const definition = { schemaVersion: 1, object: 'deals', columns: ['name', 'company'] };
  const saved = run(db, actors.eastBanker, 'report.save', {
    name: 'Shared deals',
    shared: true,
    definition,
  });
  return { ...fixture, savedEast: saved.id };
}

function paths(fixture: Fixture): string[] {
  const east = fixture.actors.eastBanker.id;
  const list: string[] = ['/reports'];
  for (const report of REPORTS) {
    const query = `${RANGE}&owner=${east}`;
    list.push(`/reports/${report.slug}?${RANGE}`, `/reports/${report.slug}?${query}`);
    list.push(`/reports/${report.slug}.csv?${RANGE}`);
    list.push(`/reports/${report.slug}?${RANGE}&team=${fixture.units.east}`);
    list.push(`/reports/${report.slug}.csv?${RANGE}&team=${fixture.units.north}`);
  }
  for (const entry of MULTI_SECTION) {
    const [slug, section] = entry.split(':');
    list.push(`/reports/${slug}.csv?${RANGE}&section=${section}`);
  }
  for (const section of ['contacts', 'companies', 'deals', 'loans', 'referral_sources']) {
    list.push(`/reports/missing-fields.csv?section=${section}`);
  }
  for (const object of BUILDER_OBJECTS) {
    const first = object.fields[0]!.key;
    list.push(`/reports/builder?object=${object.key}`);
    list.push(`/reports/builder?object=${object.key}&col=${first}&group=${first}`);
  }
  list.push('/reports/builder?object=deals&col=name&col=amount&group=team');
  list.push('/reports/builder?object=loans&col=loan_number&col=deal&col=team');
  list.push('/reports/builder?object=tasks&col=title&col=deal');
  list.push('/reports/builder?object=activities&col=kind&col=deal&col=company');
  list.push(`/reports/saved/${fixture.savedEast}`, `/reports/saved/${fixture.savedEast}.csv`);
  return list;
}

function steady(text: string): string {
  const tokensBlank = text
    .replace(/(name="(?:_csrf|idempotencyKey)" value=")[^"]*/g, '$1')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
  return steadyLogClock(tokensBlank);
}

async function fetchAll(fixture: Fixture, viewer: Actor): Promise<Record<string, Page>> {
  const pages = await crawl(fixture.db, viewer, paths(fixture));
  for (const page of Object.values(pages)) {
    page.text = steady(page.text);
  }
  return pages;
}

function eastChanges(fixture: Fixture, actor: Actor, dealName: string, tag: string): void {
  const { db, companyId } = fixture;
  const dealId = addDealFor(db, companyId, actor, dealName);
  db.prepare(
    'UPDATE deals SET amount_cents = 77700000, requested_amount_cents = 77700000 WHERE id = ?',
  ).run(dealId);
  work(fixture, actor, dealId, tag);
  run(db, actor, 'deal.win', { id: dealId, closedAmountCents: 9_900_000 }, 1);
  // A deal lost to a named lender and a review call: the competitor table and the call types.
  const lostId = addDealFor(db, companyId, actor, `${dealName} lost`);
  const lost = { id: lostId, lostReason: 'chose_another_lender', lostCompetitor: 'online_lender' };
  run(db, actor, 'deal.lose', lost, 1);
  run(db, actor, 'activity.log', {
    kind: 'call',
    subject: `${tag} review`,
    callType: 'review',
    companyId,
    dealId,
  });
}

test('North viewers see byte-identical reports whatever East does', async () => {
  const fixture = build();
  const { actors } = fixture;
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = new Map<string, Record<string, Page>>();
  for (const viewer of viewers) {
    before.set(viewer.id, await fetchAll(fixture, viewer));
  }
  eastChanges(fixture, actors.eastBanker, 'East extra deal', 'EastTwo');
  for (const viewer of viewers) {
    assert.deepEqual(await fetchAll(fixture, viewer), before.get(viewer.id));
  }
  for (const [path, page] of Object.entries(before.get(actors.northBanker.id)!)) {
    assert.doesNotMatch(page.text, /East(?! )|East deal|EastTwo/, path);
  }
});

test('positive control: a South change does reach North reports', async () => {
  const fixture = build();
  const { actors } = fixture;
  const before = await fetchAll(fixture, actors.northManager);
  eastChanges(fixture, actors.southBanker, 'South extra deal', 'SouthTwo');
  const after = await fetchAll(fixture, actors.northManager);
  const changed = Object.keys(before).filter(
    (path) => JSON.stringify(before[path]) !== JSON.stringify(after[path]),
  );
  assert.ok(changed.includes('/reports/builder?object=deals&col=name&col=amount&group=team'));
  assert.ok(changed.some((path) => path.startsWith('/reports/referrals')) || changed.length > 5);
});

test('every report and builder read carries the sight marker', async () => {
  const fixture = build();
  const { db, actors } = fixture;
  for (const viewer of [actors.northBanker, actors.eastManager]) {
    const unguarded = await unguardedSql(db, () => crawl(db, viewer, paths(fixture)));
    assert.deepEqual(unguarded, []);
  }
});

test('the team control offers only visible teams and narrows within sight', async () => {
  const fixture = build();
  const { actors, units } = fixture;
  const north = await crawl(fixture.db, actors.northManager, [
    `/reports/conversion?${RANGE}`,
    `/reports/maturities?team=${units.east}`,
    `/reports/maturities?team=${units.north}`,
    `/reports/maturities?team=${units.south}`,
  ]);
  assert.match(north[`/reports/conversion?${RANGE}`]!.text, /name="team"/);
  assert.match(north[`/reports/conversion?${RANGE}`]!.text, />North</);
  assert.doesNotMatch(north[`/reports/conversion?${RANGE}`]!.text, />East</);
  assert.doesNotMatch(north[`/reports/maturities?team=${units.east}`]!.text, /EAST|East/);
  assert.match(
    north[`/reports/maturities?team=${units.north}`]!.text,
    /North-LOAN|Borrower|Shared Co/,
  );
  const east = await crawl(fixture.db, actors.eastBanker, [
    `/reports/maturities?team=${units.east}`,
  ]);
  assert.match(east[`/reports/maturities?team=${units.east}`]!.text, /Shared Co/);
});

test('a saved report built in East runs with the viewer’s own sight', async () => {
  const fixture = build();
  const { actors, savedEast } = fixture;
  const url = `/reports/saved/${savedEast}`;
  const asEast = await crawl(fixture.db, actors.eastBanker, [url, `${url}.csv`]);
  assert.match(asEast[url]!.text, /East deal/);
  for (const viewer of [actors.northBanker, actors.southBanker]) {
    const seen = await crawl(fixture.db, viewer, [url, `${url}.csv`]);
    assert.equal(seen[url]!.status, 200);
    assert.doesNotMatch(seen[url]!.text, /East deal/);
    assert.doesNotMatch(seen[`${url}.csv`]!.text, /East deal/);
  }
});

test('builder joins drop hidden deal names instead of leaking them', async () => {
  const fixture = build();
  const { actors } = fixture;
  const path = '/reports/builder?object=tasks&col=title&col=deal';
  const pages = await crawl(fixture.db, actors.eastBanker, [path]);
  assert.match(pages[path]!.text, /East deal/);
  fixture.db
    .prepare('UPDATE tasks SET unit_id = ? WHERE title = ?')
    .run(fixture.units.north, 'East task');
  const north = await crawl(fixture.db, actors.northBanker, [path]);
  assert.match(north[path]!.text, /East task/);
  assert.doesNotMatch(north[path]!.text, /East deal/);
});
