import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { currentVersion, latestMigrationVersion } from '../db/migrate.ts';

export type HealthReport = {
  ok: boolean;
  /** True when the database answers a query. */
  db: boolean;
  /** `applied` is the database's schema number; `pending` is how many migrations have not run. */
  migrations: { applied: number | null; latest: number; pending: number | null };
  /** The latest successful mailbox sync, or null when none has run. */
  lastSyncAt: string | null;
  /** Seconds since `lastSyncAt`, for monitors that alert on an age. */
  mailSyncAgeSeconds: number | null;
  version: string;
};

function packageVersion(): string {
  try {
    const file = join(import.meta.dirname, '..', '..', 'package.json');
    return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

const VERSION = packageVersion();

function lastSync(db: DatabaseSync): string | null {
  try {
    const row = db.prepare('SELECT max(last_success_at) AS last FROM mail_connections').get() as {
      last: string | null;
    };
    return row.last;
  } catch {
    return null;
  }
}

/** Answers from the database itself; any failure to read it marks the report not ok. */
export function healthReport(db: DatabaseSync, now: number = Date.now()): HealthReport {
  const latest = latestMigrationVersion();
  try {
    db.prepare('SELECT 1').get();
    const applied = currentVersion(db);
    const pending = Math.max(0, latest - applied);
    const lastSyncAt = pending === 0 ? lastSync(db) : null;
    const age = lastSyncAt ? Math.max(0, Math.round((now - Date.parse(lastSyncAt)) / 1000)) : null;
    const migrations = { applied, latest, pending };
    return {
      ok: pending === 0,
      db: true,
      migrations,
      lastSyncAt,
      mailSyncAgeSeconds: age,
      version: VERSION,
    };
  } catch {
    const migrations = { applied: null, latest, pending: null };
    return {
      ok: false,
      db: false,
      migrations,
      lastSyncAt: null,
      mailSyncAgeSeconds: null,
      version: VERSION,
    };
  }
}
