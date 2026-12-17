/** Builds a fresh demo database file through the real commands; shared by `npm run demo` and the e2e runner. */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../db/connection.ts';
import { migrate } from '../db/migrate.ts';
import { syncDemoFeeds } from './hosted-sync.ts';
import { sweepPromises } from '../promises/runner.ts';
import { demoRuntime } from './runtime.ts';
import { seedDemo } from './seed.ts';

export type DemoBuild = { companies: number; deals: number };

/**
 * Whether a database holds only demo people: every user signed in through the demo's own
 * identities (`demo-oid-...`), or no user at all. A real database has staff with Entra identities
 * or pre-registered rows, so it is never taken for a demo.
 */
export function isDemoDatabase(db: DatabaseSync): boolean {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!table) {
    return true;
  }
  const other = db
    .prepare(
      "SELECT 1 FROM users WHERE entra_oid IS NULL OR entra_oid NOT LIKE 'demo-oid-%' LIMIT 1",
    )
    .get();
  return other === undefined;
}

/** Demo mode adds sample users anyone may pick, so it refuses a database that holds real staff. */
export function assertDemoDatabase(db: DatabaseSync, path: string): void {
  if (!isDemoDatabase(db)) {
    throw new Error(
      `CRM_AUTH_MODE=demo is refused: ${path} holds people who are not demo users. Point CRM_DB_PATH at a demo database.`,
    );
  }
}

/** The rebuild deletes the file first, so it refuses any file that is not a demo database. */
function assertRebuildAllowed(path: string): void {
  if (!existsSync(path)) {
    return;
  }
  const existing = openDatabase(path);
  try {
    assertDemoDatabase(existing, path);
  } finally {
    existing.close();
  }
}

/**
 * Deletes any demo database at `path`, then migrates and seeds a new one and syncs its fictional
 * Tableau feeds once, so Tableau figures show from the first page view.
 */
export async function buildDemoDatabase(path: string): Promise<DemoBuild> {
  assertRebuildAllowed(path);
  mkdirSync(dirname(path), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${path}${suffix}`, { force: true });
  }
  const db = openDatabase(path);
  migrate(db);
  const seed = seedDemo(db);
  const tableau = demoRuntime(db).tableau;
  if (tableau) {
    await syncDemoFeeds(db, tableau);
    sweepPromises(db);
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return { companies: seed.companies.length, deals: seed.deals.length };
}
