import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { sightOf } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { navCounts } from '../src/http/nav.ts';
import { openDealTotals } from '../src/http/pages/today-deals.ts';
import { addContact } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { addDealFor, buildTeams, crawl, unguardedSql } from './sight-harness.ts';
import type { Page, TeamsFixture } from './sight-harness.ts';

const LONG_AGO = '2020-01-01';

type Fixture = TeamsFixture & { contactId: string };

function loanInput(fixture: Fixture, dealId: string, loanNumber: string) {
  return {
    borrowerCompanyId: fixture.companyId,
    dealId,
    product: 'term_loan',
    originalAmountCents: 100_000,
    loanNumber,
    status: 'booked',
  };
}

function build(): Fixture {
  const base = buildTeams();
  const fixture = { ...base, contactId: addContact(base.db, 'Shared Person') };
  const { db, actors, companyId, deals } = fixture;
  const late = (title: string, dealId: string) => ({ title, dealId, companyId, dueOn: LONG_AGO });
  run(db, actors.northBanker, 'task.create', late('North late', deals.north));
  run(db, actors.eastBanker, 'task.create', late('East late', deals.east));
  run(db, actors.northBanker, 'loan.create', loanInput(fixture, deals.north, 'NORTHLOAN-1'));
  return fixture;
}

function paths(fixture: Fixture): string[] {
  const { companyId, contactId } = fixture;
  return [
    '/',
    '/search?q=deal',
    '/search?q=deal&type=deals',
    '/search?q=LOAN&type=loans',
    '/search?q=EASTLOAN-9',
    '/search?q=NORTHLOAN-1',
    '/search?q=Shared',
    '/companies',
    '/companies?days=30',
    `/companies/${companyId}`,
    '/contacts',
    '/contacts?days=30',
    `/contacts/${contactId}`,
    '/members',
  ];
}

function steady(text: string): string {
  return text
    .replace(/(name="(?:_csrf|idempotencyKey)" value=")[^"]*/g, '$1')
    .replace(/suggest-(\w+)-\d+/g, 'suggest-$1');
}

async function fetchAll(fixture: Fixture, viewer: Actor): Promise<Record<string, Page>> {
  const pages = await crawl(fixture.db, viewer, paths(fixture));
  for (const page of Object.values(pages)) {
    page.text = steady(page.text);
  }
  return pages;
}

function eastChanges(fixture: Fixture): void {
  const { db, actors, deals, companyId, contactId } = fixture;
  const east = actors.eastBanker;
  run(db, east, 'activity.log', { kind: 'call', subject: 'East call', companyId, contactId });
  const task = { title: 'East later', dealId: deals.east, companyId, dueOn: LONG_AGO };
  run(db, east, 'task.create', task);
  run(db, east, 'loan.create', loanInput(fixture, deals.east, 'EASTLOAN-9'));
  db.prepare(
    "UPDATE deals SET amount_cents = 77700000, status = 'won', closed_on = ? WHERE id = ?",
  ).run(configuredToday(), deals.east);
  const extra = addDealFor(db, companyId, east, 'East extra deal');
  db.prepare('UPDATE deals SET amount_cents = 5000000 WHERE id = ?').run(extra);
}

test('North pages are byte-identical whatever East does', async () => {
  const fixture = build();
  const { actors } = fixture;
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = new Map<string, Record<string, Page>>();
  for (const viewer of viewers) {
    before.set(viewer.id, await fetchAll(fixture, viewer));
  }
  eastChanges(fixture);
  for (const viewer of viewers) {
    assert.deepEqual(await fetchAll(fixture, viewer), before.get(viewer.id));
  }
  const today = before.get(actors.northManager.id)?.['/']?.text ?? '';
  assert.match(today, /north-banker/);
  assert.doesNotMatch(today, /east-banker/);
  const search = before.get(actors.northBanker.id)?.['/search?q=deal']?.text ?? '';
  assert.match(search, /North deal/);
  assert.match(search, /South deal/);
  assert.doesNotMatch(search, /East deal/);
});

test('positive control: a South change does reach North Today and search', async () => {
  const fixture = build();
  const { actors, companyId } = fixture;
  const before = await fetchAll(fixture, actors.northManager);
  const extra = addDealFor(fixture.db, companyId, actors.southBanker, 'South extra deal');
  fixture.db.prepare('UPDATE deals SET amount_cents = 4200000 WHERE id = ?').run(extra);
  const after = await fetchAll(fixture, actors.northManager);
  assert.notDeepEqual(after['/search?q=deal'], before['/search?q=deal']);
  assert.match(after['/search?q=deal']?.text ?? '', /South extra deal/);
  assert.notDeepEqual(after['/'], before['/']);
});

test('a walled loan number finds nothing and never jumps to the loan', async () => {
  const fixture = build();
  eastChanges(fixture);
  const lookup = ['/search?q=EASTLOAN-9', '/search?q=NORTHLOAN-1'];
  const pages = await crawl(fixture.db, fixture.actors.northBanker, lookup);
  assert.equal(pages['/search?q=EASTLOAN-9']?.status, 200);
  assert.match(pages['/search?q=EASTLOAN-9']?.text ?? '', /No results/);
  assert.equal(pages['/search?q=NORTHLOAN-1']?.status, 303);
  const east = await crawl(fixture.db, fixture.actors.eastBanker, lookup);
  assert.equal(east['/search?q=EASTLOAN-9']?.status, 303);
});

test('Today figures and the nav badge leave out work in a unit the viewer cannot see', () => {
  const fixture = build();
  const { db, actors, units } = fixture;
  const north = actors.northBanker;
  assert.equal(navCounts(db, north, configuredToday()).overdueTasks, 1);
  db.prepare("UPDATE tasks SET unit_id = ? WHERE title = 'North late'").run(units.east);
  assert.equal(navCounts(db, north, configuredToday()).overdueTasks, 0);
  assert.equal(navCounts(db, actors.eastBanker, configuredToday()).overdueTasks, 1);
  assert.equal(openDealTotals(db, sightOf(db, north), north.id).count, 1);
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, fixture.deals.north);
  assert.equal(openDealTotals(db, sightOf(db, north), north.id).count, 0);
});

test('every scoped read on Today, search, directory and the nav carries the sight marker', async () => {
  const fixture = build();
  const { db, actors } = fixture;
  const found = await unguardedSql(db, async () => {
    await fetchAll(fixture, actors.northManager);
    await fetchAll(fixture, actors.northBanker);
  });
  // Sequence, prospect and vendor Today sections belong to their own slices.
  const foreign = /sequence_enrollments|FROM sequences|prospect_lists|deal_vendors/;
  assert.deepEqual(
    found.filter((sql) => !foreign.test(sql)),
    [],
  );
});
