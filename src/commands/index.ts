import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { branchCreate, branchRename } from './branches.ts';
import { userCommands } from './users.ts';
import { dryRun, execute, executeWithin } from './gateway.ts';
import type { CommandRegistry, DryRun } from './gateway.ts';

/** Every command, by name. Each module adds its commands here. */
export const commandRegistry: CommandRegistry = {
  'branch.create': branchCreate,
  'branch.rename': branchRename,
  ...userCommands,
};

export function runCommand(db: DatabaseSync, actor: Actor, request: unknown): unknown {
  return execute(db, actor, request, commandRegistry);
}

/** Like runCommand, but inside a transaction the caller already opened. */
export function runCommandWithin(db: DatabaseSync, actor: Actor, request: unknown): unknown {
  return executeWithin(db, actor, request, commandRegistry);
}

/** Runs a command and rolls it back, returning what it would have changed. */
export function dryRunCommand(db: DatabaseSync, actor: Actor, request: unknown): DryRun {
  return dryRun(db, actor, request, commandRegistry);
}
