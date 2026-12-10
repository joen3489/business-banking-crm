import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

type Page = { status: number; text: string };

async function get(db: DatabaseSync, actor: Actor, path: string): Promise<Page> {
  return (await crawl(db, actor, [path]))[path] as Page;
}

function addAudit(
  db: DatabaseSync,
  entry: { command: string; type: string; id: string; before?: object; after?: object },
  role = 'banker',
): void {
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES ('2026-11-15T15:00:00.000Z', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'test-banker',
    role,
    entry.command,
    entry.type,
    entry.id,
    entry.before ? JSON.stringify(entry.before) : null,
    entry.after ? JSON.stringify(entry.after) : null,
  );
}

function seedChanges(db: DatabaseSync): void {
  addAudit(db, {
    command: 'deal.update',
    type: 'deal',
    id: 'deal-1',
    before: { name: 'Bakery loan', amount_cents: 100_000, owner_id: null },
    after: { name: 'Bakery loan', amount_cents: 250_000, owner_id: null },
  });
  addAudit(db, {
    command: 'deal.update',
    type: 'deal',
    id: 'deal-2',
    before: { name: 'Salon line', owner_id: 'a' },
    after: { name: 'Salon line', owner_id: 'b' },
  });
}

test('the audit report filters by field, text and view, and shows before and after', async () => {
  const db = freshDatabase();
  seedChanges(db);
  addAudit(
    db,
    {
      command: 'unit.setSegregated',
      type: 'unit',
      id: 'u1',
      after: { name: 'Special Assets', segregated: 1 },
    },
    'admin',
  );
  const all = await get(db, ADMIN, '/admin/audit');
  assert.equal(all.status, 200);
  assert.match(all.text, /\$1,000\.00 → \$2,500\.00/);
  assert.match(all.text, /Walled Special Assets/);
  const amount = await get(db, ADMIN, '/admin/audit?field=amount');
  assert.match(amount.text, /Bakery loan/);
  assert.doesNotMatch(amount.text, /Salon line/);
  const search = await get(db, ADMIN, '/admin/audit?q=Salon');
  assert.doesNotMatch(search.text, /Bakery loan/);
  const dated = await get(db, ADMIN, '/admin/audit?from=2026-11-16');
  assert.doesNotMatch(dated.text, /Bakery loan/);
  const admin = await get(db, ADMIN, '/admin/audit?view=admin');
  assert.match(admin.text, /Walled Special Assets/);
  assert.doesNotMatch(admin.text, /Bakery loan/);
  const command = await get(db, ADMIN, '/admin/audit?command=deal.update&type=deal');
  assert.doesNotMatch(command.text, /Walled/);
});

test('team link and wall commands read as sentences', async () => {
  const db = freshDatabase();
  const first = run(db, ADMIN, 'unit.create', {
    name: 'Portfolio Review',
    parentId: '00000000-0000-4000-8000-000000000001',
  });
  const second = run(db, ADMIN, 'unit.create', {
    name: 'Special Assets',
    parentId: '00000000-0000-4000-8000-000000000001',
  });
  run(db, ADMIN, 'unit.setSegregated', { id: second.id, segregated: true }, second.version);
  run(db, ADMIN, 'unitLink.set', { unitAId: first.id, unitBId: second.id, effect: 'share' });
  const page = await get(db, ADMIN, '/admin/audit');
  assert.match(page.text, /Walled Special Assets/);
  assert.match(
    page.text,
    /Linked (Portfolio Review ↔ Special Assets|Special Assets ↔ Portfolio Review) \(share\)/,
  );
});

test('the audit CSV follows the filters', async () => {
  const db = freshDatabase();
  seedChanges(db);
  const csv = await get(db, ADMIN, '/admin/audit.csv?q=Salon');
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^When,Who,Role,Command/);
  assert.match(csv.text, /Salon line/);
  assert.doesNotMatch(csv.text, /Bakery loan/);
});

test('analysts read the audit report only when an admin turns it on, and only in their sight', async () => {
  const world = buildTeams();
  const { db, actors, deals } = world;
  addAudit(db, {
    command: 'deal.update',
    type: 'deal',
    id: deals.north,
    after: { name: 'North deal' },
  });
  addAudit(db, {
    command: 'deal.update',
    type: 'deal',
    id: deals.east,
    after: { name: 'East deal' },
  });
  addAudit(db, {
    command: 'company.update',
    type: 'company',
    id: world.companyId,
    after: { legal_name: 'Shared Co' },
  });
  assert.equal((await get(db, actors.northAnalyst, '/admin/audit')).status, 403);
  assert.equal((await get(db, actors.northBanker, '/admin/audit')).status, 403);
  const settings = db.prepare('SELECT version FROM access_settings').get() as { version: number };
  run(
    db,
    ADMIN,
    'accessSettings.update',
    { id: 'main', analystsReadAudit: true, csvManager: true, csvBanker: true, csvAnalyst: true },
    settings.version,
  );
  const seen = await get(db, actors.northAnalyst, '/admin/audit');
  assert.equal(seen.status, 200);
  assert.match(seen.text, /North deal/);
  assert.match(seen.text, /Shared Co/);
  assert.doesNotMatch(seen.text, /East deal/);
  assert.equal((await get(db, actors.northBanker, '/admin/audit')).status, 403);
  const admin = await get(db, ADMIN, '/admin/audit');
  assert.match(admin.text, /East deal/);
});

test('a CSV download writes exactly one export audit row with the row count', async () => {
  const db = freshDatabase();
  run(db, ADMIN, 'company.create', { legalName: 'Acme Bakery' });
  const before = count(db, 'audit_log');
  const csv = await get(db, ADMIN, '/companies.csv');
  assert.equal(csv.status, 200);
  assert.equal(count(db, 'audit_log'), before + 1);
  const row = db.prepare("SELECT * FROM audit_log WHERE command = 'export.csv'").get() as {
    record_id: string;
    after_json: string;
    actor_id: string;
  };
  assert.equal(row.actor_id, ADMIN.id);
  assert.equal(row.record_id, '/companies.csv');
  assert.equal((JSON.parse(row.after_json) as { rowCount: number }).rowCount, 1);
  const report = await get(db, ADMIN, '/admin/audit?view=exports');
  assert.match(report.text, /Downloaded 1 rows/);
});

test('the CSV permission refuses a role, hides its links and keeps the others', async () => {
  const db = freshDatabase();
  const settings = db.prepare('SELECT version FROM access_settings').get() as { version: number };
  run(
    db,
    ADMIN,
    'accessSettings.update',
    { id: 'main', analystsReadAudit: false, csvManager: true, csvBanker: true, csvAnalyst: false },
    settings.version,
  );
  const exportsBefore = count(db, 'audit_log');
  assert.equal((await get(db, ANALYST, '/companies.csv')).status, 403);
  assert.equal(count(db, 'audit_log'), exportsBefore);
  const list = await get(db, ANALYST, '/companies');
  assert.equal(list.status, 200);
  assert.doesNotMatch(list.text, /Download CSV/);
  assert.equal((await get(db, BANKER, '/companies.csv')).status, 200);
  assert.match((await get(db, BANKER, '/companies')).text, /Download CSV/);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'export.csv', { route: '/x.csv', filters: '', rowCount: 1 })),
    403,
  );
});

test('only admins change access settings', () => {
  const db = freshDatabase();
  const settings = db.prepare('SELECT version FROM access_settings').get() as { version: number };
  const input = {
    id: 'main',
    analystsReadAudit: true,
    csvManager: true,
    csvBanker: true,
    csvAnalyst: true,
  };
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() => run(db, actor, 'accessSettings.update', input, settings.version)),
      403,
    );
  }
});
