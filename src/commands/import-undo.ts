import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** A committed batch can be undone for this many days. */
export const UNDO_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_LISTED = 10;

type Created = { id: string; table: string; type: string; name: string };
type Blocker = { name: string; type: string; why: string };

/** Where each imported kind lives: its table, audit type and the column a person knows it by. */
const KINDS: Record<string, { table: string; type: string; name: string }> = {
  company: { table: 'companies', type: 'company', name: 'legal_name' },
  contact: { table: 'contacts', type: 'contact', name: 'display_name' },
  deal: { table: 'deals', type: 'deal', name: 'name' },
  membership: { table: 'memberships', type: 'membership', name: 'member_number' },
  loan: { table: 'loans', type: 'loan', name: 'loan_number' },
  activity: { table: 'activities', type: 'activity', name: 'COALESCE(subject, kind)' },
  task: { table: 'tasks', type: 'task', name: 'title' },
};

/** A number that must stay unique is renamed on archive so the same file can be imported again. */
const NUMBER_COLUMN: Record<string, string> = {
  loans: 'loan_number',
  memberships: 'member_number',
};

/** Added by someone other than this import: a person, or another import's own row. */
const NOT_THIS_IMPORT = `(
  (created_by NOT LIKE 'import:%' AND created_by NOT LIKE 'system:%')
  OR (source_record_id IS NOT NULL AND source_record_id NOT IN
      (SELECT id FROM source_records WHERE batch_id = ?2)))`;

const taskOn = (column: string) =>
  `SELECT 1 FROM tasks WHERE ${column} = ?1 AND ${NOT_THIS_IMPORT}`;
const activityOn = (column: string) =>
  `SELECT 1 FROM activities WHERE ${NOT_THIS_IMPORT}
   AND id IN (SELECT activity_id FROM activity_links WHERE ${column} = ?1)`;
const recordOn = (table: string, column: string) =>
  `SELECT 1 FROM ${table} WHERE ${column} = ?1 AND ${NOT_THIS_IMPORT}`;

/** What others may have added to an imported record, which an undo would leave without a home. */
const ADDED: Record<string, [string, string][]> = {
  companies: [
    ['a task', taskOn('company_id')],
    ['an activity', activityOn('company_id')],
    ['a deal', recordOn('deals', 'company_id')],
    ['a loan', recordOn('loans', 'borrower_company_id')],
    ['a membership', recordOn('memberships', 'company_id')],
  ],
  contacts: [
    ['a task', taskOn('contact_id')],
    ['an activity', activityOn('contact_id')],
    ['a deal', recordOn('deals', 'primary_contact_id')],
    ['a membership', recordOn('memberships', 'contact_id')],
  ],
  deals: [
    ['a task', taskOn('deal_id')],
    ['an activity', activityOn('deal_id')],
  ],
  loans: [
    ['a task', taskOn('loan_id')],
    ['an activity', activityOn('loan_id')],
  ],
  memberships: [],
  activities: [],
  tasks: [],
};

/** The records the batch created: the first stored version of each source key sits in this batch. */
function createdBy(db: DatabaseSync, batchId: string): Created[] {
  const rows = db
    .prepare(
      `SELECT s.record_id AS id, s.record_type AS kind FROM source_records s
       WHERE s.batch_id = ? AND s.record_id <> '' AND NOT EXISTS (
         SELECT 1 FROM source_records e WHERE e.source_system = s.source_system
           AND e.source_key = s.source_key AND e.rowid < s.rowid)
       ORDER BY s.rowid`,
    )
    .all(batchId) as { id: string; kind: string }[];
  return rows.flatMap(({ id, kind }) => {
    const found = KINDS[kind];
    if (!found) {
      return [];
    }
    const row = db.prepare(`SELECT ${found.name} AS name FROM ${found.table} WHERE id = ?`).get(id);
    return [{ id, ...found, name: String((row as { name: string } | undefined)?.name ?? id) }];
  });
}

function changedByPerson(db: DatabaseSync, record: Created): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM audit_log WHERE record_type = ? AND record_id = ?
         AND actor_id NOT LIKE 'import:%' AND actor_id NOT LIKE 'system:%'`,
      )
      .get(record.type, record.id) !== undefined
  );
}

/** A later import stored another version of the row: the record holds values the batch did not set. */
function changedByLaterImport(db: DatabaseSync, record: Created, batchId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM source_records s JOIN source_records l
           ON l.source_system = s.source_system AND l.source_key = s.source_key AND l.rowid > s.rowid
         WHERE s.batch_id = ? AND s.record_id = ?`,
      )
      .get(batchId, record.id) !== undefined
  );
}

function blockersOf(db: DatabaseSync, record: Created, batchId: string): Blocker[] {
  const why: string[] = [];
  if (changedByPerson(db, record)) {
    why.push('changed by a person');
  }
  if (changedByLaterImport(db, record, batchId)) {
    why.push('changed by a later import');
  }
  for (const [what, sql] of ADDED[record.table] ?? []) {
    if (db.prepare(sql).get(record.id, batchId)) {
      why.push(`has ${what} added by someone else`);
    }
  }
  return why.map((reason) => ({ name: record.name, type: record.type, why: reason }));
}

function refuseWhenBlocked(blockers: Blocker[]): void {
  if (blockers.length === 0) {
    return;
  }
  const shown = blockers
    .slice(0, MAX_LISTED)
    .map((blocker) => `${blocker.name} (${blocker.type}): ${blocker.why}`);
  const more = blockers.length > MAX_LISTED ? `; and ${blockers.length - MAX_LISTED} more` : '';
  throw new AppError(409, `This import cannot be undone. ${shown.join('; ')}${more}.`);
}

function archive(db: DatabaseSync, record: Created, reason: string, now: string): AuditEntry {
  const before = requireRow<Row>(db, record.table, record.id, record.type);
  const numberColumn = NUMBER_COLUMN[record.table];
  const renamed = numberColumn
    ? {
        [numberColumn]: `${String((before as Record<string, unknown>)[numberColumn])} (undone ${record.id.slice(0, 8)})`,
      }
    : {};
  updateRow(db, record.table, record.id, now, { archived_at: now, ...renamed });
  // Read around the sight filter: the row is archived now and no longer visible to anyone.
  const after = db.prepare(`SELECT * FROM ${record.table} WHERE id = ?`).get(record.id);
  return {
    recordType: record.type,
    recordId: record.id,
    before,
    after: { ...(after as Row), archiveReason: reason },
  };
}

type Batch = { id: string; status: string; finished_at: string | null; summary: string | null };

function requireUndoable(db: DatabaseSync, id: string, now: string): Batch {
  const batch = requireRow<Batch>(db, 'import_batches', id, 'Import');
  if (batch.status !== 'committed' || !batch.finished_at) {
    throw new AppError(409, 'Only a committed import can be undone');
  }
  if (db.prepare('SELECT 1 FROM import_undos WHERE batch_id = ?').get(id)) {
    throw new AppError(409, 'This import was already undone');
  }
  if (Date.parse(now) - Date.parse(batch.finished_at) > UNDO_DAYS * DAY_MS) {
    throw new AppError(409, `An import can be undone for ${UNDO_DAYS} days; this one is older`);
  }
  return batch;
}

const undoSchema = z.strictObject({ batchId: idField });

const importUndo = defineCommand({
  schema: undoSchema,
  roles: ADMIN_ONLY,
  // The archived deals and loans leave every actor's sight by design.
  handsOff: true,
  handler: ({ db, actor, input, now }) => {
    const batch = requireUndoable(db, input.batchId, now);
    const file = (JSON.parse(batch.summary ?? '{}') as { file?: string }).file ?? 'the file';
    const reason = `Undo of import ${file}`;
    const records = createdBy(db, batch.id);
    refuseWhenBlocked(records.flatMap((record) => blockersOf(db, record, batch.id)));
    const related = records.map((record) => archive(db, record, reason, now));
    db.prepare(
      `UPDATE source_records SET source_key = 'undone:' || batch_id || ':' || source_key
       WHERE batch_id = ? AND record_id IN (${records.map(() => '?').join(', ') || "''"})`,
    ).run(batch.id, ...records.map((record) => record.id));
    db.prepare(
      'INSERT INTO import_undos (batch_id, undone_by, undone_at, reason, archived_count) VALUES (?, ?, ?, ?, ?)',
    ).run(batch.id, actor.id, now, reason, records.length);
    const after = { status: batch.status, undoneAt: now, reason };
    return {
      recordType: 'import_batch',
      recordId: batch.id,
      before: { status: batch.status },
      after,
      result: { id: batch.id, archived: records.length },
      related,
    };
  },
});

export const importUndoCommands: CommandRegistry = { 'import.undo': importUndo };
