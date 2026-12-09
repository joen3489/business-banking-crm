import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../src/commands/index.ts';
import { AppError } from '../src/errors.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import type { Actor } from '../src/auth/actor.ts';

export const ADMIN: Actor = { id: 'test-admin', name: 'Test Admin', role: 'admin' };
export const MANAGER: Actor = { id: 'test-manager', name: 'Test Manager', role: 'manager' };
export const BANKER: Actor = { id: 'test-banker', name: 'Test Banker', role: 'banker' };
/** A second banker, for tests proving one banker's private data is refused to another. */
export const OTHER_BANKER: Actor = { id: 'test-banker-2', name: 'Other Banker', role: 'banker' };
export const ANALYST: Actor = { id: 'test-analyst', name: 'Test Analyst', role: 'analyst' };

export const TEST_ACTORS: readonly Actor[] = [ADMIN, MANAGER, BANKER, OTHER_BANKER, ANALYST];

/** Inserts a user row for an actor, so records it owns satisfy their foreign keys. */
export function addUser(db: DatabaseSync, actor: Actor, email = `${actor.id}@example.test`): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, display_name, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
  ).run(actor.id, email, actor.name, actor.role, now, now);
}

/** A migrated in-memory database with a user row for every test actor. */
export function freshDatabase(): DatabaseSync {
  const db = openDatabase(':memory:');
  migrate(db);
  for (const actor of TEST_ACTORS) {
    addUser(db, actor);
  }
  return db;
}

export function count(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

/** Runs a command with a fresh idempotency key and returns its { id, version } result. */
export function run(
  db: DatabaseSync,
  actor: Actor,
  command: string,
  input: Record<string, unknown>,
  expectedVersion?: number,
): { id: string; version: number } {
  return runCommand(db, actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion,
  }) as { id: string; version: number };
}

export function statusOf(action: () => unknown): number {
  try {
    action();
  } catch (error) {
    if (error instanceof AppError) {
      return error.status;
    }
    throw error;
  }
  return 0;
}
