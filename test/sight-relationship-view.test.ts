import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { pipelineId } from './deal-helpers.ts';
import { run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';
import { LOAN_HEADER, LOAN_VIEW, command, scalar, setup, sync } from './tableau-harness.ts';
import { actorOf } from './tableau-report-kit.ts';

/** Pages with the per-session tokens blanked, so two crawls compare byte for byte. */
function stable(crawls: unknown): unknown {
  return JSON.parse(
    JSON.stringify(crawls)
      .replaceAll(/name=\\"(_csrf|idempotencyKey)\\" value=\\"[0-9a-f-]+\\"/g, 'token')
      .replaceAll(/suggest-(\w+)-\d+/g, 'suggest-$1'),
  );
}

test("East's calls, deals and relationships change nothing North sees on Today, Companies or the merge preview", async () => {
  const { db, actors, companyId } = buildTeams();
  db.prepare('UPDATE companies SET owner_id = ?, tier = ? WHERE id = ?').run(
    actors.northBanker.id,
    'a',
    companyId,
  );
  const other = run(db, actors.northBanker, 'company.create', { legalName: 'Other Shared Co' });
  const paths = [
    '/',
    '/?scope=team',
    '/companies?due=1&owner=',
    `/companies/${companyId}`,
    `/companies/${companyId}/prep`,
    `/companies/${other.id}/merge?into=${companyId}`,
    '/reports/cross-sell?owner=',
    '/reports/cross-sell.csv?owner=',
    '/boards/relationships?owner=',
  ];
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
  const occurredAt = `${addDays(configuredToday(), -1)}T09:00`;
  run(db, actors.eastBanker, 'activity.log', {
    kind: 'call',
    companyId,
    occurredAt,
    subject: 'East call',
  });
  run(db, actors.eastBanker, 'deal.startRelationship', {
    companyId,
    name: 'East secret relationship',
  });
  run(db, actors.eastBanker, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, 'cards'),
    product: 'merchant_processing',
    name: 'East terminals',
    requestedAmountCents: 987_654_00,
  });
  const after = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
  assert.deepEqual(stable(after), stable(before));
  const east = await crawl(db, actors.eastManager, [
    `/companies/${other.id}/merge?into=${companyId}`,
  ]);
  assert.match(Object.values(east)[0]?.text ?? '', /East secret relationship|Shared Co/);
});

test('a walled person is never named on a team, and being on a team grants no sight', async () => {
  const { db, actors, companyId, deals } = buildTeams();
  const add = () =>
    run(db, actors.northBanker, 'companyTeam.add', {
      companyId,
      userId: actors.eastBanker.id,
      role: 'secondary_banker',
    });
  assert.equal(statusOf(add), 404);
  run(db, actors.eastManager, 'companyTeam.add', {
    companyId,
    userId: actors.eastBanker.id,
    role: 'secondary_banker',
  });
  run(db, actors.northManager, 'companyTeam.add', {
    companyId,
    userId: actors.northBanker.id,
    role: 'branch_contact',
  });
  const path = `/companies/${companyId}`;
  const north = await crawl(db, actors.northBanker, [path, `/deals/${deals.east}`]);
  const card = /<h2>Relationship team[\s\S]*?<\/section>/.exec(north[path]?.text ?? '')?.[0] ?? '';
  assert.match(card, /north-banker/);
  assert.match(card, /Branch contact/);
  assert.doesNotMatch(card, /east-banker/);
  assert.doesNotMatch(card, /· Secondary banker/);
  const strip =
    /<dl class="relationship-strip"[\s\S]*?<\/dl>/.exec(north[path]?.text ?? '')?.[0] ?? '';
  assert.match(strip, /1 person/);
  assert.equal(north[`/deals/${deals.east}`]?.status, 404);
});

test('a walled loan held in Tableau reaches no other team through holdings, prep or cross-sell', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const special = 'SA-2001,x,Tom Reyes,"$987,654.00",9,2027-01-01';
  await sync(demo, demo.loanId, { [LOAN_VIEW]: [LOAN_HEADER, special].join('\n') });
  command(demo, 'holdingColumn.map', {
    feedId: demo.loanId,
    columnKey: 'outstanding_balance',
    family: 'cards',
  });
  const company = String(
    scalar(demo.db, "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'"),
  );
  const name = String(scalar(demo.db, 'SELECT legal_name FROM companies WHERE id = ?', company));
  const report = '/reports/cross-sell?owner=&family=cards';
  const paths = [`/companies/${company}`, `/companies/${company}/prep`, report];
  const priya = await crawl(demo.db, actorOf(demo.db, 'priya'), paths);
  const renee = await crawl(demo.db, actorOf(demo.db, 'renee'), paths);
  for (const path of paths) {
    assert.doesNotMatch(priya[path]?.text ?? '', /987,654/, path);
  }
  assert.match(renee[`/companies/${company}`]?.text ?? '', /Outstanding balance: \$987,654\.00/);
  // Priya does not see the walled holding, so the company is a cards gap for her and not for Renee.
  assert.match(priya[report]?.text ?? '', new RegExp(name));
  assert.doesNotMatch(renee[report]?.text ?? '', new RegExp(`>${name}<`));
});
