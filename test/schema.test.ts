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
         sum(concept_key IS NOT NULL) AS concept FROM pipeline_stages GROUP BY pipeline_id`,
    )
    .all() as { won: number; lost: number; concept: number }[];
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.deepEqual([row.won, row.lost, row.concept], [1, 1, 2]);
  }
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
