import type { DatabaseSync } from 'node:sqlite';
import type { Role } from '../auth/actor.ts';

export type AccessSettings = {
  analystsReadAudit: boolean;
  csvManager: boolean;
  csvBanker: boolean;
  csvAnalyst: boolean;
  /** Days a record view is kept before the daily housekeeping deletes it. */
  recordViewKeepDays: number;
  version: number;
};

type Stored = {
  analysts_read_audit: number;
  csv_manager: number;
  csv_banker: number;
  csv_analyst: number;
  record_view_keep_days: number;
  version: number;
};

export function loadAccessSettings(db: DatabaseSync): AccessSettings {
  const row = db.prepare("SELECT * FROM access_settings WHERE id = 'main'").get() as Stored;
  return {
    analystsReadAudit: row.analysts_read_audit === 1,
    csvManager: row.csv_manager === 1,
    csvBanker: row.csv_banker === 1,
    csvAnalyst: row.csv_analyst === 1,
    recordViewKeepDays: row.record_view_keep_days,
    version: row.version,
  };
}

/** Admins may always download; the other staff roles follow the settings. */
export function mayDownloadCsv(db: DatabaseSync, role: Role | 'anonymous'): boolean {
  const settings = loadAccessSettings(db);
  const byRole: Record<string, boolean> = {
    admin: true,
    manager: settings.csvManager,
    banker: settings.csvBanker,
    analyst: settings.csvAnalyst,
  };
  return byRole[role] === true;
}

/** Admins and managers always (managers see their own line); analysts only while the setting is on. */
export function mayReadAudit(db: DatabaseSync, role: Role | 'anonymous'): boolean {
  if (role === 'admin' || role === 'manager') {
    return true;
  }
  return role === 'analyst' && loadAccessSettings(db).analystsReadAudit;
}
