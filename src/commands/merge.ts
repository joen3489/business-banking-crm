import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext, HandlerOutcome } from './gateway.ts';
import { recomputeLifecycle } from './memberships.ts';
import { APOLLO_COLUMNS, COMPANY_FIELDS, CONTACT_FIELDS, columnsToTake } from './merge-fields.ts';
import type { MergeField } from './merge-fields.ts';
import { moveContactMethods, undoContactMethods } from './merge-methods.ts';
import { moveCompanyRelations, undoCompanyRelations } from './merge-relations.ts';
import {
  CONTACT_MOVES,
  COMPANY_MOVES,
  countLinks,
  hasHiddenLinks,
  moveBack,
  moveLinks,
} from './merge-moves.ts';
import type { Move, Moved } from './merge-moves.ts';
import { idField, MANAGERS, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

const RELATION_COLUMNS = ['company_relations.company_a_id', 'company_relations.company_b_id'];

type Kind = {
  table: 'companies' | 'contacts';
  type: 'company' | 'contact';
  label: string;
  moves: readonly Move[];
  fields: readonly MergeField[];
  apollo: readonly string[];
};

const COMPANY: Kind = {
  table: 'companies',
  type: 'company',
  label: 'Company',
  moves: COMPANY_MOVES,
  fields: COMPANY_FIELDS,
  apollo: [],
};
const CONTACT: Kind = {
  table: 'contacts',
  type: 'contact',
  label: 'Contact',
  moves: CONTACT_MOVES,
  fields: CONTACT_FIELDS,
  apollo: APOLLO_COLUMNS,
};

type Record_ = Row & { archived_at: string | null; merged_into_id: string | null } & Record<
    string,
    unknown
  >;
type MergeRow = {
  id: string;
  survivor_id: string;
  loser_id: string;
  merged_at: string;
  restore_json: string;
  moved_json: string;
  survivor_counts_json: string;
  survivor_version: number;
  undone_at: string | null;
};

export const UNDO_DAYS = 7;
const DAY_MS = 86_400_000;

function requireActive(db: DatabaseSync, kind: Kind, id: string): Record_ {
  const row = requireRow<Record_>(db, kind.table, id, kind.label);
  if (row.archived_at !== null || row.merged_into_id !== null) {
    throw new AppError(
      409,
      `${kind.label} ${String(row.display_name ?? row.legal_name)} is archived; restore it first.`,
    );
  }
  return row;
}

function requireWholeSight(ctx: HandlerContext<unknown>, kind: Kind, ids: string[]): void {
  if (ids.some((id) => hasHiddenLinks(ctx.db, ctx.sight, kind.moves, id))) {
    throw new AppError(
      403,
      'Part of this record belongs to a team you cannot see. Ask an admin to merge it.',
    );
  }
}

function lifecycleAudits(db: DatabaseSync, kind: Kind, ids: string[], now: string): AuditEntry[] {
  const found = ids.map((id) =>
    recomputeLifecycle(db, { table: kind.table, type: kind.type, id }, now),
  );
  return found.filter((entry): entry is AuditEntry => entry !== null);
}

type MergeInput = { survivorId: string; loserId: string; takeFromLoser: string[] };

function mergeRecords(kind: Kind, ctx: HandlerContext<MergeInput>): HandlerOutcome {
  const { db, actor, input, now } = ctx;
  if (input.survivorId === input.loserId) {
    throw new AppError(
      400,
      `Choose two different ${kind.type === 'company' ? 'companies' : 'contacts'}.`,
    );
  }
  const survivor = requireActive(db, kind, input.survivorId);
  const loser = requireActive(db, kind, input.loserId);
  const unknown = input.takeFromLoser.filter(
    (key) => !kind.fields.some((field) => field.key === key),
  );
  if (unknown.length > 0) {
    throw new AppError(400, `Unknown field: ${unknown.join(', ')}`);
  }
  requireWholeSight(ctx as HandlerContext<unknown>, kind, [survivor.id, loser.id]);
  const taken = columnsToTake(kind.fields, input.takeFromLoser, survivor, loser, kind.apollo);
  const restore = Object.fromEntries(
    Object.keys(taken).map((column) => [column, survivor[column] ?? null]),
  );
  const mergeId = randomUUID();
  db.prepare(
    `INSERT INTO merges (id, record_type, survivor_id, loser_id, merged_by, merged_at, restore_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(mergeId, kind.type, survivor.id, loser.id, actor.id, now, JSON.stringify(restore));
  updateRow(db, kind.table, loser.id, now, { archived_at: now, merged_into_id: survivor.id });
  const moved = moveAll(db, kind, { from: loser.id, to: survivor.id });
  if (Object.keys(taken).length > 0) {
    updateRow(db, kind.table, survivor.id, now, taken as Record<string, string | number | null>);
  }
  const extra = lifecycleAudits(db, kind, [survivor.id, loser.id], now);
  const after = requireRow<Row>(db, kind.table, survivor.id, kind.label);
  db.prepare(
    `UPDATE merges SET moved_json = ?, survivor_counts_json = ?, survivor_version = ? WHERE id = ?`,
  ).run(
    JSON.stringify(moved),
    JSON.stringify(countLinks(db, kind.moves, survivor.id)),
    after.version,
    mergeId,
  );
  const loserAfter = requireRow<Row>(db, kind.table, loser.id, kind.label);
  const related: AuditEntry[] = [
    { recordType: kind.type, recordId: loser.id, before: loser, after: loserAfter },
    ...extra,
  ];
  return {
    recordType: kind.type,
    recordId: survivor.id,
    before: survivor,
    after,
    result: { id: survivor.id, version: after.version, mergeId },
    related,
  };
}

function moveAll(db: DatabaseSync, kind: Kind, ids: { from: string; to: string }): Moved {
  if (kind.type === 'contact') {
    return {
      ...moveLinks(db, kind.moves, ids, ['contact_methods.contact_id']),
      ...moveContactMethods(db, ids),
    };
  }
  return {
    ...moveLinks(db, kind.moves, ids, RELATION_COLUMNS),
    ...moveCompanyRelations(db, ids),
  };
}

function mergeCommand(kind: Kind) {
  return defineCommand({
    schema: z.strictObject({
      survivorId: idField,
      loserId: idField,
      takeFromLoser: z.array(z.string()).max(40).default([]),
    }),
    roles: MANAGERS,
    currentVersion: (db, input: MergeInput) =>
      (
        db.prepare(`SELECT version FROM ${kind.table} WHERE id = ?`).get(input.survivorId) as
          { version: number } | undefined
      )?.version,
    handler: (ctx) => mergeRecords(kind, ctx),
  });
}

function undoCheck(db: DatabaseSync, kind: Kind, merge: MergeRow, now: string): void {
  if (merge.undone_at !== null) {
    throw new AppError(409, 'This merge was already undone.');
  }
  if (Date.parse(now) - Date.parse(merge.merged_at) > UNDO_DAYS * DAY_MS) {
    throw new AppError(409, `A merge can be undone for ${UNDO_DAYS} days. This one is older.`);
  }
  const survivor = requireRow<Row>(db, kind.table, merge.survivor_id, kind.label);
  const counts = JSON.stringify(countLinks(db, kind.moves, merge.survivor_id));
  if (survivor.version !== merge.survivor_version || counts !== merge.survivor_counts_json) {
    throw new AppError(
      409,
      'Something was added to or changed on the merged record after the merge, so it cannot be undone automatically.',
    );
  }
}

function undoMerge(kind: Kind, ctx: HandlerContext<{ id: string }>): HandlerOutcome {
  const { db, actor, input, now } = ctx;
  if (!ctx.sight.all) {
    throw new AppError(403, 'Ask an admin to undo this merge.');
  }
  const merge = db
    .prepare('SELECT * FROM merges WHERE id = ? AND record_type = ?')
    .get(input.id, kind.type) as MergeRow | undefined;
  if (!merge) {
    throw new AppError(404, 'Merge not found');
  }
  undoCheck(db, kind, merge, now);
  const survivor = requireRow<Row>(db, kind.table, merge.survivor_id, kind.label);
  const loser = requireRow<Row>(db, kind.table, merge.loser_id, kind.label);
  const ids = { from: merge.survivor_id, to: merge.loser_id };
  const moved = JSON.parse(merge.moved_json) as Moved;
  moveBack(db, kind.moves, moved, ids);
  if (kind.type === 'contact') {
    undoContactMethods(db, moved);
  } else {
    undoCompanyRelations(db, moved);
  }
  const restore = JSON.parse(merge.restore_json) as Record<string, string | number | null>;
  if (Object.keys(restore).length > 0) {
    updateRow(db, kind.table, survivor.id, now, restore);
  }
  updateRow(db, kind.table, loser.id, now, { archived_at: null, merged_into_id: null });
  db.prepare('UPDATE merges SET undone_at = ?, undone_by = ? WHERE id = ?').run(
    now,
    actor.id,
    merge.id,
  );
  const extra = lifecycleAudits(db, kind, [survivor.id, loser.id], now);
  const after = requireRow<Row>(db, kind.table, survivor.id, kind.label);
  const loserAfter = requireRow<Row>(db, kind.table, loser.id, kind.label);
  return {
    recordType: kind.type,
    recordId: survivor.id,
    before: survivor,
    after,
    result: { id: loser.id, version: loserAfter.version },
    related: [
      { recordType: kind.type, recordId: loser.id, before: loser, after: loserAfter },
      ...extra,
    ],
  };
}

function undoCommand(kind: Kind) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: MANAGERS,
    handler: (ctx) => undoMerge(kind, ctx),
  });
}

export const mergeCommands: CommandRegistry = {
  'company.merge': mergeCommand(COMPANY),
  'company.undoMerge': undoCommand(COMPANY),
  'contact.merge': mergeCommand(CONTACT),
  'contact.undoMerge': undoCommand(CONTACT),
};
