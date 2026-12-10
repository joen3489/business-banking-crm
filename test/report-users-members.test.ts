import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as vocab from '../src/domain/vocab.ts';
import type { Vocabulary } from '../src/domain/vocab.ts';
import { builderField, builderObject } from '../src/reports/builder-fields.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { addCompany } from './deal-helpers.ts';
import { ADMIN, BANKER, OTHER_BANKER, run, statusOf } from './helpers.ts';
import { reader, start } from './reports-harness.ts';

/** The allowed set of a column's CHECK, read from the table's SQL in sqlite_master. */
function checkedValues(db: DatabaseSync, table: string, column: string): string[] {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE name = ? AND type = 'table'")
    .get(table) as { sql: string };
  const match = new RegExp(`CHECK \\((?:${column} IS NULL OR )?${column} IN \\(([^)]*)\\)`).exec(
    row.sql,
  );
  assert.ok(match, `${table}.${column} has no CHECK`);
  return [...(match[1] ?? '').matchAll(/'([^']+)'/g)].map((item) => item[1] ?? '');
}

function keysOf(vocabulary: Vocabulary): string[] {
  return vocabulary.map(([key]) => key);
}

test('each builder vocabulary equals its CHECK and drives a choice field', async () => {
  const harness = await start();
  const { db } = harness;
  harness.server.close();
  const cases: [string, string, string, string, Vocabulary][] = [
    ['tasks', 'status', 'tasks', 'status', vocab.TASK_STATUSES],
    ['tasks', 'priority', 'tasks', 'priority', vocab.TASK_PRIORITIES],
    ['loans', 'status', 'loans', 'status', vocab.LOAN_STATUSES],
    ['companies', 'lifecycle', 'companies', 'lifecycle', vocab.LIFECYCLE_STAGES],
    ['contacts', 'lifecycle', 'contacts', 'lifecycle', vocab.LIFECYCLE_STAGES],
    ['activities', 'kind', 'activities', 'kind', vocab.ACTIVITY_KINDS],
    ['activities', 'origin', 'activities', 'origin', vocab.ACTIVITY_ORIGINS],
    ['activities', 'direction', 'activities', 'direction', vocab.ACTIVITY_DIRECTIONS],
  ];
  for (const [object, key, table, column, vocabulary] of cases) {
    assert.deepEqual(
      [...checkedValues(db, table, column)].sort(),
      [...keysOf(vocabulary)].sort(),
      `${table}.${column}`,
    );
    const field = builderField(builderObject(object)!, key);
    assert.equal(field?.type, 'vocab', `${object}.${key}`);
    assert.equal(field?.vocab, vocabulary);
  }
});

function addTask(db: DatabaseSync, title: string, ownerId: string): void {
  const now = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO tasks (id, title, type, owner_id, created_by, created_at, updated_at)
     VALUES (?, ?, 'call', ?, 'test', ?, ?)`,
  ).run(randomUUID(), title, ownerId, now, now);
}

function mineDefinition(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    object: 'tasks',
    columns: ['title'],
    filters: [{ field: 'owner', op: 'eq', value: '@me' }],
  };
}

test('a shared report filtered on Me shows each viewer their own rows', async () => {
  const harness = await start();
  try {
    addTask(harness.db, 'Banker task', BANKER.id);
    addTask(harness.db, 'Other task', OTHER_BANKER.id);
    const saved = run(harness.db, BANKER, 'report.save', {
      name: 'My tasks',
      shared: true,
      definition: mineDefinition(),
    });
    const mine = await reader(harness, BANKER)(`/reports/saved/${saved.id}`);
    assert.match(mine.text, /Banker task/);
    assert.doesNotMatch(mine.text, /Other task/);
    const theirs = await reader(harness, OTHER_BANKER)(`/reports/saved/${saved.id}.csv`);
    assert.match(theirs.text, /Other task/);
    assert.doesNotMatch(theirs.text, /Banker task/);
    const picker = await reader(
      harness,
      BANKER,
    )('/reports/builder?object=tasks&f0field=owner&f0op=eq&f0value=%40me');
    assert.match(picker.text, /Me \(whoever runs the report\)/);
    assert.match(picker.text, /value="@me"\s+selected/);
  } finally {
    harness.server.close();
  }
});

test('Me without a viewer is refused', async () => {
  const harness = await start();
  const { db } = harness;
  harness.server.close();
  const definition = parseDefinition(mineDefinition());
  assert.equal(
    statusOf(() => runBuilder(db, definition)),
    400,
  );
});

function addUsers(db: DatabaseSync, count: number): void {
  const now = '2026-01-01T00:00:00.000Z';
  const insert = db.prepare(
    `INSERT INTO users (id, email, display_name, role, status, created_at, updated_at)
     VALUES (?, ?, ?, 'banker', 'active', ?, ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    insert.run(`bulk-${index}`, `bulk${index}@example.test`, `Bulk Person ${index}`, now, now);
  }
}

test('past 200 users a user filter is a text box matched by name or email', async () => {
  const harness = await start();
  try {
    addUsers(harness.db, 200);
    addTask(harness.db, 'Banker task', BANKER.id);
    addTask(harness.db, 'Other task', OTHER_BANKER.id);
    const get = reader(harness, ADMIN);
    const query = (term: string) =>
      `/reports/builder?object=tasks&col=title&f0field=owner&f0op=eq&f0value=${encodeURIComponent(term)}`;
    const form = await get('/reports/builder?object=tasks&f0field=owner&f0op=eq');
    assert.match(form.text, /name, email or @me/);
    assert.doesNotMatch(form.text, /Bulk Person 7/);
    const byEmail = await get(query('test-banker@example.test'));
    assert.match(byEmail.text, /Banker task/);
    assert.doesNotMatch(byEmail.text, /Other task/);
    const byName = await get(query('Other Banker'));
    assert.match(byName.text, /Other task/);
    assert.doesNotMatch(byName.text, /Banker task/);
    const none = await get(query('Nobody At All'));
    assert.match(none.text, /No user matches/);
    assert.doesNotMatch(none.text, /Banker task/);
    const several = await get(query('Bulk Person'));
    assert.match(several.text, /Several match .{1,8}Bulk Person/);
    assert.match(several.text, /bulk10@example.test/);
  } finally {
    harness.server.close();
  }
});

test('the membership page shows the summary, linked records, loans and timeline', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const acme = addCompany(db, 'Acme Bakery LLC');
    const pat = run(db, BANKER, 'contact.create', { firstName: 'Pat', lastName: 'Baker' }).id;
    db.prepare(
      `INSERT INTO company_contacts (id, company_id, contact_id, role, version, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', 1, '2026-01-01', '2026-01-01')`,
    ).run(randomUUID(), acme, pat);
    const member = run(db, BANKER, 'membership.open', {
      companyId: acme,
      memberNumber: '0042',
      openedOn: '2026-01-10',
    });
    const get = reader(harness, BANKER);
    const page = await get(`/members/${member.id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Member 0042/);
    assert.match(page.text, new RegExp(`href="/contacts/${pat}"`));
    assert.match(page.text, /Timeline/);
    assert.equal((await get('/members/nope')).status, 404);
    assert.match((await get('/members')).text, new RegExp(`href="/members/${member.id}"`));
    const report = parseDefinition({
      schemaVersion: 1,
      object: 'memberships',
      columns: ['member_number', 'company'],
    });
    const row = runBuilder(db, report).rows[0]?.[0];
    assert.deepEqual(row, { text: '0042', href: `/members/${member.id}` });
  } finally {
    harness.server.close();
  }
});
