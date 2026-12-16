import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { searchEverything } from '../src/http/pages/search.ts';
import { goToHits } from '../src/http/pages/search-more.ts';
import { recentRecords } from '../src/http/recents.ts';
import { addCompany } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { addDealFor, buildTeams } from './sight-harness.ts';

function world() {
  const fixture = buildTeams();
  const { db, actors, companyId } = fixture;
  const banker = actors.northBanker;
  db.prepare(
    "UPDATE companies SET city = 'Cedar Falls', state = 'IA', lifecycle = 'member', owner_id = ? WHERE id = ?",
  ).run(banker.id, companyId);
  run(db, banker, 'contact.create', {
    firstName: 'Ruth',
    lastName: 'Okafor',
    title: 'CFO',
    phone: '319-555-0142',
    companyId,
    role: 'cfo',
  });
  return { ...fixture, banker };
}

function detailsFor(fixture: ReturnType<typeof world>, text: string, actor = fixture.banker) {
  const groups = searchEverything(fixture.db, actor, sightOf(fixture.db, actor), text);
  return Object.fromEntries(
    groups.map((group) => [group.label, group.hits.map((hit) => `${hit.title} | ${hit.detail}`)]),
  );
}

test('hits carry the context a banker needs to pick the right one', () => {
  const fixture = world();
  const { db, banker, companyId, deals } = fixture;
  db.prepare('UPDATE deals SET amount_cents = 62000000 WHERE id = ?').run(deals.north);
  run(db, banker, 'loan.create', {
    borrowerCompanyId: companyId,
    product: 'term_loan',
    originalAmountCents: 50_000_000,
    loanNumber: 'DL-7001',
    status: 'booked',
    maturityOn: '2029-03-01',
  });
  run(db, banker, 'task.create', {
    title: 'Call about renewal',
    dealId: deals.north,
    dueOn: '2026-12-20',
  });
  const company = detailsFor(fixture, 'Shared Co').Companies?.[0] ?? '';
  assert.equal(
    company,
    'Shared Co | Cedar Falls, IA · Member · Relationship manager: north-banker',
  );
  assert.deepEqual(detailsFor(fixture, 'Ruth Okafor').Contacts, [
    'Ruth Okafor | CFO at Shared Co · 319-555-0142',
  ]);
  assert.match(
    detailsFor(fixture, 'North deal').Deals?.[0] ?? '',
    /^North deal \| Shared Co · [^·]+ · \$620,000 · Owner: north-banker$/,
  );
  assert.deepEqual(detailsFor(fixture, 'DL-7001').Loans, [
    'DL-7001 | Shared Co · Balance $500,000.00 · Matures Mar 1, 2029',
  ]);
  assert.deepEqual(detailsFor(fixture, 'renewal').Tasks, [
    'Call about renewal | Due Dec 20, 2026 · For North deal',
  ]);
});

test('Go to finds pages and reports by name, only those the role may open', () => {
  const banker = goToHits('banker', 'forecast').map((hit) => hit.href);
  assert.deepEqual(banker, ['/reports/forecast']);
  assert.deepEqual(
    goToHits('banker', 'pipeline boards').map((hit) => hit.href),
    ['/boards'],
  );
  assert.deepEqual(goToHits('banker', 'executive'), []);
  assert.deepEqual(goToHits('banker', 'tableau drift'), []);
  assert.deepEqual(
    goToHits('manager', 'executive').map((hit) => hit.href),
    ['/reports/summary'],
  );
  assert.deepEqual(
    goToHits('manager', 'tableau drift').map((hit) => hit.href),
    ['/reports/tableau-drift'],
  );
  assert.ok(goToHits('admin', 'imports').some((hit) => hit.href === '/admin/imports'));
  assert.ok(!goToHits('manager', 'imports').some((hit) => hit.href === '/admin/imports'));
});

test('prospect lists are found only by their team; vendors are found by everyone', () => {
  const fixture = world();
  const { db, actors } = fixture;
  run(db, actors.northBanker, 'prospectList.create', { name: 'Dental practices north' });
  run(db, actors.eastBanker, 'prospectList.create', { name: 'Dental workouts east' });
  const vendorCompany = addCompany(db, 'Prairie Appraisal Group');
  run(db, actors.northManager, 'vendor.create', {
    companyId: vendorCompany,
    categories: ['appraiser'],
    status: 'approved',
  });
  const north = detailsFor(fixture, 'dental')['Prospecting lists'] ?? [];
  assert.deepEqual(north, ['Dental practices north | 0 entries · Owner: north-banker']);
  const east = detailsFor(fixture, 'dental', actors.eastBanker)['Prospecting lists'] ?? [];
  assert.deepEqual(east, ['Dental workouts east | 0 entries · Owner: east-banker']);
  assert.deepEqual(detailsFor(fixture, 'prairie').Vendors, [
    'Prairie Appraisal Group | Approved · Appraiser',
  ]);
});

test('a search that finds nothing gives advice and New links that carry the query', async () => {
  const fixture = world();
  const { db, banker, actors } = fixture;
  const client = await startClient(db);
  try {
    const page = (await client.get(banker, '/search?q=Juniper+Kiln')).text;
    assert.match(page, /No results for "Juniper Kiln"/);
    assert.match(page, /You only see records\s+your\s+team\s+can\s+see/);
    assert.match(page, /href="\/companies\/new\?legalName=Juniper\+Kiln"/);
    assert.match(page, /href="\/contacts\/new\?firstName=Juniper&amp;lastName=Kiln"/);
    const analyst = (await client.get(actors.northAnalyst, '/search?q=Juniper+Kiln')).text;
    assert.doesNotMatch(analyst, /companies\/new\?/);
    const company = (await client.get(banker, '/companies/new?legalName=Juniper+Kiln')).text;
    assert.match(
      company,
      /name="legalName"[^>]*value="Juniper Kiln"|value="Juniper Kiln"[^>]*name="legalName"/,
    );
    const contact = (await client.get(banker, '/contacts/new?firstName=Juniper&lastName=Kiln'))
      .text;
    assert.match(contact, /value="Juniper"/);
    assert.match(contact, /value="Kiln"/);
  } finally {
    client.close();
  }
});

test('recents and search never show a record behind the wall', async () => {
  const fixture = world();
  const { db, banker, companyId, units, deals } = fixture;
  const walled = addDealFor(db, companyId, banker, 'Quarry workout plan');
  const client = await startClient(db);
  try {
    for (const path of [`/deals/${deals.north}`, `/deals/${walled}`, `/companies/${companyId}`]) {
      assert.equal((await client.get(banker, path)).status, 200, path);
    }
    // The deal moves to Special Assets after the banker opened it.
    db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.east, walled);
    const titles = recentRecords(db, banker).map((link) => link.title);
    assert.deepEqual(titles, ['Shared Co', 'North deal']);
    const empty = (await client.get(banker, '/search')).text;
    assert.match(empty, /Recent<\/h2>|Recent</);
    assert.match(empty, /North deal/);
    assert.doesNotMatch(empty, /Quarry workout plan/);
    assert.doesNotMatch(empty, new RegExp(walled));
    const found = await client.get(banker, '/search?q=Quarry');
    assert.match(found.text, /No results/);
    assert.doesNotMatch(found.text, /Quarry workout plan<\/a>/);
    const east = await client.get(fixture.actors.eastBanker, '/search');
    assert.doesNotMatch(east.text, /North deal|Quarry workout plan/);
  } finally {
    client.close();
  }
});
