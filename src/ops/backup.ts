import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

export const DAILY_COPIES = 14;
export const WEEKLY_COPIES = 8;

const BACKUP_NAME = /^workspace-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The file name for a backup taken at `moment`, in UTC so names sort in time order. */
export function backupFileName(moment: Date): string {
  const stamp = moment.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `workspace-${stamp}.db`;
}

function dayOf(name: string): string | null {
  const match = BACKUP_NAME.exec(name);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The Monday on or before a day, as an ISO date, so a week groups Monday to Sunday. */
function weekOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(date.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

/** The newest name in each group, newest group first, limited to `count` groups. */
function newestPerGroup(names: string[], groupOf: (day: string) => string, count: number) {
  const newestFirst = [...names].sort().reverse();
  const kept = new Map<string, string>();
  for (const name of newestFirst) {
    const group = groupOf(dayOf(name) ?? '');
    if (!kept.has(group) && kept.size < count) {
      kept.set(group, name);
    }
  }
  return [...kept.values()];
}

/**
 * Which backup names to keep: the newest copy of each of the last 14 days that have a copy, plus
 * the newest copy of each of the last 8 weeks that have one. Names that are not backups are ignored.
 */
export function chooseKeepers(names: string[]): Set<string> {
  const backups = names.filter((name) => dayOf(name) !== null);
  const daily = newestPerGroup(backups, (day) => day, DAILY_COPIES);
  const weekly = newestPerGroup(backups, weekOf, WEEKLY_COPIES);
  return new Set([...daily, ...weekly]);
}

/** Deletes backups outside the keep rule and returns the deleted names. */
export function rotateBackups(directory: string): string[] {
  const names = readdirSync(directory);
  const keepers = chooseKeepers(names);
  const removed = names.filter((name) => dayOf(name) !== null && !keepers.has(name));
  for (const name of removed) {
    rmSync(join(directory, name));
  }
  return removed;
}

/** Runs PRAGMA integrity_check and foreign_key_check; returns problems, empty when sound. */
export function checkCopy(path: string): string[] {
  const copy = new DatabaseSync(path, { readOnly: true });
  try {
    const problems: string[] = [];
    const integrity = copy.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    for (const row of integrity) {
      if (row.integrity_check !== 'ok') {
        problems.push(`integrity_check: ${row.integrity_check}`);
      }
    }
    const violations = copy.prepare('PRAGMA foreign_key_check').all();
    if (violations.length > 0) {
      problems.push(`foreign_key_check: ${violations.length} violations`);
    }
    return problems;
  } finally {
    copy.close();
  }
}

/** The copy inherits WAL mode; switching to DELETE leaves one self-contained file to move around. */
function makeSingleFile(path: string): void {
  const copy = new DatabaseSync(path);
  try {
    copy.exec('PRAGMA journal_mode = DELETE');
  } finally {
    copy.close();
  }
}

export type BackupResult = { path: string; removed: string[] };

/**
 * Copies the live database with SQLite's online backup (safe while the CRM runs), checks the copy,
 * and only then gives it its final name and rotates old copies. A copy that fails its check is
 * deleted and the call throws, so a bad copy never replaces a good one.
 */
export async function runBackup(
  databasePath: string,
  directory: string,
  now: () => Date = () => new Date(),
): Promise<BackupResult> {
  mkdirSync(directory, { recursive: true });
  const finalPath = join(directory, backupFileName(now()));
  const partialPath = `${finalPath}.partial`;
  const source = new DatabaseSync(databasePath, { readOnly: true });
  try {
    await backup(source, partialPath);
    makeSingleFile(partialPath);
  } catch (error) {
    rmSync(partialPath, { force: true });
    throw error;
  } finally {
    source.close();
  }
  const problems = checkCopy(partialPath);
  if (problems.length > 0) {
    rmSync(partialPath);
    throw new Error(`backup copy failed its check: ${problems.join('; ')}`);
  }
  renameSync(partialPath, finalPath);
  return { path: finalPath, removed: rotateBackups(directory) };
}
