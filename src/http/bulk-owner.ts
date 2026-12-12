import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { canSee, unitOfUser } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { runCommandWithin } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { isRmSetInTableau } from '../tableau/lock.ts';

export const BULK_KINDS = ['deals', 'companies', 'contacts'] as const;
export type BulkKind = (typeof BULK_KINDS)[number];

type KindInfo = { table: string; command: string; record: string; field: string };

export const KIND_INFO: Record<BulkKind, KindInfo> = {
  deals: { table: 'deals', command: 'deal.setOwner', record: 'deal', field: 'dealId' },
  companies: {
    table: 'companies',
    command: 'company.setOwner',
    record: 'company',
    field: 'companyId',
  },
  contacts: {
    table: 'contacts',
    command: 'contact.setOwner',
    record: 'contact',
    field: 'contactId',
  },
};

export type SkipCode = 'hidden' | 'tableau' | 'same' | 'outside' | 'other';

/** Why a record stayed where it was, in the words a manager reads. */
export const SKIP_TEXT: Record<SkipCode, string> = {
  hidden: 'could not be found',
  tableau: 'its relationship manager is set in Tableau; change it there',
  same: 'already has that owner',
  outside: 'it is outside the teams you manage',
  other: 'could not be moved',
};

export type Assignment = { id: string; ownerId: string | null };
export type MoveResult = { moved: string[]; skipped: SkipCode[] };

type Current = { owner_id: string | null; version: number };

/** A manager may only hand records to people on teams they manage; an admin to anyone. */
export function assertManagesOwner(db: DatabaseSync, actor: Actor, ownerId: string | null): void {
  const { manages } = sightOf(db, actor);
  if (ownerId === null || manages === 'all') {
    return;
  }
  if (!manages.includes(unitOfUser(db, ownerId))) {
    throw new AppError(403, 'You can only give records to people on teams you manage');
  }
}

function skipCodeOf(error: unknown): SkipCode {
  if (!(error instanceof AppError)) {
    throw error;
  }
  if (error.status === 404) {
    return 'hidden';
  }
  return error.status === 403 ? 'outside' : 'other';
}

function blockedBefore(
  db: DatabaseSync,
  actor: Actor,
  kind: BulkKind,
  id: string,
  current: Current | undefined,
  ownerId: string | null,
): SkipCode | null {
  const visible = kind !== 'deals' || canSee(db, sightOf(db, actor), 'deals', id);
  if (!current || !visible) {
    return 'hidden';
  }
  if (current.owner_id === ownerId) {
    return 'same';
  }
  return kind === 'companies' && isRmSetInTableau(db, id) ? 'tableau' : null;
}

function moveOne(db: DatabaseSync, actor: Actor, kind: BulkKind, move: Assignment, batch: string) {
  const info = KIND_INFO[kind];
  const current = db
    .prepare(`SELECT owner_id, version FROM ${info.table} WHERE id = ?`)
    .get(move.id) as Current | undefined;
  const blocked = blockedBefore(db, actor, kind, move.id, current, move.ownerId);
  if (blocked || !current) {
    return blocked ?? 'hidden';
  }
  try {
    runCommandWithin(db, actor, {
      command: info.command,
      idempotencyKey: `${batch}:${move.id}`,
      expectedVersion: current.version,
      input: { id: move.id, ownerId: move.ownerId },
    });
    return null;
  } catch (error) {
    return skipCodeOf(error);
  }
}

/**
 * Gives each record its owner with that record's own owner command, all in one transaction, so every
 * change has its audit entry. A record that cannot move is skipped with a reason; the rest go.
 */
export function moveRecords(
  db: DatabaseSync,
  actor: Actor,
  kind: BulkKind,
  moves: Assignment[],
): MoveResult {
  const batch = randomUUID();
  const result: MoveResult = { moved: [], skipped: [] };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const move of moves) {
      const skip = moveOne(db, actor, kind, move, batch);
      if (skip) {
        result.skipped.push(skip);
      } else {
        result.moved.push(move.id);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return result;
}

type AuditOwner = { before_json: string | null; after_json: string | null };

/**
 * What Undo restores: for each record still owned by `ownerId`, the owner it had before this
 * actor's latest owner change. Read from the audit log, so a hand-made request cannot name an owner.
 */
export function previousOwners(
  db: DatabaseSync,
  actor: Actor,
  kind: BulkKind,
  ids: string[],
  ownerId: string,
): Assignment[] {
  const info = KIND_INFO[kind];
  const latest = db.prepare(
    `SELECT before_json, after_json FROM audit_log
     WHERE record_type = ? AND record_id = ? AND command = ? AND actor_id = ?
     ORDER BY id DESC LIMIT 1`,
  );
  const restores: Assignment[] = [];
  for (const id of ids) {
    const row = latest.get(info.record, id, info.command, actor.id) as AuditOwner | undefined;
    const after = JSON.parse(row?.after_json ?? '{}') as { owner_id?: string | null };
    const before = JSON.parse(row?.before_json ?? '{}') as { owner_id?: string | null };
    if (row && after.owner_id === ownerId) {
      restores.push({ id, ownerId: before.owner_id ?? null });
    }
  }
  return restores;
}
