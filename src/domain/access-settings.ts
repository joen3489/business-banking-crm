import type { DatabaseSync } from 'node:sqlite';
import type { Role } from '../auth/actor.ts';

export type AccessSettings = {
  analystsReadAudit: boolean;
  csvManager: boolean;
  csvBanker: boolean;
  csvAnalyst: boolean;
  version: number;
};

type Stored = {
  analysts_read_audit: number;
  csv_manager: number;
  csv_banker: number;
  csv_analyst: number;
  version: number;
};

export function loadAccessSettings(db: DatabaseSync): AccessSettings {
  const row = db.prepare("SELECT * FROM access_settings WHERE id = 'main'").get() as Stored;
  return {
    analystsReadAudit: row.analysts_read_audit === 1,
    csvManager: row.csv_manager === 1,
    csvBanker: row.csv_banker === 1,
    csvAnalyst: row.csv_analyst === 1,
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

/** Admins always; analysts only while the setting is on. */
export function mayReadAudit(db: DatabaseSync, role: Role | 'anonymous'): boolean {
  return role === 'admin' || (role === 'analyst' && loadAccessSettings(db).analystsReadAudit);
}
