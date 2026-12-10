// Checks a SQLite file: integrity, foreign keys, user_version and key table counts.
// Usage: node deploy/check-db.mjs <path>. Exits 1 on any problem.
/* global console, process, URL */
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const path = process.argv[2];
if (!path) {
  console.error('usage: node deploy/check-db.mjs <db-path>');
  process.exit(2);
}

const db = new DatabaseSync(path, { readOnly: true });
let failed = false;

const integrity = db.prepare('PRAGMA integrity_check').all();
const integrityOk = integrity.length === 1 && integrity[0].integrity_check === 'ok';
console.log(`integrity_check: ${integrityOk ? 'ok' : JSON.stringify(integrity)}`);
failed ||= !integrityOk;

const violations = db.prepare('PRAGMA foreign_key_check').all();
console.log(
  `foreign_key_check: ${violations.length === 0 ? 'ok' : `${violations.length} violations`}`,
);
failed ||= violations.length > 0;

const version = db.prepare('PRAGMA user_version').get().user_version;
console.log(`user_version: ${version}`);
failed ||= version < 1;

// A copy from an older release is fine (the CRM migrates it at start); a newer one is not.
const migrationsDir = new URL('../src/db/migrations/', import.meta.url);
const known = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).length;
console.log(`migrations known to this release: ${known}`);
if (version > known) {
  console.log('this copy is newer than the release you are running');
  failed = true;
}

for (const table of ['users', 'companies', 'contacts', 'deals']) {
  try {
    const { n } = db.prepare(`SELECT count(*) AS n FROM ${table}`).get();
    console.log(`${table}: ${n} rows`);
  } catch (error) {
    console.log(`${table}: ${error.message}`);
    failed = true;
  }
}

db.close();
process.exit(failed ? 1 : 0);
