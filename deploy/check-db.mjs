// Checks a SQLite file: integrity, foreign keys, user_version and key table counts.
// Usage: node deploy/check-db.mjs <path>. Exits 1 on any problem.
/* global console, process */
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

for (const table of ['parties', 'properties', 'leases']) {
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
