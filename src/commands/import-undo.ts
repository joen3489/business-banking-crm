import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { configuredDateOf } from '../dates.ts';
import { AppError } from '../errors.ts';
import { shortDate } from '../insights/format.ts';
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

/** Rows of batches that were undone no longer hold anything up. */
const UNDONE_SOURCES = `SELECT us.id FROM source_records us JOIN import_undos uu ON uu.batch_id = us.batch_id`;

/**
 * Added by someone other than this import: a person, or another import's own row. Rows of an import
 * that was undone (archived with it) no longer count. History keeps its owner as the author, so the
 * undone check comes before the author check.
 */
const NOT_THIS_IMPORT = `(
  coalesce(source_record_id, '') NOT IN (${UNDONE_SOURCES}) AND (
    (created_by NOT LIKE 'import:%' AND created_by NOT LIKE 'system:%')
    OR (source_record_id IS NOT NULL AND source_record_id NOT IN
        (SELECT id FROM source_records WHERE batch_id = ?2))))`;

/** What may hang off an imported record: a label, the table, and the column that points at it. */
type Hanging = [label: string, table: string, column: string];

/** The rows of `table` that point at record `?1`, with an optional join; activities point through their links. */
function pointingAt(table: string, column: string, join = ''): string {
  return table === 'activities'
    ? `FROM activities x ${join} WHERE x.id IN (SELECT activity_id FROM activity_links WHERE ${column} = ?1)`
    : `FROM ${table} x ${join} WHERE x.${column} = ?1`;
}

/** What others may have added to an imported record, which an undo would leave without a home. */
const ADDED: Record<string, Hanging[]> = {
  companies: [
    ['a task', 'tasks', 'company_id'],
    ['an activity', 'activities', 'company_id'],
    ['a deal', 'deals', 'company_id'],
    ['a loan', 'loans', 'borrower_company_id'],
    ['a membership', 'memberships', 'company_id'],
  ],
  contacts: [
    ['a task', 'tasks', 'contact_id'],
    ['an activity', 'activities', 'contact_id'],
    ['a deal', 'deals', 'primary_contact_id'],
    ['a membership', 'memberships', 'contact_id'],
  ],
  deals: [
    ['a task', 'tasks', 'deal_id'],
    ['an activity', 'activities', 'deal_id'],
  ],
  loans: [
    ['a task', 'tasks', 'loan_id'],
    ['an activity', 'activities', 'loan_id'],
  ],
};

/** Other import batches, not undone, whose rows hang off a record or store a later version of it. */
function laterBatchIds(db: DatabaseSync, record: Created, batchId: string): string[] {
  const kept = `s.batch_id <> ?2 AND s.batch_id NOT IN (SELECT batch_id FROM import_undos)`;
  const source = 'JOIN source_records s ON s.id = x.source_record_id';
  const hanging = (ADDED[record.table] ?? []).map(
    ([, table, column]) => `SELECT s.batch_id ${pointingAt(table, column, source)} AND ${kept}`,
  );
  const versions = `SELECT s.batch_id FROM source_records o JOIN source_records s
    ON s.source_system = o.source_system AND s.source_key = o.source_key AND s.rowid > o.rowid
    WHERE o.batch_id = ?2 AND o.record_id = ?1 AND ${kept}`;
  const rows = db.prepare([...hanging, versions].join(' UNION ')).all(record.id, batchId);
  return (rows as { batch_id: string }[]).map((row) => row.batch_id);
}

/** Refuses with a sentence naming the later imports, by file and date, that must be undone first. */
function refuseWhenLaterImports(db: DatabaseSync, records: Created[], batchId: string): void {
  const ids = [...new Set(records.flatMap((record) => laterBatchIds(db, record, batchId)))];
  if (ids.length === 0) {
    return;
  }
  const named = db
    .prepare(
      `SELECT summary, finished_at FROM import_batches WHERE id IN (${ids.map(() => '?').join(', ')})
       ORDER BY finished_at, id`,
    )
    .all(...ids) as { summary: string | null; finished_at: string | null }[];
  const files = named.map((batch) => {
    const file = (JSON.parse(batch.summary ?? '{}') as { file?: string }).file ?? 'a later file';
    const day = batch.finished_at ? shortDate(configuredDateOf(batch.finished_at)) : '';
    return day ? `${file} (${day})` : file;
  });
  const list = files.length > 1 ? `${files.slice(0, -1).join(', ')} and ${files.at(-1)}` : files[0];
  throw new AppError(
    409,
    `This import cannot be undone yet: later imports use its records. Undo ${list} first.`,
  );
}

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
  for (const [what, table, column] of ADDED[record.table] ?? []) {
    const sql = `SELECT 1 ${pointingAt(table, column)} AND ${NOT_THIS_IMPORT}`;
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
    refuseWhenLaterImports(db, records, batch.id);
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
