import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { sightOf } from '../src/auth/sight.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { syncDemoFeeds } from '../src/demo/hosted-sync.ts';
import { demoRuntime } from '../src/demo/runtime.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { bookOfBusinessSections, tableauTotals } from '../src/reports/book-of-business.ts';
import { tableauDriftSections } from '../src/reports/tableau-drift.ts';
import type { ReportContext } from '../src/reports/table.ts';

function demoActor(db: ReturnType<typeof openDatabase>, email: string): Actor {
  const row = db
    .prepare('SELECT id, display_name, role FROM users WHERE email LIKE ?')
    .get(email) as {
    id: string;
    display_name: string;
    role: Actor['role'];
  };
  return { id: row.id, name: row.display_name, role: row.role };
}

function context(db: ReturnType<typeof openDatabase>, actor: Actor): ReportContext {
  const params = new URLSearchParams();
  return { db, actor, today: '2026-12-16', params, filters: {} as ReportContext['filters'] };
}

test('a feed that never synced says so in place of $0, and shows figures once it has run', async () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const dana = demoActor(db, 'dana%');
  const totals = tableauTotals(db, sightOf(db, dana));
  assert.ok(totals.rows.length > 0);
  for (const row of totals.rows) {
    assert.equal(row[2], 'Never synced');
  }
  assert.match(totals.note, /never synced/);
  const book = bookOfBusinessSections(context(db, dana))[0];
  assert.ok(book?.rows.some((row) => row.includes('Never synced')));
  const drift = tableauDriftSections(context(db, dana));
  const missing = drift.find((section) => section.slug === 'not-in-feed');
  assert.equal(missing?.rows.length, 0, 'no client is listed missing from a feed that never ran');
  assert.match(missing?.empty ?? '', /^Never synced/);

  const runtime = demoRuntime(db).tableau;
  assert.ok(runtime);
  await syncDemoFeeds(db, runtime);
  const after = tableauTotals(db, sightOf(db, dana));
  assert.ok(after.rows.every((row) => typeof row[2] === 'object' && row[2] !== null));
  assert.ok(after.rows.some((row) => (row[2] as { cents: number }).cents > 0));
  assert.doesNotMatch(after.note, /never synced/);
});
