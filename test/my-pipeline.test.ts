import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { sightOf } from '../src/auth/sight.ts';
import { changesSinceLastWeek } from '../src/http/pages/my-pipeline-changes.ts';
import {
  groupByStage,
  myPipelineDeals,
  stuckReasonsOf,
  totalsOf,
} from '../src/http/pages/my-pipeline-data.ts';
import { myPipelinePage } from '../src/http/pages/my-pipeline.ts';
import { hashedStylesheet } from '../src/http/static-assets.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';
import { buildTeams, crawl, unguardedSql } from './sight-harness.ts';
import type { Page } from './sight-harness.ts';

const TODAY = '2026-12-10';
const LAST_WEEK = '2026-11-30';

function makeDeal(db: DatabaseSync, name: string, cents: number, stage = 'lead') {
  const created = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: cents,
  });
  if (stage !== 'lead') {
    const stageIdOfKey = stageId(db, pipelineId(db), stage);
    run(db, BANKER, 'deal.move', { id: created.id, stageId: stageIdOfKey }, 1);
  }
  return created.id;
}

test('open deals group by stage in pipeline order with count, amount and weighted subtotals', () => {
  const db = freshDatabase();
  makeDeal(db, 'Alpha', 100_000);
  makeDeal(db, 'Bravo', 200_000);
  makeDeal(db, 'Charlie', 300_000, 'discovery');
  const deals = myPipelineDeals(db, sightOf(db, BANKER), BANKER.id);
  const groups = groupByStage(deals);
  assert.deepEqual(
    groups.map((group) => [group.title, group.totals]),
    [
      ['Lead', { count: 2, amount: 300_000, weighted: 30_000 }],
      ['Discovery', { count: 1, amount: 300_000, weighted: 60_000 }],
    ],
  );
  assert.deepEqual(totalsOf(deals), { count: 3, amount: 600_000, weighted: 90_000 });
  const html = myPipelinePage(db, BANKER, TODAY, {
    ownerId: BANKER.id,
    title: 'My pipeline',
    canPick: false,
  }).toString();
  // Each stage's totals are the table's last row: count and amount under their columns, then weighted.
  assert.match(
    html,
    /<tr class="total">\s*<td colspan="2"><strong>Total \(2 deals\)<\/strong><\/td>\s*<td class="r-end"><strong>\$3,000<\/strong>[\s\S]*?Weighted[\s\S]*?<strong>\$300<\/strong>/,
  );
  assert.match(html, /3 deals, \$6,000, weighted \$900/);
  assert.ok(html.indexOf('Lead') < html.indexOf('Discovery'));
});

test('a deal with no next step is flagged stuck, with the reason', () => {
  const db = freshDatabase();
  makeDeal(db, 'Quiet', 100_000);
  db.prepare("UPDATE deals SET created_at = '2020-01-01T00:00:00.000Z'").run();
  const [deal] = myPipelineDeals(db, sightOf(db, BANKER), BANKER.id);
  assert.ok(deal);
  assert.ok(stuckReasonsOf(deal, TODAY).includes('No next step'));
});

function seedWeek(db: DatabaseSync, week: string, dealId: string, values: Record<string, unknown>) {
  const deal = db.prepare('SELECT * FROM deals WHERE id = ?').get(dealId) as Record<
    string,
    unknown
  >;
  const row = { ...deal, ...values };
  db.prepare(
    `INSERT INTO deal_snapshots (week_of, deal_id, unit_id, owner_id, stage_id, amount_cents,
       probability_bps, forecast_category, expected_close_on, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    week,
    dealId,
    row.unit_id as string,
    row.owner_id as string,
    row.stage_id as string,
    row.amount_cents as number,
    row.probability_bps as number,
    row.forecast_category as string,
    (row.expected_close_on as string | null) ?? null,
    `${week}T07:00:00.000Z`,
  );
}

test('changed since last week lists new, stage moves, amounts, won, lost and slipped dates', () => {
  const db = freshDatabase();
  const lead = stageId(db, pipelineId(db), 'lead');
  const moved = makeDeal(db, 'Moved', 100_000, 'discovery');
  const bigger = makeDeal(db, 'Bigger', 100_000);
  const slipped = makeDeal(db, 'Slipped', 100_000);
  const won = makeDeal(db, 'Won', 100_000);
  const lost = makeDeal(db, 'Lost', 100_000);
  const steady = makeDeal(db, 'Steady', 100_000);
  db.prepare("UPDATE deals SET expected_close_on = '2026-12-15'").run();
  for (const id of [moved, bigger, slipped, won, lost, steady]) {
    seedWeek(db, LAST_WEEK, id, id === moved ? { stage_id: lead } : {});
  }
  seedWeek(db, '2026-12-07', steady, { amount_cents: 1 });
  makeDeal(db, 'Fresh', 100_000);
  db.prepare("UPDATE deals SET expected_close_on = '2026-12-31' WHERE id = ?").run(slipped);
  db.prepare('UPDATE deals SET amount_cents = 150000 WHERE id = ?').run(bigger);
  run(db, BANKER, 'deal.win', { id: won }, 1);
  run(db, BANKER, 'deal.lose', { id: lost, lostReason: 'withdrew' }, 1);
  const found = changesSinceLastWeek(db, sightOf(db, BANKER), BANKER.id, TODAY);
  assert.equal(found.week, LAST_WEEK);
  assert.deepEqual(
    found.changes.map((item) => `${item.kind}|${item.name}|${item.detail}`),
    [
      'New|Fresh|$1,000',
      'Moved stage|Moved|Lead to Discovery',
      'Amount changed|Bigger|$1,000 to $1,500',
      'Won|Won|$1,000',
      'Lost|Lost|$1,000',
      'Close date slipped|Slipped|Dec 15, 2026 to Dec 31, 2026',
    ],
  );
});

test('with no weekly snapshot the page says so', () => {
  const db = freshDatabase();
  const found = changesSinceLastWeek(db, sightOf(db, BANKER), BANKER.id, TODAY);
  assert.deepEqual(found, { week: null, changes: [] });
  const html = myPipelinePage(db, BANKER, TODAY, {
    ownerId: BANKER.id,
    title: 'My pipeline',
    canPick: false,
  }).toString();
  assert.match(html, /Changed since last week/);
  assert.match(html, /No weekly snapshot/);
});

function teamsWithSnapshots() {
  const fixture = buildTeams();
  const { db, deals } = fixture;
  const lead = stageId(db, pipelineId(db), 'lead');
  for (const id of Object.values(deals)) {
    seedWeek(db, LAST_WEEK, id, { stage_id: lead, amount_cents: 1 });
  }
  return fixture;
}

const textOf = (page: Page | undefined) => page?.text ?? '';

test('sight: a manager cannot pick a banker outside their teams, and walled deals never show', async () => {
  const fixture = teamsWithSnapshots();
  const { db, actors } = fixture;
  const pages = await crawl(db, actors.northManager, [
    `/pipeline?owner=${actors.eastBanker.id}`,
    `/pipeline?owner=${crypto.randomUUID()}`,
    '/pipeline?owner=team',
    `/pipeline?owner=${actors.southBanker.id}`,
  ]);
  const [walled, missing, team, south] = Object.values(pages);
  assert.equal(walled?.status, 404);
  assert.equal(textOf(walled), textOf(missing));
  assert.equal(team?.status, 200);
  assert.match(textOf(team), /North deal/);
  assert.match(textOf(team), /South deal/);
  assert.doesNotMatch(textOf(team), /East/);
  assert.match(textOf(south), /South deal/);
  assert.doesNotMatch(textOf(south), /North deal/);
});

test('sight: a banker sees only their own deals whatever the address asks, and every read is guarded', async () => {
  const fixture = teamsWithSnapshots();
  const { db, actors } = fixture;
  const pages = await crawl(db, actors.northBanker, [
    `/pipeline?owner=${actors.southBanker.id}`,
    '/pipeline?owner=team',
  ]);
  for (const page of Object.values(pages)) {
    assert.equal(page.status, 200);
    assert.match(page.text, /North deal/);
    assert.doesNotMatch(page.text, /South deal|East deal/);
  }
  const unguarded = await unguardedSql(db, () =>
    myPipelinePage(db, actors.northManager, TODAY, { ownerId: null, title: 'Team', canPick: true }),
  );
  assert.deepEqual(unguarded, []);
  const eastView = await crawl(db, actors.eastManager, ['/pipeline?owner=team']);
  assert.match(textOf(Object.values(eastView)[0]), /East deal/);
});

test('the page has a print stylesheet for letter paper with the navigation hidden', async () => {
  const fixture = buildTeams();
  const page = Object.values(await crawl(fixture.db, fixture.actors.northBanker, ['/pipeline']))[0];
  assert.match(page?.text ?? '', /class="mypipe"/);
  const css = hashedStylesheet().body ?? '';
  const print = css.slice(css.indexOf('/* My pipeline: the Thursday page'));
  assert.match(print, /@media print/);
  assert.match(print, /size: letter/);
  assert.match(print, /\.sidebar,[\s\S]*display: none !important/);
});

test('the nav links My pipeline, and a manager Today links Prepare for 1:1 per banker', async () => {
  const fixture = buildTeams();
  const { db, actors } = fixture;
  const banker = Object.values(await crawl(db, actors.northBanker, ['/']))[0];
  assert.match(banker?.text ?? '', /href="\/pipeline"[^>]*>[\s\S]*?My pipeline/);
  const manager = Object.values(await crawl(db, actors.northManager, ['/?scope=team']))[0];
  assert.match(manager?.text ?? '', new RegExp(`/pipeline\\?owner=${actors.northBanker.id}`));
  assert.match(manager?.text ?? '', /Prepare for 1:1/);
});
