import type { DatabaseSync } from 'node:sqlite';
import { ownerTarget, vocabularyTarget } from './mapping-lookup.ts';

export type Duplicate = { field: 'name' | 'email'; value: string; existingIds: string[] };

export type Resolved = {
  /** What the `import.row` command receives, with every link turned into a record id. */
  data: Record<string, unknown>;
  warnings: string[];
  duplicate: Duplicate | null;
};

export type ResolveContext = { db: DatabaseSync; adminUserId: string; today: string };

export function ids(rows: unknown[]): string[] {
  return (rows as { id: string }[]).map((row) => row.id);
}

/** The record an earlier import created from this source key, or null. */
export function importedRecord(db: DatabaseSync, key: string, recordType: string): string | null {
  const row = db
    .prepare(
      `SELECT record_id FROM source_records
       WHERE source_key = ? AND record_type = ? AND record_id <> '' LIMIT 1`,
    )
    .get(`${recordType}:${key}`, recordType) as { record_id: string } | undefined;
  return row?.record_id ?? null;
}

/** The user an owner value stands for. An unknown owner goes to the importing admin, with a warning. */
export function userId(context: ResolveContext, value: unknown, warnings: string[]): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const found = ownerTarget(context.db, value);
  if (!found) {
    warnings.push(`No user matches the owner "${value}"; assigned to the importing admin`);
  }
  return found ?? context.adminUserId;
}

/** A product key for the cell, `other` when the column is empty. Unknown values are stopped earlier. */
export function productOf(db: DatabaseSync, value: unknown): string {
  const found = typeof value === 'string' ? vocabularyTarget(db, 'product', value) : null;
  return found ?? 'other';
}

export function linkedRecord(
  db: DatabaseSync,
  value: unknown,
  recordType: string,
  warnings: string[],
) {
  if (typeof value !== 'string') {
    return null;
  }
  const found = importedRecord(db, value, recordType);
  if (!found) {
    warnings.push(`${recordType} ${value} has not been imported; link left empty`);
  }
  return found;
}

export type Values = Record<string, unknown>;
