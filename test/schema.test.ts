import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDatabase } from './helpers.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const COMMERCIAL = '21081ae9-7cc9-4906-aa9f-d57b005aae6e';
const COMMERCIAL_LEAD = 'd309150b-b844-4f1b-8aef-4aeb06da93af';
const SBA_LEAD = '2320a9c9-ae34-4ec6-b389-76179008a16d';

function seedCompany(db: ReturnType<typeof freshDatabase>): void {
  db.prepare(
    `INSERT INTO companies (id, legal_name, name_normalized, created_by, created_at, updated_at)
     VALUES ('c1', 'Acme LLC', 'acme llc', 'test', ?, ?)`,
  ).run(NOW, NOW);
}

function insertDeal(db: ReturnType<typeof freshDatabase>, stageId: string): void {
  db.prepare(
    `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, product, probability_bps,
       stage_entered_at, origin, created_by, created_at, updated_at)
     VALUES (lower(hex(randomblob(16))), 'Acme term loan', 'c1', ?, ?, 'term_loan', 1000, ?,
       'manual', 'test', ?, ?)`,
  ).run(COMMERCIAL, stageId, NOW, NOW, NOW);
}

test('seeded pipelines each have one first stage, one won and one lost stage', () => {
  const db = freshDatabase();
  const rows = db
    .prepare(
      `SELECT pipeline_id, sum(kind = 'won') AS won, sum(kind = 'lost') AS lost,
         sum(concept_key IS NOT NULL) AS concept FROM pipeline_stages
       WHERE pipeline_id IN (SELECT id FROM pipelines WHERE kind = 'product' AND referral_out = 0)
       GROUP BY pipeline_id`,
    )
    .all() as { won: number; lost: number; concept: number }[];
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.deepEqual([row.won, row.lost, row.concept], [1, 1, 2]);
  }
});

test('the seeded Relationships pipeline runs Target to Banking with us or Not now', () => {
  const db = freshDatabase();
  const rows = db
    .prepare(
      `SELECT s.name, s.kind FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.key = 'relationships' AND p.kind = 'relationship' ORDER BY s.position`,
    )
    .all() as { name: string; kind: string }[];
  assert.deepEqual(
    rows.map((row) => `${row.name}:${row.kind}`),
    [
      'Target:open',
      'Contacted:open',
      'Discovery:open',
      'Proposing:open',
      'Banking with us:won',
      'Not now:lost',
    ],
  );
});

test("a deal cannot sit on another pipeline's stage", () => {
  const db = freshDatabase();
  seedCompany(db);
  insertDeal(db, COMMERCIAL_LEAD);
  assert.throws(() => insertDeal(db, SBA_LEAD), /FOREIGN KEY/);
});

test('a closed deal needs closed_on and a lost deal needs a reason', () => {
  const db = freshDatabase();
  seedCompany(db);
  insertDeal(db, COMMERCIAL_LEAD);
  assert.throws(() => db.exec("UPDATE deals SET status = 'won'"), /CHECK/);
  assert.throws(
    () => db.exec("UPDATE deals SET status = 'lost', closed_on = '2026-12-09'"),
    /CHECK/,
  );
});

test('activity links and memberships point at exactly one record', () => {
  const db = freshDatabase();
  seedCompany(db);
  db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, created_by, created_at, updated_at)
     VALUES ('a1', 'note', ?, 'test', ?, ?)`,
  ).run(NOW, NOW, NOW);
  const link = (company: string | null) =>
    db
      .prepare(
        `INSERT INTO activity_links (id, activity_id, company_id, link_source, created_by, created_at)
         VALUES (lower(hex(randomblob(16))), 'a1', ?, 'manual', 'test', ?)`,
      )
      .run(company, NOW);
  assert.throws(() => link(null), /CHECK/);
  link('c1');
  assert.throws(() => link('c1'), /UNIQUE/);
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO memberships (id, member_number, opened_on, created_by, created_at, updated_at)
           VALUES ('m1', '000123', '2026-01-01', 'test', ?, ?)`,
        )
        .run(NOW, NOW),
    /CHECK/,
  );
});

test('the concept website referral source is seeded', () => {
  const db = freshDatabase();
  const row = db
    .prepare("SELECT kind FROM referral_sources WHERE system_key = 'concept_website'")
    .get() as { kind: string };
  assert.equal(row.kind, 'website');
});

const ROOT = '00000000-0000-4000-8000-000000000001';
const STAMPED = [
  'deals',
  'loans',
  'activities',
  'tasks',
  'prospect_lists',
  'sequences',
  'sequence_enrollments',
  'record_folders',
];

type Db = ReturnType<typeof freshDatabase>;

function unitOf(db: Db, table: string, id: string): unknown {
  const row = db.prepare(`SELECT unit_id FROM ${table} WHERE id = ?`).get(id);
  return row?.unit_id;
}

test('the migration creates one open root unit, and everyone starts in it', () => {
  const db = freshDatabase();
  const units = db.prepare('SELECT id, parent_id, segregated FROM units').all();
  assert.deepEqual(
    units.map((unit) => ({ ...unit })),
    [{ id: ROOT, parent_id: null, segregated: 0 }],
  );
  const homes = db.prepare('SELECT DISTINCT unit_id FROM users').all();
  assert.deepEqual(
    homes.map((home) => home.unit_id),
    [ROOT],
  );
  assert.throws(
    () =>
      db.exec(
        "INSERT INTO units (id, parent_id, name, created_at, updated_at) VALUES ('u2', NULL, 'Second', 'x', 'x')",
      ),
    /UNIQUE/,
  );
  assert.throws(() => db.exec(`UPDATE units SET segregated = 1 WHERE id = '${ROOT}'`), /CHECK/);
});

test('rows of work are stamped with a unit when inserted, and never lose it', () => {
  const db = freshDatabase();
  seedCompany(db);
  insertDeal(db, COMMERCIAL_LEAD);
  db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, created_by, created_at, updated_at)
     VALUES ('a1', 'note', ?, 'test', ?, ?)`,
  ).run(NOW, NOW, NOW);
  for (const table of ['deals', 'activities']) {
    const row = db.prepare(`SELECT count(*) AS n FROM ${table} WHERE unit_id IS NULL`).get();
    assert.equal(row?.n, 0, table);
    assert.throws(() => db.exec(`UPDATE ${table} SET unit_id = NULL`), /taken out of its team/);
  }
  assert.equal(STAMPED.length, 8);
  for (const table of STAMPED) {
    assert.doesNotThrow(() => db.prepare(`SELECT unit_id FROM ${table}`).all(), table);
  }
  assert.equal(db.prepare('SELECT unit_id FROM deals').get()?.unit_id, ROOT);
});

test('a deal takes its owner unit, and its tasks and linked notes follow when it moves', () => {
  const db = freshDatabase();
  seedCompany(db);
  const team = 'team-1';
  db.prepare(
    "INSERT INTO units (id, parent_id, name, created_at, updated_at) VALUES (?, ?, 'Team', ?, ?)",
  ).run(team, ROOT, NOW, NOW);
  db.prepare("UPDATE users SET unit_id = ? WHERE id = 'test-banker'").run(team);
  insertDeal(db, COMMERCIAL_LEAD);
  const deal = db.prepare('SELECT id, unit_id FROM deals').get() as { id: string; unit_id: string };
  assert.equal(deal.unit_id, ROOT);
  db.prepare(
    `INSERT INTO tasks (id, title, type, owner_id, deal_id, created_by, created_at, updated_at)
     VALUES ('t1', 'Call', 'call', 'test-admin', ?, 'test-admin', ?, ?)`,
  ).run(deal.id, NOW, NOW);
  db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, created_by, created_at, updated_at)
     VALUES ('a1', 'note', ?, 'test-banker', ?, ?)`,
  ).run(NOW, NOW, NOW);
  assert.equal(unitOf(db, 'activities', 'a1'), team);
  db.prepare(
    `INSERT INTO activity_links (id, activity_id, deal_id, link_source, created_by, created_at)
     VALUES ('l1', 'a1', ?, 'manual', 'test', ?)`,
  ).run(deal.id, NOW);
  assert.equal(unitOf(db, 'activities', 'a1'), ROOT);
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(team, deal.id);
  assert.equal(unitOf(db, 'tasks', 't1'), team);
  assert.equal(unitOf(db, 'activities', 'a1'), team);
});

test('a loan, task, list and sequence take the unit of the person or deal they hang from', () => {
  const db = freshDatabase();
  db.prepare(
    "INSERT INTO units (id, parent_id, name, created_at, updated_at) VALUES ('team-1', ?, 'Team', ?, ?)",
  ).run(ROOT, NOW, NOW);
  db.prepare("UPDATE users SET unit_id = 'team-1' WHERE id = 'test-banker'").run();
  db.prepare(
    `INSERT INTO prospect_lists (id, name, owner_user_id, created_at, updated_at)
     VALUES ('p1', 'List', 'test-banker', ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO sequences (id, name, scope, owner_user_id, created_by, created_at, updated_at)
     VALUES ('s1', 'Seq', 'personal', 'test-banker', 'test-banker', ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO tasks (id, title, type, owner_id, created_by, created_at, updated_at)
     VALUES ('t1', 'Call', 'call', 'test-banker', 'test-admin', ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO loans (id, product, original_amount_cents, status, officer_id, created_by, created_at, updated_at)
     VALUES ('l1', 'term_loan', 100, 'booked', 'test-banker', 'test-admin', ?, ?)`,
  ).run(NOW, NOW);
  for (const [table, id] of [
    ['prospect_lists', 'p1'],
    ['sequences', 's1'],
    ['tasks', 't1'],
    ['loans', 'l1'],
  ] as const) {
    assert.equal(unitOf(db, table, id), 'team-1', table);
  }
});

test('the seeded Referrals out pipeline runs Sent to Opened or Not pursued', () => {
  const db = freshDatabase();
  const rows = db
    .prepare(
      `SELECT s.name, s.kind FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.key = 'referrals_out' AND p.referral_out = 1 ORDER BY s.position`,
    )
    .all() as { name: string; kind: string }[];
  assert.deepEqual(
    rows.map((row) => `${row.name}:${row.kind}`),
    ['Sent:open', 'Accepted:open', 'Opened:won', 'Not pursued:lost'],
  );
});
