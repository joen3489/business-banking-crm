import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { runImport } from '../src/import/run.ts';
import type { ImportOptions } from '../src/import/run.ts';
import { ADMIN, addUser, freshDatabase, run } from './helpers.ts';

export const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;
export const REPORT_DIR = mkdtempSync(join(tmpdir(), 'crm-import-'));

/** The consultant's bankers, as active users, so the owner columns in the messy files resolve. */
export function addConsultantBankers(db: DatabaseSync): void {
  const bankers = ['priya.nair', 'tom.reyes', 'marcus.oyelaran'];
  for (const name of bankers) {
    addUser(db, { id: `user-${name}`, name, role: 'banker' }, `${name}@cu-demo.test`);
  }
}

export function databaseWithBankers(): DatabaseSync {
  const db = freshDatabase();
  addConsultantBankers(db);
  return db;
}

/** The import of one fixture file (or a path), as the admin. */
export function importFile(
  db: DatabaseSync,
  file: string,
  kind: ImportOptions['kind'],
  commit = false,
  actor = ADMIN.id,
) {
  const path = file.startsWith('/') ? file : FIXTURES + file;
  return runImport(db, {
    system: 'hubspot',
    kind,
    file: path,
    commit,
    actor,
    reportDir: REPORT_DIR,
  });
}

/** Writes CSV text to a temporary file and returns its path. */
export function tempCsv(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'crm-csv-')), 'file.csv');
  writeFileSync(path, text);
  return path;
}

/** Maps the lost reasons and products the consultant's deals file uses, as an admin would. */
export function mapConsultantDeals(db: DatabaseSync): void {
  const mappings = [
    ['lost_reason', 'Declined by credit', 'withdrew'],
    ['lost_reason', 'Went with competitor', 'chose_another_lender'],
    ['product', 'ACH origination', 'treasury_management'],
  ];
  for (const [kind, sourceValue, target] of mappings) {
    run(db, ADMIN, 'importMapping.set', { kind, sourceValue, target });
  }
}

/** Companies and contacts the deals files point to, committed. */
export function importConsultantParents(db: DatabaseSync): void {
  importFile(db, 'consultant-companies2.csv', 'companies', true);
  importFile(db, 'consultant-contacts2.csv', 'contacts', true);
}
