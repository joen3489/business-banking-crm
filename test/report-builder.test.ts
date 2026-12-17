import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { builderObject, BUILDER_OBJECTS } from '../src/reports/builder-fields.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { csvRows } from '../src/reports/table.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { pipelineId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { csvLines, makeDeal, reader, start } from './reports-harness.ts';

function addSource(db: DatabaseSync, name: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO referral_sources (id, kind, name, created_by, created_at, updated_at)
     VALUES (?, 'cpa', ?, 'test', '2026-01-01', '2026-01-01')`,
  ).run(id, name);
  return id;
}

function sbaByReferral(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    object: 'deals',
    columns: ['referral_source', 'amount'],
    filters: [{ field: 'pipeline', op: 'eq', value: 'SBA lending' }],
    groupBy: 'referral_source',
    sort: { field: 'count', direction: 'desc' },
  };
}

function seedDeals(db: DatabaseSync): void {
  const sba = pipelineId(db, 'sba');
  const smith = addSource(db, 'Smith CPA');
  const jones = addSource(db, 'Jones Law');
  const referral = (id: string) => ({ referralSourceId: id, referredOn: '2026-01-05' });
  const add = (name: string, extra: Record<string, unknown>, cents: number) => {
    const deal = makeDeal(db, name, extra);
    db.prepare('UPDATE deals SET amount_cents = ? WHERE id = ?').run(cents, deal.id);
  };
  const inSba = { pipelineId: sba, product: 'sba_7a' };
  add('A', { ...inSba, ...referral(smith) }, 100_000);
  add('B', { ...inSba, ...referral(smith) }, 250_000);
  add('C', { ...inSba, ...referral(jones) }, 40_000);
  add('D', referral(jones), 999_000);
}

test('acceptance: a shared SBA-by-referral-source report is seen and downloaded by another user', async () => {
  const harness = await start();
  try {
    seedDeals(harness.db);
    const saved = run(harness.db, BANKER, 'report.save', {
      name: 'SBA deals by referral source',
      shared: true,
      definition: sbaByReferral(),
    });
    const get = reader(harness, OTHER_BANKER);
    assert.match((await get('/reports')).text, /SBA deals by referral source/);
    const view = await get(`/reports/saved/${saved.id}`);
    assert.equal(view.status, 200);
    assert.match(view.text, /Smith CPA/);
    const csv = await get(`/reports/saved/${saved.id}.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.type ?? '', /text\/csv/);
    assert.deepEqual(csvLines(csv.text), [
      ['Referral source', 'Count', 'Total amount'],
      ['Smith CPA', '2', '3500.00'],
      ['Jones Law', '1', '400.00'],
    ]);
  } finally {
    harness.server.close();
  }
});

test('the builder previews a definition from the query string', async () => {
  const harness = await start();
  try {
    seedDeals(harness.db);
    const get = reader(harness, ANALYST);
    const page = await get(
      '/reports/builder?object=deals&col=name&col=amount&f0field=name&f0op=eq&f0value=A',
    );
    assert.equal(page.status, 200);
    assert.match(page.text, /Preview/);
    assert.match(page.text, /\$1,000(?!\.)/);
    assert.equal((await get('/reports/builder?object=deals&col=password')).status, 400);
  } finally {
    harness.server.close();
  }
});

test('a field outside the allow-list is refused', () => {
  const db = freshDatabase();
  const bad = { ...sbaByReferral(), columns: ['name', 'entra_oid'] };
  assert.equal(
    statusOf(() => run(db, BANKER, 'report.save', { name: 'x', shared: false, definition: bad })),
    400,
  );
  const badFilter = {
    ...sbaByReferral(),
    filters: [{ field: 'd.id; DROP TABLE deals', op: 'eq', value: '1' }],
  };
  assert.equal(
    statusOf(() => parseDefinition({ ...badFilter })),
    400,
  );
  assert.equal(
    statusOf(() => parseDefinition({ ...sbaByReferral(), object: 'mail_messages' })),
    400,
  );
});

test('a SQL injection attempt in a filter value matches nothing extra', () => {
  const db = freshDatabase();
  seedDeals(db);
  const definition = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name'],
    filters: [{ field: 'name', op: 'eq', value: "A' OR '1'='1" }],
  });
  assert.equal(runBuilder(db, definition).rows.length, 0);
  const inList = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name'],
    filters: [{ field: 'name', op: 'in', value: "A,B') OR 1=1 --" }],
  });
  assert.deepEqual(csvRows(runBuilder(db, inList)).slice(1), [['A']]);
  assert.equal(run(db, BANKER, 'report.save', { name: 'i', shared: false, definition }).version, 1);
});

test('private reports are hidden from other bankers; admins and the owner see them', async () => {
  const harness = await start();
  try {
    const saved = run(harness.db, BANKER, 'report.save', {
      name: 'Mine only',
      shared: false,
      definition: sbaByReferral(),
    });
    const other = reader(harness, OTHER_BANKER);
    assert.equal((await other(`/reports/saved/${saved.id}`)).status, 404);
    assert.equal((await other(`/reports/saved/${saved.id}.csv`)).status, 404);
    assert.doesNotMatch((await other('/reports')).text, /Mine only/);
    assert.equal((await reader(harness, BANKER)(`/reports/saved/${saved.id}`)).status, 200);
    assert.equal((await reader(harness, ADMIN)(`/reports/saved/${saved.id}`)).status, 200);
    const edit = await other(`/reports/builder?saved=${saved.id}&object=deals&col=name`);
    assert.equal(edit.status, 404);
  } finally {
    harness.server.close();
  }
});

test('analysts save reports; only the owner or an admin updates or archives', () => {
  const db = freshDatabase();
  const saved = run(db, ANALYST, 'report.save', {
    name: 'Analyst view',
    shared: true,
    definition: sbaByReferral(),
  });
  const change = { id: saved.id, name: 'Renamed', shared: true, definition: sbaByReferral() };
  assert.equal(
    statusOf(() => run(db, BANKER, 'report.update', change, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'report.archive', { id: saved.id }, 1)),
    403,
  );
  const updated = run(db, ANALYST, 'report.update', change, 1);
  assert.equal(updated.version, 2);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'report.update', change, 1)),
    409,
  );
  run(db, ADMIN, 'report.archive', { id: saved.id }, 2);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'report.archive', { id: saved.id }, 3)),
    404,
  );
});

test('an archived report disappears from the index and its page', async () => {
  const harness = await start();
  try {
    const saved = run(harness.db, BANKER, 'report.save', {
      name: 'Gone soon',
      shared: true,
      definition: sbaByReferral(),
    });
    const get = reader(harness, OTHER_BANKER);
    assert.match((await get('/reports')).text, /Gone soon/);
    run(harness.db, BANKER, 'report.archive', { id: saved.id }, 1);
    assert.doesNotMatch((await get('/reports')).text, /Gone soon/);
    assert.equal((await get(`/reports/saved/${saved.id}`)).status, 404);
  } finally {
    harness.server.close();
  }
});

test('no object exposes a subject, body, token or other secret column', () => {
  const banned = /subject|body|token|secret|entra|email|session|audit|hash/i;
  for (const object of BUILDER_OBJECTS) {
    for (const field of object.fields) {
      assert.doesNotMatch(
        `${field.key} ${field.label} ${field.sql}`,
        banned,
        `${object.key}.${field.key}`,
      );
    }
  }
  const activities = builderObject('activities');
  assert.ok(activities);
  assert.ok(!activities.fields.some((field) => /subject|body/i.test(field.key + field.label)));
  const db = freshDatabase();
  const definition = parseDefinition({
    schemaVersion: 1,
    object: 'activities',
    columns: activities.fields.map((field) => field.key),
  });
  assert.equal(runBuilder(db, definition).rows.length, 0);
  assert.equal(
    statusOf(() => parseDefinition({ ...definition, columns: ['subject'] })),
    400,
  );
});

test('grouping, between, empty filters and sorting run', () => {
  const db = freshDatabase();
  seedDeals(db);
  const money = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name', 'amount'],
    filters: [{ field: 'amount', op: 'between', value: '500', value2: '2,600' }],
    sort: { field: 'amount', direction: 'desc' },
  });
  assert.deepEqual(
    csvRows(runBuilder(db, money))
      .slice(1)
      .map((row) => row[0]),
    ['B', 'A'],
  );
  const empty = parseDefinition({
    schemaVersion: 1,
    object: 'deals',
    columns: ['name'],
    filters: [{ field: 'owner', op: 'not_empty', value: '' }],
  });
  assert.equal(runBuilder(db, empty).rows.length, 4);
  assert.equal(
    statusOf(() =>
      runBuilder(
        db,
        parseDefinition({ ...money, filters: [{ field: 'amount', op: 'gte', value: 'abc' }] }),
      ),
    ),
    400,
  );
});
