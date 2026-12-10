import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SIGHT_CHECKED, ambientSight, isScoped, visibleSql } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import type { HandlerOutcome } from './gateway.ts';

/** Everyone signed in: analysts read everything and work tasks. */
export const ALL_STAFF = ['admin', 'manager', 'banker', 'analyst'] as const;
/** Who creates and changes relationship records. */
export const WRITERS = ['admin', 'manager', 'banker'] as const;
/** Who reassigns owners and changes team-wide settings such as pipelines. */
export const MANAGERS = ['admin', 'manager'] as const;
export const ADMIN_ONLY = ['admin'] as const;

export type Value = string | number | null;
export type Row = { id: string; version: number };

function isRealDate(text: string): boolean {
  const date = new Date(text);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

export const idField = z.string().min(1);
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine(isRealDate, 'must be a real date');
export const optionalDate = isoDate.nullish().transform((value) => value ?? null);
export const nonNegativeCents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const positiveCents = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const optionalCount = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .nullish()
  .transform((value) => value ?? null);

export const optionalId = z
  .string()
  .nullish()
  .transform((value) => value || null);

/** Optional link to the source record an importer created this row from. */
export const sourceRecordField = { sourceRecordId: optionalId };

export function optionalText(max = 200) {
  return z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);
}

/**
 * One row by id. Inside a command, on a table of work (see `SCOPED`), a row the actor cannot see is
 * `undefined`, so every `requireRow` on it is a 404 and `versionOf` finds nothing. Code that runs
 * outside a command (the demo seed, runners calling helpers directly) has no ambient sight: it is
 * system code and sees every row. Pages must not use this; they use `requireVisible`.
 */
export function findRow<T>(db: DatabaseSync, table: string, id: string): T | undefined {
  const sight = ambientSight();
  if (sight && isScoped(table)) {
    const sql = `SELECT sight_row.* FROM ${table} sight_row
      WHERE sight_row.id = ? AND ${visibleSql(sight, table, 'sight_row')}`;
    return db.prepare(sql).get(id) as T | undefined;
  }
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as T | undefined;
}

export function requireRow<T>(db: DatabaseSync, table: string, id: string, label: string): T {
  const row = findRow<T>(db, table, id);
  if (!row) {
    throw new AppError(404, `${label} not found`);
  }
  return row;
}

export function versionOf(table: string) {
  return (db: DatabaseSync, input: { id: string }): number | undefined =>
    findRow<Row>(db, table, input.id)?.version;
}

const SQLITE_CONSTRAINT = 19;
const UNIQUE_CODES = [1555, 2067];

/** Raw SQLite wording ("UNIQUE constraint failed: units.label") is replaced; trigger messages are already plain. */
function plainConstraint(message: string, plain: string): string {
  return /constraint failed/i.test(message) ? plain : message;
}

/** Unique violations become 409, other constraint failures 400, anything else is rethrown. */
function mapSqliteError(error: unknown): unknown {
  const { code, errcode } = error as { code?: string; errcode?: number };
  if (code !== 'ERR_SQLITE_ERROR' || errcode === undefined) {
    return error;
  }
  if (UNIQUE_CODES.includes(errcode)) {
    return new AppError(
      409,
      plainConstraint((error as Error).message, 'That record already exists.'),
    );
  }
  const isConstraint = errcode % 256 === SQLITE_CONSTRAINT;
  const fallback = 'That change is not allowed by the rules for this record.';
  return isConstraint
    ? new AppError(400, plainConstraint((error as Error).message, fallback))
    : error;
}

function writeSql(db: DatabaseSync, sql: string, params: Value[]): void {
  try {
    db.prepare(sql).run(...params);
  } catch (error) {
    throw mapSqliteError(error);
  }
}

/** Table and column names come from literals in command modules, never from input. */
export function insertRow(
  db: DatabaseSync,
  table: string,
  now: string,
  values: Record<string, Value>,
): string {
  const id = randomUUID();
  const all = { id, ...values, version: 1, created_at: now, updated_at: now };
  const columns = Object.keys(all);
  const marks = columns.map(() => '?').join(', ');
  writeSql(
    db,
    // Generic write: a new row is stamped by its trigger; the gateway backstop checks the outcome.
    `${SIGHT_CHECKED} INSERT INTO ${table} (${columns.join(', ')}) VALUES (${marks})`,
    Object.values(all),
  );
  return id;
}

export function updateRow(
  db: DatabaseSync,
  table: string,
  id: string,
  now: string,
  values: Record<string, Value>,
): void {
  const assignments = Object.keys(values).map((column) => `${column} = ?`);
  assignments.push('version = version + 1', 'updated_at = ?');
  // Generic write: callers fetched the row with requireRow, and the gateway backstop checks it.
  writeSql(db, `${SIGHT_CHECKED} UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ?`, [
    ...Object.values(values),
    now,
    id,
  ]);
}

export function outcome(
  recordType: string,
  id: string,
  before: Row | null,
  after: Row | null,
): HandlerOutcome {
  const version = (after ?? before)?.version ?? 1;
  return { recordType, recordId: id, before, after, result: { id, version } };
}

/** Re-reads the row after a write and builds the outcome. */
export function reload(
  db: DatabaseSync,
  table: string,
  type: string,
  id: string,
  before: Row | null,
): HandlerOutcome {
  return outcome(type, id, before, requireRow<Row>(db, table, id, type));
}

export function refuseIf(
  db: DatabaseSync,
  sql: string,
  params: Value[],
  status: number,
  message: string,
): void {
  if (db.prepare(sql).get(...params)) {
    throw new AppError(status, message);
  }
}
