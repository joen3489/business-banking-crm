import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { customFields } from '../src/domain/custom-fields.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { configuredToday } from '../src/dates.ts';
import { definitionFromQuery } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { addCompany } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, OTHER_BANKER, run } from './helpers.ts';
import { csvLines, makeDeal, reader, start } from './reports-harness.ts';

const OLD_OBJECT = 'col=amount&col=name&group=pipeline&sort=count&dir=desc';

test('Change object clears the old columns, filters and grouping without Preview', async () => {
  const harness = await start();
  try {
    const get = reader(harness, BANKER);
    const stale = `${OLD_OBJECT}&f0field=stage&f0op=eq&f0value=Lead`;
    // The old columns do not exist on loans, so a plain preview of them is refused.
    assert.equal((await get(`/reports/builder?object=loans&${stale}`)).status, 400);
    const switched = await get(`/reports/builder?object=loans&${stale}&action=change_object`);
    assert.equal(switched.status, 200);
    assert.match(switched.text, /Loan number/);
    assert.match(switched.text, /name="action" value="change_object"/);
    assert.doesNotMatch(switched.text, /value="Lead"/);
    // Pressing Preview after the object select changed is treated the same way.
    const preview = await get(`/reports/builder?object=companies&from_object=deals&${stale}`);
    assert.equal(preview.status, 200);
    assert.match(preview.text, /Legal name/);
    // Preview with the same object keeps the definition.
    const same = await get('/reports/builder?object=deals&from_object=deals&col=name');
    assert.equal(same.status, 200);
  } finally {
    harness.server.close();
  }
});

test('Change object keeps the saved report being edited', async () => {
  const harness = await start();
  try {
    const saved = run(harness.db, BANKER, 'report.save', {
      name: 'Keep me',
      shared: false,
      definition: { schemaVersion: 1, object: 'deals', columns: ['name'] },
    });
    const page = await reader(
      harness,
      BANKER,
    )(`/reports/builder?saved=${saved.id}&object=tasks&action=change_object&col=name`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Save changes/);
    assert.match(page.text, /Title/);
  } finally {
    harness.server.close();
  }
});

test('vocabulary filters get a choice list, including a custom choice list', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const get = reader(harness, BANKER);
    const status = await get('/reports/builder?object=deals&col=name&f0field=status&f0op=eq');
    assert.match(status.text, /<select name="f0value"/);
    assert.match(status.text, /<option value="won"\s*>Won<\/option>/);
    const many = await get(
      '/reports/builder?object=deals&col=name&f0field=product&f0op=in&f0value=term_loan',
    );
    assert.match(many.text, /<select name="f0value"\s+multiple/);
    const added = run(db, ADMIN, 'customField.create', {
      object: 'contact',
      label: 'License state',
      kind: 'choice',
    });
    const [field] = customFields(db, 'contact');
    run(db, ADMIN, 'choice.add', { list: field?.choice_list, label: 'Texas' });
    const custom = await get(
      `/reports/builder?object=contacts&col=name&f0field=custom:${added.id}&f0op=eq`,
    );
    assert.match(custom.text, />Texas<\/option>/);
    const free = await get('/reports/builder?object=deals&col=name&f0field=name&f0op=eq');
    assert.match(free.text, /<input\s+name="f0value"/);
  } finally {
    harness.server.close();
  }
});

test('several chosen values join into one in-list filter', () => {
  const params = new URLSearchParams(
    'object=deals&col=name&f0field=product&f0op=in&f0value=term_loan&f0value=line_of_credit&f0value=',
  );
  const definition = definitionFromQuery(params);
  assert.equal(definition.filters[0]?.value, 'term_loan,line_of_credit');
});

test('user filters use a user choice list that filters by user id', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    makeDeal(db, 'Mine', { ownerId: BANKER.id });
    makeDeal(db, 'Theirs', { ownerId: OTHER_BANKER.id });
    const query = `object=deals&col=name&f0field=owner&f0op=eq&f0value=${OTHER_BANKER.id}`;
    const page = await reader(harness, MANAGER)(`/reports/builder?${query}`);
    assert.match(page.text, /<select name="f0value"/);
    assert.match(page.text, />Other Banker<\/option>/);
    assert.match(page.text, />Theirs<\/a>/);
    assert.doesNotMatch(page.text, />Mine<\/a>/);
  } finally {
    harness.server.close();
  }
});

test('result rows link their name to the record page', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const deal = makeDeal(db, 'Linked deal');
    const company = addCompany(db, 'Linked Co');
    const get = reader(harness, ANALYST);
    const deals = await get('/reports/builder?object=deals&col=amount&col=name&col=stage');
    assert.match(deals.text, new RegExp(`<a href="/deals/${deal.id}">Linked deal</a>`));
    // With no name column chosen the first column links instead.
    const first = await get('/reports/builder?object=deals&col=stage&col=amount');
    assert.match(first.text, new RegExp(`<a href="/deals/${deal.id}">Lead</a>`));
    const companies = await get('/reports/builder?object=companies&col=name');
    assert.match(companies.text, new RegExp(`<a href="/companies/${company}">Linked Co</a>`));
    // Grouped rows and objects without a record page carry no links; the CSV stays plain text.
    const grouped = await get('/reports/builder?object=deals&col=name&group=stage');
    assert.doesNotMatch(grouped.text, /<a href="\/deals\//);
    const plain = runBuilder(
      db,
      definitionFromQuery(new URLSearchParams('object=memberships&col=member_number')),
    );
    assert.ok(plain.rows.every((row) => typeof row[0] !== 'object'));
    const saved = run(db, BANKER, 'report.save', {
      name: 'Deals',
      shared: true,
      definition: { schemaVersion: 1, object: 'deals', columns: ['name'] },
    });
    const csv = await get(`/reports/saved/${saved.id}.csv`);
    assert.deepEqual(csvLines(csv.text), [['Deal'], ['Linked deal']]);
    const view = await get(`/reports/saved/${saved.id}`);
    assert.match(view.text, new RegExp(`/deals/${deal.id}`));
  } finally {
    harness.server.close();
  }
});

function addBranch(db: DatabaseSync, name: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO branches (id, name, created_at, updated_at) VALUES (?, ?, '2026-01-01', '2026-01-01')`,
  ).run(id, name);
  return id;
}

function setBranch(db: DatabaseSync, userId: string, branchId: string): void {
  db.prepare('UPDATE users SET branch_id = ? WHERE id = ?').run(branchId, userId);
}

test('activity report: bankers see their branch, managers and admins see everyone', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const downtown = addBranch(db, 'Downtown');
    const north = addBranch(db, 'North');
    setBranch(db, BANKER.id, downtown);
    setBranch(db, OTHER_BANKER.id, downtown);
    const third = { id: 'test-banker-3', name: 'Third Banker', role: 'banker' } as const;
    db.prepare(
      `INSERT INTO users (id, email, display_name, role, branch_id, status, created_at, updated_at)
       VALUES (?, 'third@example.test', ?, 'banker', ?, 'active', '2026-01-01', '2026-01-01')`,
    ).run(third.id, third.name, north);
    const today = configuredToday();
    const range = `from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
    const names = async (actor: typeof BANKER, extra = '') =>
      csvLines((await reader(harness, actor)(`/reports/activity.csv?${range}${extra}`)).text)
        .slice(1)
        .map((cells) => cells[0]);
    assert.deepEqual(await names(BANKER), ['Other Banker', 'Test Banker']);
    assert.deepEqual(await names(third), ['Third Banker']);
    assert.deepEqual(await names(BANKER, `&banker=${OTHER_BANKER.id}`), ['Other Banker']);
    assert.deepEqual(await names(BANKER, `&banker=${third.id}`), []);
    const everyone = ['Other Banker', 'Test Banker', 'Third Banker'];
    for (const actor of [MANAGER, ADMIN, ANALYST]) {
      const seen = await names(actor);
      assert.deepEqual(
        seen.filter((name) => everyone.includes(name ?? '')),
        everyone,
      );
    }
    assert.deepEqual(await names(MANAGER, `&banker=${third.id}`), ['Third Banker']);
  } finally {
    harness.server.close();
  }
});

test('a banker with no branch sees only their own row', async () => {
  const harness = await start();
  try {
    const today = configuredToday();
    const range = `from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
    const body = (await reader(harness, BANKER)(`/reports/activity.csv?${range}`)).text;
    assert.deepEqual(
      csvLines(body)
        .slice(1)
        .map((cells) => cells[0]),
      ['Test Banker'],
    );
  } finally {
    harness.server.close();
  }
});
