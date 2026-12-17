import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, ANALYST, BANKER, run, statusOf } from './helpers.ts';
import { csvLines, makeDeal, reader, start } from './reports-harness.ts';

const WIDE = 'from=2000-01-01&to=2099-12-31';

test('a deal lost to Regional Bank A is counted by lender; archiving the lender keeps it readable', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const lender = run(db, ADMIN, 'choice.add', { list: 'competitor', label: 'Regional Bank A' });
    const first = makeDeal(db, 'First');
    const lose = { lostReason: 'chose_another_lender', lostCompetitor: 'regional_bank_a' };
    run(db, BANKER, 'deal.lose', { id: first.id, ...lose }, 1);
    const second = makeDeal(db, 'Second');
    run(db, BANKER, 'deal.lose', { id: second.id, lostReason: 'chose_another_lender' }, 1);
    const third = makeDeal(db, 'Third');
    run(db, BANKER, 'deal.lose', { id: third.id, lostReason: 'withdrew' }, 1);
    const get = reader(harness, ANALYST);
    const section = `/reports/conversion.csv?${WIDE}&section=lost-competitors`;
    const rows = csvLines((await get(section)).text);
    assert.deepEqual(rows.slice(1), [
      ['Not recorded', '1', '50.00'],
      ['Regional Bank A', '1', '50.00'],
    ]);
    run(db, ADMIN, 'choice.archive', { id: lender.id }, 1);
    const after = csvLines((await get(section)).text);
    assert.ok(
      after.some((cells) => cells[0] === 'Regional Bank A'),
      'the label stays',
    );
    const page = await get(`/deals/${first.id}`);
    assert.match(page.text, /Lost to/);
    assert.match(page.text, /Regional Bank A/);
    const fourth = makeDeal(db, 'Fourth');
    assert.equal(
      statusOf(() => run(db, BANKER, 'deal.lose', { id: fourth.id, ...lose }, 1)),
      400,
      'an archived lender cannot be chosen on a new loss',
    );
  } finally {
    harness.server.close();
  }
});

test('lender only with the matching reason; reopen clears it', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Only');
    const wrong = { id: deal.id, lostReason: 'withdrew', lostCompetitor: 'another_bank' };
    assert.equal(
      statusOf(() => run(db, BANKER, 'deal.lose', wrong, 1)),
      400,
    );
    const right = { ...wrong, lostReason: 'chose_another_lender' };
    run(db, BANKER, 'deal.lose', right, 1);
    const stage = db
      .prepare(
        `SELECT s.id FROM pipeline_stages s JOIN deals d ON d.pipeline_id = s.pipeline_id
         WHERE d.id = ? AND s.kind = 'open' ORDER BY s.position LIMIT 1`,
      )
      .get(deal.id) as { id: string };
    run(db, ADMIN, 'deal.reopen', { id: deal.id, stageId: stage.id }, 2);
    const row = db.prepare('SELECT lost_competitor FROM deals WHERE id = ?').get(deal.id) as {
      lost_competitor: string | null;
    };
    assert.equal(row.lost_competitor, null);
  } finally {
    harness.server.close();
  }
});

test('the Mark lost page offers the lenders from the admin list', async () => {
  const harness = await start();
  try {
    const deal = makeDeal(harness.db, 'Form');
    const page = await reader(harness, BANKER)(`/deals/${deal.id}/lose`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Which lender \(if they chose another lender\)/);
    assert.match(page.text, /<option value="another_credit_union"/);
  } finally {
    harness.server.close();
  }
});
