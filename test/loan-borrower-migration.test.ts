import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';

const MIGRATIONS = join(import.meta.dirname, '../src/db/migrations');
const REBUILD = /^\d{4}_loan_borrower_optional\.sql$/;

type SchemaRow = { type: string; name: string; sql: string };

function schemaOf(db: DatabaseSync): SchemaRow[] {
  return db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE tbl_name = 'loans' AND sql IS NOT NULL ORDER BY type, name`,
    )
    .all() as SchemaRow[];
}

const squash = (sql: string) => sql.replace(/["`]/g, '').replace(/\s+/g, ' ').trim();

function insertLoan(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO companies (id, legal_name, name_normalized, created_by, created_at, updated_at)
    VALUES ('c1', 'Acme', 'acme', 't', '2026-01-01', '2026-01-01');
    INSERT INTO loans (id, borrower_company_id, loan_number, product, original_amount_cents,
      maturity_on, status, created_by, created_at, updated_at)
    VALUES ('l1', 'c1', 'L-1', 'term_loan', 100000, '2030-01-01', 'booked', 't', '2026-01-01', '2026-01-01');
    INSERT INTO loan_guarantors (id, loan_id, company_id, guarantee, created_by, created_at, updated_at)
    VALUES ('g1', 'l1', 'c1', 'unlimited', 't', '2026-01-01', '2026-01-01');`);
}

test('the rebuilt loans table differs from the old one only in the borrower column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loan-migrations-'));
  try {
    const files = readdirSync(MIGRATIONS).sort();
    const rebuildAt = files.findIndex((name) => REBUILD.test(name));
    for (const file of files.slice(0, rebuildAt)) {
      copyFileSync(join(MIGRATIONS, file), join(dir, file));
    }
    const db = openDatabase(':memory:');
    migrate(db, dir);
    insertLoan(db);
    const before = schemaOf(db);
    const rebuild = files.find((name) => REBUILD.test(name)) ?? '';
    copyFileSync(join(MIGRATIONS, rebuild), join(dir, rebuild));
    assert.equal(migrate(db, dir), 1);
    const after = schemaOf(db);

    assert.deepEqual(
      after.map(({ type, name }) => `${type} ${name}`),
      before.map(({ type, name }) => `${type} ${name}`),
    );
    assert.ok(before.some((entry) => entry.type === 'index' && entry.name === 'loans_maturity'));
    for (const [index, old] of before.entries()) {
      const expected = squash(old.sql).replace(
        'borrower_company_id TEXT NOT NULL REFERENCES',
        'borrower_company_id TEXT REFERENCES',
      );
      assert.equal(squash(after[index]?.sql ?? ''), expected, old.name);
    }

    const row = db.prepare('SELECT * FROM loans').get() as Record<string, unknown>;
    assert.equal(row.borrower_company_id, 'c1');
    assert.equal(row.loan_number, 'L-1');
    const guarantors = db.prepare('SELECT count(*) AS n FROM loan_guarantors').get();
    assert.equal(guarantors?.n, 1);
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('after the rebuild a loan may have no borrower, but foreign keys still hold', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  const base = `INSERT INTO loans (id, borrower_company_id, product, original_amount_cents, status,
    created_by, created_at, updated_at) VALUES`;
  db.exec(`${base} ('l1', NULL, 'term_loan', 1, 'booked', 't', 'x', 'x')`);
  assert.throws(
    () => db.exec(`${base} ('l2', 'missing', 'term_loan', 1, 'booked', 't', 'x', 'x')`),
    /FOREIGN KEY/,
  );
  assert.throws(
    () =>
      db.exec(`INSERT INTO loan_guarantors (id, loan_id, company_id, guarantee, created_by,
        created_at, updated_at) VALUES ('g', 'nope', NULL, 'unlimited', 't', 'x', 'x')`),
    /CHECK|FOREIGN KEY/,
  );
});
