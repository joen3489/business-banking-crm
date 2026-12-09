import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { currentVersion, migrate } from '../src/db/migrate.ts';

test('migrate applies migrations once and is a no-op the second time', () => {
  const db = openDatabase(':memory:');
  const files = readdirSync(join(import.meta.dirname, '../src/db/migrations'));
  const total = files.filter((name) => name.endsWith('.sql')).length;
  assert.equal(migrate(db), total);
  assert.equal(currentVersion(db), total);
  assert.equal(migrate(db), 0);
  assert.equal(currentVersion(db), total);
});

test('migrate refuses a database newer than the latest migration', () => {
  const db = openDatabase(':memory:');
  db.exec('PRAGMA user_version = 99');
  assert.throws(() => migrate(db), /newer than the latest migration/);
});

test('audit_log rejects update and delete', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  db.exec(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id)
     VALUES ('now', 'a', 'admin', 'c', 't', 'r')`,
  );
  assert.throws(() => db.exec("UPDATE audit_log SET actor_id = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM audit_log'), /append-only/);
});

test('foreign keys are enforced and users reject an unknown role', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
  assert.equal(fk.foreign_keys, 1);
  assert.throws(() =>
    db.exec(
      "INSERT INTO users (id, email, display_name, role, status, created_at, updated_at) VALUES ('1', 'a@b.c', 'x', 'robot', 'active', 'now', 'now')",
    ),
  );
});

function migrationDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql);
  }
  return dir;
}

test('a failing later migration rolls back alone and keeps earlier ones', () => {
  const dir = migrationDir({
    '0001_a.sql': 'CREATE TABLE a (id INTEGER);',
    '0002_b.sql': 'CREATE TABLE b (id INTEGER); INSERT INTO missing VALUES (1);',
  });
  const db = openDatabase(':memory:');
  assert.throws(() => migrate(db, dir), /missing/);
  assert.equal(currentVersion(db), 1);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  assert.deepEqual(
    tables.map((row) => row.name),
    ['a'],
  );
});

test('duplicate migration numbers are refused', () => {
  const dir = migrationDir({
    '0001_a.sql': 'CREATE TABLE a (id INTEGER);',
    '0001_b.sql': 'CREATE TABLE b (id INTEGER);',
  });
  const db = openDatabase(':memory:');
  assert.throws(() => migrate(db, dir), /Duplicate/);
  assert.equal(currentVersion(db), 0);
});

test('gaps and numbering that does not start at 1 are refused', () => {
  const gap = migrationDir({
    '0001_a.sql': 'CREATE TABLE a (id INTEGER);',
    '0003_c.sql': 'CREATE TABLE c (id INTEGER);',
  });
  assert.throws(() => migrate(openDatabase(':memory:'), gap), /Gap/);
  const late = migrationDir({ '0002_b.sql': 'CREATE TABLE b (id INTEGER);' });
  assert.throws(() => migrate(openDatabase(':memory:'), late), /Gap/);
});
