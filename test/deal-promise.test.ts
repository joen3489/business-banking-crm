import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { PROMISE_ACTOR, promiseKey } from '../src/commands/deal-promise.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { sweepPromises } from '../src/promises/runner.ts';
import { run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const TODAY = '2026-12-17';
const AS_OF = '2026-12-12T06:15:00.000Z';

/** A Tableau feed with a deposits column and one row for the company, written with direct SQL. */
function addDeposits(db: DatabaseSync, companyId: string, dollars: number): void {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO tableau_feeds (id, name, view_id, view_name, key_column, key_kind, created_by,
       created_at, updated_at)
     VALUES ('feed-1', 'Commercial book of business', 'v', 'Book', 'Member', 'member_number', 'test', ?1, ?1)`,
  ).run(AS_OF);
  db.prepare(
    `INSERT INTO tableau_columns (id, feed_id, source_name, column_key, label, kind, position, is_deposits)
     VALUES ('col-1', 'feed-1', 'Deposits', 'deposits', 'Deposits', 'money', 0, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO tableau_rows (id, feed_id, key_text, key_display, company_id, row_sha,
       source_record_id, last_seen_run_id, last_seen_at, created_at, updated_at)
     VALUES ('row-1', 'feed-1', '1001', '1001', ?1, 'sha', 'src', 'run', ?2, ?2, ?2)`,
  ).run(companyId, AS_OF);
  db.prepare(
    `INSERT INTO client_facts (feed_id, company_id, row_key, column_key, value_text, sort_value,
       as_of, updated_at)
     VALUES ('feed-1', ?1, '1001', 'deposits', ?2, ?3, ?4, ?4)`,
  ).run(companyId, `$${dollars}`, dollars * 100, AS_OF);
  db.exec('PRAGMA foreign_keys = ON');
}

function promisedDeal(bookedDaysAgo: number) {
  const teams = buildTeams();
  const { db, actors, deals, companyId } = teams;
  run(
    db,
    actors.northBanker,
    'deal.setPromise',
    {
      id: deals.north,
      expectedDepositsCents: 25_000_000,
      expectedTreasury: ['treasury_management'],
    },
    1,
  );
  run(db, actors.northBanker, 'loan.create', {
    borrowerCompanyId: companyId,
    dealId: deals.north,
    product: 'term_loan',
    originalAmountCents: 50_000_000,
    loanNumber: 'NORTH-LOAN-9',
    status: 'booked',
    originatedOn: addDays(TODAY, -bookedDaysAgo),
  });
  return teams;
}

function promiseTasks(db: DatabaseSync, dealId: string) {
  return db.prepare('SELECT * FROM tasks WHERE system_key = ?').all(promiseKey(dealId)) as {
    title: string;
    notes: string;
    owner_id: string;
  }[];
}

test('90 days after booking, deposits short of the promise open one task citing both figures', () => {
  const teams = promisedDeal(95);
  const { db, deals, actors, companyId } = teams;
  addDeposits(db, companyId, 40_000);
  assert.equal(sweepPromises(db, TODAY), true);
  const tasks = promiseTasks(db, deals.north);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.owner_id, actors.northBanker.id);
  assert.equal(tasks[0]!.title, 'Promised deposits not in yet: Shared Co');
  assert.match(tasks[0]!.notes, /expected \$250,000 in deposits/);
  assert.match(
    tasks[0]!.notes,
    /Tableau shows \$40,000 \(Tableau commercial book of business, as of Dec 12, 2026\)/,
  );
  assert.match(tasks[0]!.notes, /Treasury products expected: Cash management services/);
  assert.equal(sweepPromises(db, addDays(TODAY, 1)), false, 'it opens once');
  assert.equal(promiseTasks(db, deals.north).length, 1);
});

test('no task before 90 days, when deposits arrived, or with no deposits column', () => {
  const early = promisedDeal(60);
  addDeposits(early.db, early.companyId, 40_000);
  assert.equal(sweepPromises(early.db, TODAY), false);
  const met = promisedDeal(120);
  addDeposits(met.db, met.companyId, 300_000);
  assert.equal(sweepPromises(met.db, TODAY), false);
  const blind = promisedDeal(120);
  assert.equal(sweepPromises(blind.db, TODAY), false);
  assert.equal(promiseTasks(blind.db, blind.deals.north).length, 0);
});

test('only lending deals take a promise, and only the system runs the check', () => {
  const { db, actors, deals } = buildTeams();
  db.prepare("UPDATE deals SET product = 'deposits' WHERE id = ?").run(deals.north);
  assert.equal(
    statusOf(() =>
      run(
        db,
        actors.northBanker,
        'deal.setPromise',
        { id: deals.north, expectedDepositsCents: 1 },
        1,
      ),
    ),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, { ...PROMISE_ACTOR, id: 'test-admin' }, 'deal.promiseSweep', { today: TODAY }),
    ),
    403,
  );
});

test("the promise card shows on the deal page; another team's promise reaches no North page", async () => {
  const teams = promisedDeal(95);
  const { db, actors, deals } = teams;
  run(
    db,
    actors.eastBanker,
    'deal.setPromise',
    { id: deals.east, expectedDepositsCents: 77_700_000 },
    1,
  );
  const north = `/deals/${deals.north}`;
  const pages = await crawl(db, actors.northManager, [north, `/deals/${deals.east}`, '/pipeline']);
  assert.match(pages[north]!.text, /Promised relationship/);
  assert.match(pages[north]!.text, /\$250,000/);
  for (const page of Object.values(pages)) {
    assert.doesNotMatch(page.text, /\$777,000/);
  }
});
