/** Builds a fresh demo database file through the real commands; shared by `npm run demo` and the e2e runner. */
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDatabase } from '../db/connection.ts';
import { migrate } from '../db/migrate.ts';
import { seedDemo } from './seed.ts';

export type DemoBuild = { companies: number; deals: number };

/** Deletes any database at `path`, then migrates and seeds a new one. */
export function buildDemoDatabase(path: string): DemoBuild {
  mkdirSync(dirname(path), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${path}${suffix}`, { force: true });
  }
  const db = openDatabase(path);
  migrate(db);
  const seed = seedDemo(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return { companies: seed.companies.length, deals: seed.deals.length };
}
