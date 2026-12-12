import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { canSee } from '../src/auth/scope.ts';
import { sightOf } from '../src/auth/sight.ts';
import {
  actorOf,
  activitiesSeen,
  clientRow,
  dealsSeen,
  nameOf,
  syncAll,
  table,
  visibleBalances,
} from './tableau-report-kit.ts';
import { scalar, setup } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

/** The Special Assets borrower, with a note logged against it by Renee (walled) and by Priya. */
function walledCompany(demo: Demo): string {
  const sql = "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'";
  const company = String(scalar(demo.db, sql));
  const stamp = new Date().toISOString();
  for (const key of ['renee', 'priya']) {
    const id = randomUUID();
    const by = actorOf(demo.db, key).id;
    const note = `INSERT INTO activities (id, kind, occurred_at, origin, created_by, created_at, updated_at)
      VALUES (?, 'note', ?, 'manual', ?, ?, ?)`;
    demo.db.prepare(note).run(id, stamp, by, stamp, stamp);
    const link = `INSERT INTO activity_links (id, activity_id, company_id, link_source, created_by, created_at)
      VALUES (?, ?, ?, 'manual', ?, ?)`;
    demo.db.prepare(link).run(randomUUID(), id, company, by, stamp);
  }
  return company;
}

/** The company's row in the clients table of Book of business, as each viewer reads it. */
async function rowsFor(demo: Demo, company: string) {
  const owner = String(
    scalar(
      demo.db,
      'SELECT coalesce(owner_id, ?) FROM companies WHERE id = ?',
      'unassigned',
      company,
    ),
  );
  const app = await startApp(demo);
  try {
    const read = async (key: string) => {
      const browser = await app.signIn(key);
      const path = `/reports/book-of-business.csv?section=clients&rm=${encodeURIComponent(owner)}`;
      const row = clientRow(
        table(await (await app.get(browser, path)).text()),
        nameOf(demo, company),
      );
      assert.ok(row, key);
      return row;
    };
    return { renee: await read('renee'), priya: await read('priya') };
  } finally {
    app.close();
  }
}

test('Book of business leaves a loan in a walled team out of Tableau sums for viewers who cannot see it', async () => {
  const demo = setup();
  await syncAll(demo);
  const { renee, priya } = await rowsFor(demo, walledCompany(demo));
  const dollars = (key: string) => (visibleBalances(demo, key) / 100).toFixed(2);
  assert.equal(renee['Loan portfolio: Outstanding balance'], dollars('renee'));
  assert.equal(priya['Loan portfolio: Outstanding balance'], dollars('priya'));
  assert.equal(priya['Loan portfolio: Outstanding balance'], '123456.00');
  assert.ok(Number(renee['Loan portfolio: Outstanding balance']) >= 987654);
});

test('Book of business counts only the activities and open deals the viewer sees', async () => {
  const demo = setup();
  await syncAll(demo);
  const company = walledCompany(demo);
  const { renee, priya } = await rowsFor(demo, company);
  for (const [key, row] of [
    ['renee', renee],
    ['priya', priya],
  ] as const) {
    assert.equal(row['Activities (30 days)'], String(activitiesSeen(demo, key, company)), key);
    assert.equal(row['Open deals on their clients'], String(dealsSeen(demo, key, company)), key);
  }
  const seen = (key: string, table: string, id: string) =>
    canSee(demo.db, sightOf(demo.db, actorOf(demo.db, key)), table, id);
  const note = String(
    scalar(demo.db, 'SELECT id FROM activities WHERE created_by = ?', actorOf(demo.db, 'renee').id),
  );
  const deal = String(
    scalar(
      demo.db,
      `SELECT d.id FROM deals d JOIN units u ON u.id = d.unit_id
       WHERE d.company_id = ? AND d.status = 'open' AND u.name = 'Special Assets'`,
      company,
    ),
  );
  assert.deepEqual(
    [seen('priya', 'activities', note), seen('renee', 'activities', note)],
    [false, true],
  );
  assert.deepEqual([seen('priya', 'deals', deal), seen('renee', 'deals', deal)], [false, true]);
});
