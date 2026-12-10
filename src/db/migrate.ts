import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
const MIGRATION_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

type Migration = { version: number; file: string };

function listMigrations(dir: string): Migration[] {
  const migrations: Migration[] = [];
  for (const file of readdirSync(dir).sort()) {
    const match = MIGRATION_NAME.exec(file);
    if (!match?.[1]) {
      continue;
    }
    const version = Number(match[1]);
    const expected = migrations.length + 1;
    if (version !== expected) {
      const problem = version < expected ? 'Duplicate' : 'Gap before';
      throw new Error(`${problem} migration number: ${file} (expected ${expected})`);
    }
    migrations.push({ version, file });
  }
  return migrations;
}

export function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/**
 * A migration whose first line is this marker rebuilds a table other tables reference. Foreign keys
 * are switched off around it (SQLite ignores the switch inside a transaction), and it commits only
 * when `PRAGMA foreign_key_check` finds nothing.
 */
const REBUILDS_MARKER = '-- rebuilds-referenced-table';

function assertNoForeignKeyViolations(db: DatabaseSync, file: string): void {
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length > 0) {
    throw new Error(`${file} leaves ${violations.length} foreign key violations`);
  }
}

function applyMigration(db: DatabaseSync, dir: string, migration: Migration): boolean {
  const sql = readFileSync(join(dir, migration.file), 'utf8');
  const rebuilds = sql.startsWith(REBUILDS_MARKER);
  if (rebuilds) {
    db.exec('PRAGMA foreign_keys = OFF');
  }
  try {
    return applyInTransaction(db, sql, migration, rebuilds);
  } finally {
    if (rebuilds) {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

function applyInTransaction(
  db: DatabaseSync,
  sql: string,
  migration: Migration,
  rebuilds: boolean,
): boolean {
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = currentVersion(db);
    if (current >= migration.version) {
      db.exec('ROLLBACK');
      return false;
    }
    if (current !== migration.version - 1) {
      throw new Error(`Cannot apply ${migration.file} on user_version ${current}`);
    }
    db.exec(sql);
    if (rebuilds) {
      assertNoForeignKeyViolations(db, migration.file);
    }
    db.exec(`PRAGMA user_version = ${migration.version}`);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** The number of the newest migration file: what `user_version` reads once everything has run. */
export function latestMigrationVersion(dir: string = MIGRATIONS_DIR): number {
  return listMigrations(dir).length;
}

export function migrate(db: DatabaseSync, dir: string = MIGRATIONS_DIR): number {
  const migrations = listMigrations(dir);
  const current = currentVersion(db);
  if (current > migrations.length) {
    throw new Error(`Database user_version ${current} is newer than the latest migration`);
  }
  let applied = 0;
  for (const migration of migrations) {
    if (applyMigration(db, dir, migration)) {
      applied += 1;
    }
  }
  return applied;
}
