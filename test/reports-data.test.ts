import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { addDays } from '../src/domain/key-dates.ts';
import { configuredToday } from '../src/dates.ts';
import { addCompany, pipelineId, stageId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, run } from './helpers.ts';
import { addLoan, csvLines, makeDeal, reader, start } from './reports-harness.ts';

const WIDE = 'from=2000-01-01&to=2099-12-31';

function setCreated(db: DatabaseSync, id: string, day: string): void {
  db.prepare('UPDATE deals SET created_at = ? WHERE id = ?').run(`${day}T12:00:00.000Z`, id);
}

test('conversion: win rate, average and median days, and lost reasons on a fixture', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const dealsByDays: Array<[number, 'won' | 'lost']> = [
      [10, 'won'],
      [20, 'won'],
      [60, 'won'],
      [30, 'lost'],
    ];
    for (const [index, [days, outcome]] of dealsByDays.entries()) {
      const deal = makeDeal(db, `Deal ${index}`);
      setCreated(db, deal.id, '2026-01-01');
      const closedOn = addDays('2026-01-01', days);
      if (outcome === 'won') {
        run(db, BANKER, 'deal.win', { id: deal.id, closedOn }, 1);
      } else {
        run(
          db,
          BANKER,
          'deal.lose',
          { id: deal.id, lostReason: 'chose_another_lender', closedOn },
          1,
        );
      }
    }
    const get = reader(harness, ANALYST);
    const main = csvLines((await get(`/reports/conversion.csv?${WIDE}`)).text);
    const row = main.find((cells) => cells[0] === 'Commercial lending') ?? [];
    // created, won, lost, win rate %, average days, median days
    assert.deepEqual(row.slice(1), ['4', '3', '1', '75.00', '30', '25']);
    const reasons = csvLines(
      (await get(`/reports/conversion.csv?${WIDE}&section=lost-reasons`)).text,
    );
    assert.deepEqual(reasons[1], ['Chose another lender', '1', '100.00']);
    const narrow = csvLines(
      (await get('/reports/conversion.csv?from=2026-01-01&to=2026-01-15')).text,
    );
    assert.deepEqual(narrow.find((cells) => cells[0] === 'Commercial lending')?.slice(1, 4), [
      '4',
      '1',
      '0',
    ]);
  } finally {
    harness.server.close();
  }
});

test('cycle time averages the days a deal spent in each stage', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Slow');
    run(
      db,
      BANKER,
      'deal.move',
      { id: deal.id, stageId: stageId(db, pipelineId(db), 'discovery') },
      1,
    );
    db.exec('DROP TRIGGER deal_events_no_update');
    db.prepare('UPDATE deal_events SET at = ? WHERE deal_id = ? AND kind = ?').run(
      '2026-03-01T00:00:00.000Z',
      deal.id,
      'created',
    );
    db.prepare('UPDATE deal_events SET at = ? WHERE deal_id = ? AND kind = ?').run(
      '2026-03-11T00:00:00.000Z',
      deal.id,
      'stage',
    );
    const csv = csvLines((await reader(harness, MANAGER)(`/reports/cycle-time.csv?${WIDE}`)).text);
    const lead = csv.find((cells) => cells[0] === 'Commercial lending' && cells[1] === 'Lead');
    assert.deepEqual(lead?.slice(2), ['1', '10']);
    const discovery = csv.find((cells) => cells[1] === 'Discovery');
    assert.equal(discovery?.[2], '1');
  } finally {
    harness.server.close();
  }
});

test('referrals count referred and won deals with booked loan balances', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const source = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Smith CPA' });
    const won = makeDeal(db, 'Referred win', { referralSourceId: source.id });
    makeDeal(db, 'Referred open', { referralSourceId: source.id });
    makeDeal(db, 'Unreferred');
    run(db, BANKER, 'deal.win', { id: won.id, closedAmountCents: 500_000 }, 1);
    addLoan(db, { dealId: won.id, balance: 420_000 });
    addLoan(db, { dealId: won.id, balance: 99, status: 'pending' });
    const csv = csvLines((await reader(harness, ANALYST)(`/reports/referrals.csv?${WIDE}`)).text);
    assert.equal(csv.length, 2);
    assert.deepEqual(csv[1], ['Smith CPA', 'CPA', '2', '1', '5000.00', '1', '4200.00']);
    const get = reader(harness, ANALYST);
    const unassigned = csvLines(
      (await get(`/reports/referrals.csv?${WIDE}&owner=unassigned`)).text,
    );
    assert.equal(unassigned.length, 1);
    const owned = csvLines((await get(`/reports/referrals.csv?${WIDE}&owner=${BANKER.id}`)).text);
    assert.equal(owned.length, 2);
  } finally {
    harness.server.close();
  }
});

test('maturities fall in 30, 60, 90 and 180 day buckets by officer', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const today = configuredToday();
    const days = [-5, 10, 30, 31, 75, 150, 181];
    for (const offset of days) {
      addLoan(db, { officerId: BANKER.id, maturityOn: addDays(today, offset) });
    }
    addLoan(db, { officerId: OTHER_BANKER.id, reviewOn: addDays(today, 45) });
    addLoan(db, { officerId: BANKER.id, maturityOn: addDays(today, 5), status: 'pending' });
    const get = reader(harness, ANALYST);
    const maturities = csvLines((await get('/reports/maturities.csv')).text);
    assert.deepEqual(maturities[1], ['Test Banker', '', '1', '2', '1', '1', '1']);
    const reviews = csvLines((await get('/reports/maturities.csv?section=reviews')).text);
    assert.deepEqual(reviews[1], ['Other Banker', '', '0', '0', '1', '0', '0']);
    const loans = csvLines((await get('/reports/maturities.csv?section=loans')).text);
    assert.equal(loans.length, 1 + 6 + 1);
    const mine = csvLines((await get(`/reports/maturities.csv?owner=${OTHER_BANKER.id}`)).text);
    assert.equal(mine.length, 1);
    const reviewsOnly = csvLines(
      (await get(`/reports/maturities.csv?section=reviews&owner=${OTHER_BANKER.id}`)).text,
    );
    assert.equal(reviewsOnly.length, 2);
  } finally {
    harness.server.close();
  }
});

test('activity counts per banker, with bankers limited to their own row', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const today = configuredToday();
    const companyId = addCompany(db, 'Logged Co');
    const link = { companyId };
    run(db, BANKER, 'activity.log', { kind: 'call', subject: 'Called', ...link });
    run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Noted', ...link });
    run(db, OTHER_BANKER, 'activity.log', { kind: 'meeting', subject: 'Met', ...link });
    const done = run(db, BANKER, 'task.create', {
      title: 'Do it',
      type: 'other',
      ownerId: BANKER.id,
    });
    run(db, BANKER, 'task.complete', { id: done.id }, 1);
    const deal = makeDeal(db, 'Won one');
    run(db, BANKER, 'deal.win', { id: deal.id }, 1);
    db.prepare('UPDATE deals SET owner_id = ? WHERE id = ?').run(BANKER.id, deal.id);
    const range = `from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
    const csv = csvLines((await reader(harness, MANAGER)(`/reports/activity.csv?${range}`)).text);
    const mine = csv.find((cells) => cells[0] === 'Test Banker');
    // calls, meetings, emails, notes, tasks completed, deals created, deals won, prospects worked, new pipeline
    assert.deepEqual(mine?.slice(1), ['1', '0', '0', '1', '1', '1', '1', '0', '1000.00', '0']);
    assert.deepEqual(csv.find((cells) => cells[0] === 'Other Banker')?.slice(1, 3), ['0', '1']);
    const own = csvLines(
      (await reader(harness, OTHER_BANKER)(`/reports/activity.csv?${range}`)).text,
    );
    assert.equal(own.length, 2);
    assert.equal(own[1]?.[0], 'Other Banker');
    const past = csvLines(
      (await reader(harness, MANAGER)('/reports/activity.csv?from=2000-01-01&to=2000-02-01')).text,
    );
    assert.deepEqual(past.find((cells) => cells[0] === 'Test Banker')?.slice(1), [
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0.00',
      '0',
    ]);
  } finally {
    harness.server.close();
  }
});
