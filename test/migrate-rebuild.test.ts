import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';

const PARENT = `CREATE TABLE parent (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a')));
CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id));`;

const REBUILD = `-- rebuilds-referenced-table
CREATE TABLE parent_new (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a', 'b')));
INSERT INTO parent_new SELECT * FROM parent;
DROP TABLE parent;
ALTER TABLE parent_new RENAME TO parent;`;

test('a rebuild migration keeps rows, children and foreign key enforcement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  try {
    writeFileSync(join(dir, '0001_parent.sql'), PARENT);
    const db = openDatabase(':memory:');
    migrate(db, dir);
    db.exec("INSERT INTO parent VALUES ('p1', 'a'); INSERT INTO child VALUES ('c1', 'p1');");
    writeFileSync(join(dir, '0002_rebuild.sql'), REBUILD);
    assert.equal(migrate(db, dir), 1);
    db.exec("INSERT INTO parent VALUES ('p2', 'b')");
    assert.equal((db.prepare('SELECT count(*) AS n FROM child').get() as { n: number }).n, 1);
    assert.equal(
      (db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys,
      1,
    );
    assert.throws(() => db.exec("INSERT INTO child VALUES ('c2', 'missing')"), /FOREIGN KEY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
