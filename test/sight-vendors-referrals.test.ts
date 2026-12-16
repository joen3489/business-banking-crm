import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { dealReferralPanel } from '../src/http/pages/referral-panels.ts';
import { metricsBySource } from '../src/http/pages/referral-data.ts';
import { dealVendorsPanel } from '../src/http/pages/vendor-deal-panel.ts';
import { listOrders, overdueCount } from '../src/http/pages/vendor-data.ts';
import { scorecards } from '../src/http/pages/vendor-scorecard.ts';
import { buildTeams, crawl, steadyLogClock, unguardedSql } from './sight-harness.ts';
import { run, statusOf } from './helpers.ts';
import { makeVendor } from './vendor-helpers.ts';

const TODAY = '2026-12-10';

/** JSON replacer that blanks the log forms' prefilled current minute in page text. */
function clockFree(key: string, value: unknown): unknown {
  return key === 'text' && typeof value === 'string' ? steadyLogClock(value) : value;
}

/** Pages with the per-session tokens blanked, so two crawls compare byte for byte. */
function stable(crawls: unknown): unknown {
  return JSON.parse(
    JSON.stringify(crawls, clockFree)
      .replaceAll(/name=\\"(_csrf|idempotencyKey)\\" value=\\"[0-9a-f-]+\\"/g, 'token')
      .replaceAll(/suggest-(\w+)-\d+/g, 'suggest-$1'),
  );
}

function setup() {
  const fixture = buildTeams();
  const { db, actors, deals } = fixture;
  const vendor = makeVendor(db, 'Acme Appraisals');
  const engagements: Record<'north' | 'east', string> = { north: '', east: '' };
  for (const [key, banker, deal] of [
    ['north', actors.northBanker, deals.north],
    ['east', actors.eastBanker, deals.east],
  ] as const) {
    engagements[key] = run(db, banker, 'dealVendor.add', {
      dealId: deal,
      vendorId: vendor.vendorId,
      category: 'appraiser',
      orderedOn: '2026-10-01',
      feeCents: 50_000,
    }).id;
  }
  const source = run(db, actors.northBanker, 'referralSource.create', {
    kind: 'cpa',
    name: 'Lee CPA',
  });
  db.prepare(
    `UPDATE deals SET referral_source_id = ?, referred_on = '2026-11-01',
       status = CASE WHEN id = ? THEN 'won' ELSE status END,
       closed_amount_cents = CASE WHEN id = ? THEN 7000000 END,
       closed_on = CASE WHEN id = ? THEN '2026-11-20' END WHERE id IN (?, ?, ?)`,
  ).run(source.id, deals.east, deals.east, deals.east, deals.north, deals.south, deals.east);
  return { fixture, vendor, engagements, sourceId: source.id };
}

function paths(vendorCompanyId: string, sourceId: string, dealId: string): string[] {
  return [
    '/',
    '/vendors',
    '/vendors.csv',
    '/vendors/orders',
    '/vendors/orders?overdue=1',
    '/vendors/orders.csv',
    `/companies/${vendorCompanyId}`,
    `/deals/${dealId}`,
    '/referral-sources',
    '/referral-sources.csv',
    `/referral-sources/${sourceId}`,
  ];
}

test('scorecards, orders and referral metrics count only visible deals', () => {
  const { fixture, vendor, sourceId } = setup();
  const { db, actors } = fixture;
  const north = sightOf(db, actors.northBanker);
  const east = sightOf(db, actors.eastBanker);
  assert.equal(overdueCount(db, north, null, TODAY), 1);
  assert.equal(overdueCount(db, east, null, TODAY), 1);
  assert.equal(listOrders(db, north, { overdue: false, ownerId: null }, TODAY).length, 1);
  assert.equal(scorecards(db, north, TODAY).get(vendor.vendorId)?.engagements, 1);
  const northMetrics = metricsBySource(db, north, '2000-01-01').get(sourceId);
  assert.deepEqual([northMetrics?.referred, northMetrics?.won], [2, 0]);
  const eastMetrics = metricsBySource(db, east, '2000-01-01').get(sourceId);
  assert.deepEqual(
    [eastMetrics?.referred, eastMetrics?.won, eastMetrics?.wonCents],
    [1, 1, 7000000],
  );
});

test('a North viewer sees byte-identical vendor and referral pages while East works', async () => {
  const { fixture, vendor, sourceId } = setup();
  const { db, actors, deals } = fixture;
  const list = paths(vendor.companyId, sourceId, deals.north);
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = await Promise.all(viewers.map((viewer) => crawl(db, viewer, list)));
  assert.ok(before[0]?.['/vendors/orders']?.text.includes('North deal'));
  assert.ok(!before[0]?.['/vendors/orders']?.text.includes('East deal'));
  run(db, actors.eastBanker, 'dealVendor.add', {
    dealId: deals.east,
    vendorId: vendor.vendorId,
    category: 'environmental',
    orderedOn: '2026-09-01',
    feeCents: 99_000,
  });
  db.prepare(
    "UPDATE deals SET referred_on = '2026-12-01', status = 'won', closed_amount_cents = 1, closed_on = '2026-12-02' WHERE id = ?",
  ).run(deals.east);
  const after = await Promise.all(viewers.map((viewer) => crawl(db, viewer, list)));
  assert.deepEqual(stable(after), stable(before));
});

test('the same work by South changes North pages (positive control)', async () => {
  const { fixture, vendor, sourceId } = setup();
  const { db, actors, deals } = fixture;
  const list = paths(vendor.companyId, sourceId, deals.north);
  const before = await crawl(db, actors.northBanker, list);
  run(db, actors.southBanker, 'dealVendor.add', {
    dealId: deals.south,
    vendorId: vendor.vendorId,
    category: 'environmental',
    orderedOn: '2026-09-01',
  });
  const after = await crawl(db, actors.northBanker, list);
  assert.notEqual(after['/vendors/orders']?.text, before['/vendors/orders']?.text);
  assert.notEqual(after['/vendors.csv']?.text, before['/vendors.csv']?.text);
});

test('a hidden deal has no vendor or referral panel, and its engagements answer 404', () => {
  const { fixture, engagements } = setup();
  const { db, actors, deals } = fixture;
  assert.equal(dealVendorsPanel(db, actors.northBanker, deals.east), '');
  assert.equal(dealReferralPanel(db, actors.northBanker, deals.east), '');
  assert.notEqual(dealVendorsPanel(db, actors.northBanker, deals.north), '');
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'dealVendor.cancel', { id: engagements.east }, 1)),
    404,
  );
  const vendorId = (db.prepare('SELECT id FROM vendors').get() as { id: string }).id;
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'dealVendor.add', {
        dealId: deals.east,
        vendorId,
        category: 'appraiser',
      }),
    ),
    404,
  );
});

test('vendor and referral pages read scoped tables only through the helper', async () => {
  const { fixture, vendor, sourceId } = setup();
  const { db, actors, deals } = fixture;
  const list = paths(vendor.companyId, sourceId, deals.north);
  const found = await unguardedSql(db, () => crawl(db, actors.northBanker, list));
  assert.deepEqual(found, []);
});
