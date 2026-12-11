import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRIYA, TOM, nameOf, syncAll, table } from './tableau-report-kit.ts';
import { command, companyOfMember, scalar, setup, sync, userId } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

test('the drift report lists the demo mismatch and the other drift, for managers and admins only', async () => {
  const demo = setup();
  await syncAll(demo);
  const app = await startApp(demo);
  try {
    const deal = scalar(
      demo.db,
      "SELECT d.name FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.company_id = ? AND d.status = 'open' AND u.email = ?",
      companyOfMember(demo.db, 'M-1002'),
      PRIYA,
    );
    const priya = await app.signIn('priya');
    for (const path of ['/reports/tableau-drift', '/reports/tableau-drift.csv']) {
      assert.equal((await app.get(priya, path)).status, 403, path);
    }
    assert.doesNotMatch(await (await app.get(priya, '/reports')).text(), /Tableau drift/);
    for (const key of ['dana', 'marcus']) {
      const browser = await app.signIn(key);
      const page = await (await app.get(browser, '/reports/tableau-drift')).text();
      assert.match(page, /Cobalt Ridge Machining/, key);
      assert.match(page, new RegExp(String(deal)), key);
      assert.match(await (await app.get(browser, '/reports')).text(), /Tableau drift/);
    }
    const dana = await app.signIn('dana');
    const settings = await (await app.get(dana, '/admin/tableau')).text();
    assert.match(settings, /href="\/reports\/tableau-drift"/);
    const read = async (section: string) =>
      table(await (await app.get(dana, `/reports/tableau-drift.csv?section=${section}`)).text());
    const owners = await read('deal-owner');
    const cobalt = owners.find((row) => row.Client === 'Cobalt Ridge Machining');
    assert.equal(cobalt?.['Relationship manager'], 'Tom Reyes');
    assert.equal(cobalt?.['Deal owner'], 'Priya Nair');
    const unmapped = await read('unmapped');
    assert.ok(unmapped.some((row) => row['Value in the report'] === 'j.alvarez@cu-demo.test'));
    assert.equal((await read('changed')).length > 0, true);
  } finally {
    app.close();
  }
});

test('the drift report names a manager change, a client the feed dropped, and a company a handover kept', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const app = await startApp(demo);
  try {
    const dana = await app.signIn('dana');
    const tail = 'Gold,1,1,3,2026-11-01,Main';
    // Every client but M-1002 stays in the report (dropping more than half would hold the stale marking back).
    const stayed = demo.db
      .prepare("SELECT key_text FROM tableau_rows WHERE feed_id = ? AND key_text <> 'M-1002'")
      .all(demo.bookId) as { key_text: string }[];
    const csv = [
      'Member Number,RM Email,Relationship Tier,Total Deposits,Total Loans,Deposit Accounts,Last Review Date,Branch',
      ...stayed.map((row) => `${row.key_text},${TOM},${tail}`),
    ].join('\n');
    const view = 'view-commercial-book';
    await sync(demo, demo.bookId, { [view]: csv });
    const read = async (section: string) =>
      table(await (await app.get(dana, `/reports/tableau-drift.csv?section=${section}`)).text());
    const changed = await read('changed');
    const m1001 = nameOf(demo, companyOfMember(demo.db, 'M-1001'));
    const first = changed.find((row) => row.Client === m1001);
    assert.ok(first, 'M-1001 moved to Tom in the last sync');
    assert.equal(first.From, 'Priya Nair');
    assert.ok(first.Client);
    const missing = await read('not-in-feed');
    const cobalt = companyOfMember(demo.db, 'M-1002');
    assert.ok(missing.some((row) => row.Client === nameOf(demo, cobalt)));
    await sync(demo, demo.bookId);
    const tom = userId(demo.db, TOM);
    command(demo, 'user.handover', {
      fromId: tom,
      toId: userId(demo.db, PRIYA),
      include: ['companies'],
    });
    const kept = await read('kept');
    assert.ok(kept.some((row) => row.Client === nameOf(demo, cobalt)));
    assert.ok(kept.every((row) => row['Relationship manager'] === 'Tom Reyes'));
  } finally {
    app.close();
  }
});
