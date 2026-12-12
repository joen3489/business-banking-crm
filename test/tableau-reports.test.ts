import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveObject } from '../src/reports/builder-custom.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import {
  TOM,
  actorOf,
  builder,
  fieldKey,
  nameOf,
  syncAll,
  table,
  visibleBalances,
} from './tableau-report-kit.ts';
import { command, companyOfMember, scalar, setup, userId } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

test('the report builder offers each feed kept columns as Tableau fields, and the official manager as a field and filter', async () => {
  const demo = setup();
  await syncAll(demo);
  const labels = resolveObject(demo.db, 'companies')?.fields.map((field) => field.label) ?? [];
  for (const label of [
    'Tableau: Total deposits',
    'Tableau: Outstanding balance',
    'Tableau: Branch',
  ]) {
    assert.ok(labels.includes(label), label);
  }
  assert.ok(labels.includes('Relationship manager'));
  const deposits = fieldKey(demo.db, 'Tableau: Total deposits');
  const admin = actorOf(demo.db, 'dana');
  const filter = {
    field: 'relationship_manager',
    op: 'eq',
    value: userId(demo.db, TOM),
    value2: '',
  };
  const section = runBuilder(
    demo.db,
    builder(['name', 'relationship_manager', deposits], { filters: [filter] }),
    admin,
  );
  const textOf = (cell: unknown) =>
    typeof cell === 'object' && cell && 'text' in cell ? cell.text : cell;
  const names = section.rows.map((row) => textOf(row[0]));
  assert.ok(names.includes('Cobalt Ridge Machining'));
  assert.ok(section.rows.every((row) => row[1] === 'Tom Reyes'));
  const cobalt = section.rows.find((row) => textOf(row[0]) === 'Cobalt Ridge Machining');
  const expected = scalar(
    demo.db,
    "SELECT f.sort_value FROM client_facts f WHERE f.company_id = ? AND f.column_key = 'total_deposits'",
    companyOfMember(demo.db, 'M-1002'),
  );
  assert.deepEqual(cobalt?.[2], { cents: expected });
});

test('a Tableau sum in the report builder leaves out a loan in a team the viewer cannot see', async () => {
  const demo = setup();
  await syncAll(demo);
  const balance = fieldKey(demo.db, 'Tableau: Outstanding balance');
  const special = String(
    scalar(demo.db, "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'"),
  );
  const filter = { field: 'name', op: 'eq', value: nameOf(demo, special), value2: '' };
  const total = (key: string) =>
    runBuilder(demo.db, builder(['name', balance], { filters: [filter] }), actorOf(demo.db, key))
      .rows[0]?.[1];
  for (const key of ['renee', 'priya']) {
    assert.deepEqual(total(key), { cents: visibleBalances(demo, key) }, key);
  }
  assert.ok(visibleBalances(demo, 'renee') >= 98_765_400);
  assert.equal(visibleBalances(demo, 'priya'), 12_345_600);
});

test('the Book of business report counts clients per manager, sums Tableau money, and exports through the gate', async () => {
  const demo = setup();
  await syncAll(demo);
  const app = await startApp(demo);
  try {
    const dana = await app.signIn('dana');
    const page = await app.get(dana, '/reports/book-of-business');
    assert.equal(page.status, 200);
    const csv = await app.get(dana, '/reports/book-of-business.csv');
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    const rows = table(await csv.text());
    const tom = rows.find((row) => row['Relationship manager'] === 'Tom Reyes');
    assert.ok(tom);
    const owned = `SELECT c.id FROM companies c WHERE c.owner_id = ? AND c.archived_at IS NULL`;
    const ids = (demo.db.prepare(owned).all(userId(demo.db, TOM)) as Array<{ id: string }>).map(
      (r) => r.id,
    );
    const sums = demo.db
      .prepare(
        `SELECT coalesce(sum(f.sort_value), 0) AS total FROM client_facts f
         JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
         WHERE f.column_key = 'total_deposits' AND r.stale_at IS NULL
           AND f.company_id IN (${ids.map((id) => `'${id}'`).join(',') || "''"})`,
      )
      .get() as { total: number };
    assert.equal(tom['Commercial book of business: Total deposits'], (sums.total / 100).toFixed(2));
    assert.ok(Number(tom.Clients) >= 1);
    assert.ok(
      'Open deals on their clients' in tom &&
        'Weighted amount' in tom &&
        'Activities (30 days)' in tom,
    );
    const exports = "SELECT count(*) FROM audit_log WHERE command = 'export.csv'";
    assert.equal(scalar(demo.db, exports), 1);
    const drill = await app.get(dana, `/reports/book-of-business?rm=${userId(demo.db, TOM)}`);
    assert.match(await drill.text(), /Clients of Tom Reyes/);
    const clients = table(
      await (
        await app.get(
          dana,
          `/reports/book-of-business.csv?section=clients&rm=${userId(demo.db, TOM)}`,
        )
      ).text(),
    );
    assert.ok(clients.some((row) => row.Client === 'Cobalt Ridge Machining'));
    assert.equal(clients.length, Number(tom.Clients));
  } finally {
    app.close();
  }
});

test('a saved report that uses a Tableau column is accepted and runs for each viewer with their own sight', async () => {
  const demo = setup();
  await syncAll(demo);
  const balance = fieldKey(demo.db, 'Tableau: Outstanding balance');
  const saved = command(demo, 'report.save', {
    name: 'Balances',
    shared: true,
    definition: builder(['name', 'relationship_manager', balance]),
  }) as { id: string };
  const app = await startApp(demo);
  try {
    for (const key of ['dana', 'priya']) {
      const browser = await app.signIn(key);
      const csv = await app.get(browser, `/reports/saved/${saved.id}.csv`);
      assert.equal(csv.status, 200, key);
      assert.match(await csv.text(), /Tableau: Outstanding balance/);
    }
  } finally {
    app.close();
  }
});
