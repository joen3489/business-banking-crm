import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommandWithin } from '../commands/index.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { findAdmin } from './admin.ts';
import { finishBatch, insertBatch, sha256, writeReport } from './batch.ts';
import { failedRowsPath, writeFailedRows } from './failed-rows.ts';
import { readFile } from './read-file.ts';
import { errorNotes, mapOrExplain } from './row-problems.ts';
import type { RowCells } from './row-problems.ts';
import { customObjectOf, customValueInputs } from './custom-columns.ts';
import type { CustomColumn } from './custom-columns.ts';
import { CellError, MAPPINGS, mapRow } from './mappings.ts';
import type { Kind, System } from './mappings.ts';
import { noteUnmapped } from './mapping-lookup.ts';
import { resolveRow } from './resolve.ts';
import type { ResolveContext } from './resolve.ts';
import { newSummary } from './summary.ts';
import type { Counters, ImportSummary, Outcome } from './summary.ts';
import { planUpdate } from './update-plan.ts';

export type ImportOptions = {
  system: System;
  kind: Kind;
  file: string;
  commit: boolean;
  /** A user id or Entra object id; must be an active admin. */
  actor: string;
  /** Where the detailed report goes; `data/imports` by default. */
  reportDir?: string;
  /** Let a changed source value replace a field a person edited in the CRM since the last import. */
  overwriteCrmEdits?: boolean;
  /** Commit the rows that passed and leave out the refused ones, which stay in the failed rows file. */
  leaveOutRefused?: boolean;
};

export type { ImportSummary } from './summary.ts';

/** What the database already holds for this source key: the same content, other content, or nothing. */
function priorImport(db: DatabaseSync, system: string, key: string, sha: string) {
  const latest = db
    .prepare(
      `SELECT raw_sha256 FROM source_records WHERE source_system = ? AND source_key = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(system, key) as { raw_sha256: string } | undefined;
  if (!latest) {
    return 'none';
  }
  return latest.raw_sha256 === sha ? 'same' : 'changed';
}

/** Notes, calls, meetings and tasks are written once; a changed row is reported and left alone. */
const HISTORY: ReadonlySet<Kind> = new Set(['activities', 'tasks']);

type RowJob = {
  db: DatabaseSync;
  actor: Actor;
  batchId: string;
  options: ImportOptions;
  file: string;
  context: ResolveContext;
  custom: CustomColumn[];
  summary: ImportSummary;
  counters: Counters;
};

/**
 * The stored version of this exact row, if the key already holds one (a file that goes back to older
 * content), so it is reused instead of colliding with the unique key and content hash.
 */
function versionOf(job: RowJob, row: { number: number; payload: string }, key: string) {
  const old = job.db
    .prepare(
      `SELECT id FROM source_records WHERE source_system = ? AND source_key = ? AND raw_sha256 = ?`,
    )
    .get(MAPPINGS[job.options.kind].system, key, sha256(row.payload)) as { id: string } | undefined;
  return old ? { id: old.id, fresh: false } : { id: insertSource(job, row, key), fresh: true };
}

function insertSource(job: RowJob, row: { number: number; payload: string }, key: string): string {
  const id = randomUUID();
  job.db
    .prepare(
      `INSERT INTO source_records
         (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256,
          payload, record_type, record_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
    )
    .run(
      id,
      job.batchId,
      MAPPINGS[job.options.kind].system,
      job.file,
      `row ${row.number}`,
      key,
      sha256(row.payload),
      row.payload,
      MAPPINGS[job.options.kind].recordType,
      new Date().toISOString(),
    );
  return id;
}

/** The existing records a duplicate matched, by name, so the batch page can link to them. */
function existingRecords(job: RowJob, ids: string[]): { id: string; name: string }[] {
  const people = job.options.kind === 'contacts';
  const sql = people
    ? 'SELECT display_name AS name FROM contacts WHERE id = ?'
    : 'SELECT legal_name AS name FROM companies WHERE id = ?';
  return ids.map((id) => {
    const found = job.db.prepare(sql).get(id) as { name: string } | undefined;
    return { id, name: found?.name ?? id };
  });
}

function noteDuplicate(
  job: RowJob,
  row: number,
  found: NonNullable<ReturnType<typeof resolveRow>['duplicate']>,
) {
  const earlierRows = found.existingIds.flatMap((id) => job.counters.createdBy.get(id) ?? []);
  const existingIds = found.existingIds.filter((id) => !job.counters.createdBy.has(id));
  const existing = existingRecords(job, existingIds);
  job.summary.duplicates.push({
    row,
    field: found.field,
    value: found.value,
    existingIds,
    existing,
    earlierRows,
  });
}

/** Columns that name a custom field fill it on the new record; a bad value makes the row an error. */
function setCustomValues(
  job: RowJob,
  recordId: string,
  row: { number: number; cells: Record<string, string> },
) {
  const object = customObjectOf(job.options.kind);
  const values = customValueInputs(job.db, job.custom, row.cells);
  if (!object || values.length === 0) {
    return;
  }
  runCommandWithin(job.db, job.actor, {
    command: 'customValue.setMany',
    idempotencyKey: `${job.batchId}:${row.number}:custom`,
    input: { object, recordId, values },
  });
}

type Mapped = ReturnType<typeof mapRow>;

function linkVersion(job: RowJob, sourceRecordId: string, recordId: string): void {
  job.db
    .prepare('UPDATE source_records SET record_id = ? WHERE id = ?')
    .run(recordId, sourceRecordId);
}

/** The CRM already matches, or only unapplied columns differ: keep the new version so the row stops showing as changed. */
function keepVersion(
  job: RowJob,
  source: { id: string; fresh: boolean },
  recordId: string,
): Outcome {
  if (source.fresh) {
    linkVersion(job, source.id, recordId);
  }
  job.summary.matched = (job.summary.matched ?? 0) + 1;
  return 'skipped';
}

/** A source row that changed since the last import: show its field differences and apply them unless a person edited the CRM. */
function applyChange(
  job: RowJob,
  row: { number: number; payload: string },
  found: { key: string; mapped: Mapped; resolved: ReturnType<typeof resolveRow> },
): Outcome {
  const { summary } = job;
  if (HISTORY.has(job.options.kind)) {
    return leaveHistory(summary, row.number, found.key);
  }
  const plan = planUpdate(
    job.context,
    job.options.kind,
    found.mapped.key,
    found.mapped.values,
    found.resolved.data,
    job.options.overwriteCrmEdits === true,
  );
  const shown = [...plan.changes, ...plan.conflicts];
  (summary.changed ??= []).push({ row: row.number, key: found.mapped.key, fields: shown });
  const notes = [
    ...plan.warnings,
    ...plan.ignored.map((column) => `${column} changed; a re-import does not apply it`),
  ];
  summary.warnings.push(...notes.map((message) => ({ row: row.number, message })));
  if (plan.conflicts.length > 0) {
    (summary.conflicts ??= []).push({
      row: row.number,
      key: found.mapped.key,
      fields: plan.conflicts,
    });
    return 'skipped';
  }
  const source = versionOf(job, row, found.key);
  if (plan.changes.length === 0) {
    return keepVersion(job, source, plan.recordId);
  }
  runCommandWithin(job.db, job.actor, {
    command: 'import.update',
    idempotencyKey: `${job.batchId}:${row.number}`,
    input: {
      kind: job.options.kind,
      recordId: plan.recordId,
      ...(source.fresh ? { sourceRecordId: source.id } : {}),
      changes: plan.apply,
      extras: plan.extras,
      balanceAsOf: job.context.today,
    },
  });
  summary.updated = (summary.updated ?? 0) + 1;
  return 'updated';
}

function leaveHistory(summary: ImportSummary, row: number, key: string): Outcome {
  const message = `${key} changed since it was imported; history already in the CRM is not rewritten`;
  summary.warnings.push({ row, message });
  return 'skipped';
}

function processRow(job: RowJob, row: RowCells): Outcome {
  const { options, db, summary } = job;
  const mapping = MAPPINGS[options.kind];
  const mapped = mapOrExplain(job.context, options.kind, row.cells);
  const key = `${mapping.recordType}:${mapped.key}`;
  for (const message of mapped.warnings) {
    summary.warnings.push({ row: row.number, message });
  }
  const payload = JSON.stringify(row.cells);
  const earlier = job.counters.keyRows.get(key);
  if (earlier && earlier.sha !== sha256(payload)) {
    throw new CellError(
      `${mapping.keyHeader} ${mapped.key} is already on row ${earlier.row} with different content; a key may appear once in a file`,
    );
  }
  job.counters.keyRows.set(key, earlier ?? { row: row.number, sha: sha256(payload) });
  const prior = priorImport(db, mapping.system, key, sha256(payload));
  if (prior === 'same') {
    summary.skippedAlreadyImported += 1;
    return 'skipped';
  }
  const resolved = resolveRow(job.context, options.kind, mapped.key, mapped.values);
  if (prior === 'changed') {
    return applyChange(job, { number: row.number, payload }, { key, mapped, resolved });
  }
  const sourceRecordId = insertSource(job, { number: row.number, payload }, key);
  const created = runCommandWithin(db, job.actor, {
    command: 'import.row',
    idempotencyKey: `${job.batchId}:${row.number}`,
    input: { kind: options.kind, sourceRecordId, data: resolved.data },
  }) as { id: string };
  if (resolved.duplicate) {
    noteDuplicate(job, row.number, resolved.duplicate);
  }
  for (const message of resolved.warnings) {
    summary.warnings.push({ row: row.number, message });
  }
  setCustomValues(job, created.id, row);
  job.counters.createdBy.set(created.id, row.number);
  summary.created += 1;
  return 'created';
}

/** One row inside its own savepoint, so a bad row is reported and undone without stopping the file. */
function attemptRow(job: RowJob, row: RowCells): Outcome {
  job.db.exec('SAVEPOINT import_row');
  const warned = job.summary.warnings.length;
  try {
    const outcome = processRow(job, row);
    job.db.exec('RELEASE import_row');
    return outcome;
  } catch (error) {
    job.db.exec('ROLLBACK TO import_row');
    job.db.exec('RELEASE import_row');
    if (error instanceof CellError || error instanceof AppError) {
      job.summary.warnings.length = warned;
      job.summary.errors.push(...errorNotes(job.options.kind, row, error));
      return 'error';
    }
    throw error;
  }
}

export type ImportResult = {
  batchId: string;
  summary: ImportSummary;
  reportPath: string;
  /** The CSV of failed rows, written beside the report when any row failed. */
  failedRowsPath?: string;
};

type ReadRow = {
  number: number;
  error?: string | undefined;
  cells: Record<string, string>;
};

const isBlank = (row: ReadRow) => Object.values(row.cells).every((cell) => cell === '');

/** Every row in turn, unless values with no mapping stopped the run. Fully blank rows are skipped. */
function runRows(job: RowJob, rows: ReadRow[]): void {
  if ((job.summary.unmapped ?? []).length > 0) {
    return;
  }
  for (const row of rows) {
    if (isBlank(row)) {
      job.summary.blankRows = (job.summary.blankRows ?? 0) + 1;
      job.counters.rows.push({ row: row.number, outcome: 'skipped' });
    } else if (row.error) {
      job.summary.errors.push(...errorNotes(job.options.kind, row, new CellError(row.error)));
      job.counters.rows.push({ row: row.number, outcome: 'error' });
    } else {
      job.counters.rows.push({ row: row.number, outcome: attemptRow(job, row) });
    }
  }
}

/**
 * Whether a run is kept: a commit with no refused rows, or one where the admin chose to leave the
 * refused rows out, which are then noted in the summary.
 */
function shouldKeep(options: ImportOptions, summary: ImportSummary): boolean {
  const refused = [...new Set(summary.errors.map((note) => note.row))];
  const keep = options.commit && (refused.length === 0 || options.leaveOutRefused === true);
  if (keep && refused.length > 0) {
    summary.leftOutRows = refused;
  }
  return keep;
}

/** Reads one CSV file. A dry run rolls everything back but the batch row; `commit` keeps it all or nothing. */
export function runImport(db: DatabaseSync, options: ImportOptions): ImportResult {
  const mapping = MAPPINGS[options.kind];
  if (mapping.system !== options.system) {
    throw new AppError(400, `${options.kind} come from ${mapping.system}, not ${options.system}`);
  }
  const admin = findAdmin(db, options.actor);
  const { rows, custom, facts, kept } = readFile(options, db);
  const summary = newSummary(options, rows.length, facts);
  const label = `${options.system} ${options.kind}`;
  const batchId = insertBatch(db, {
    label,
    file: options.file,
    commit: options.commit,
    adminId: admin.id,
  });
  const actor: Actor = {
    id: `import:${admin.id}`,
    name: admin.display_name,
    role: 'admin',
    via: 'import',
  };
  const counters: Counters = { createdBy: new Map(), keyRows: new Map(), rows: [] };
  const context = { db, adminUserId: admin.id, today: configuredToday() };
  const file = summary.file;
  const job: RowJob = { db, actor, batchId, options, file, context, custom, summary, counters };
  noteUnmapped(db, options.kind, rows, summary);
  db.exec('BEGIN IMMEDIATE');
  try {
    runRows(job, rows);
  } catch (error) {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, 'failed', summary);
    throw error;
  }
  const failedPath =
    summary.errors.length > 0 ? failedRowsPath(options.reportDir, batchId) : undefined;
  if (failedPath) {
    summary.failedRowsFile = failedPath;
  }
  if (shouldKeep(options, summary)) {
    finishBatch(db, batchId, 'committed', summary);
    db.exec('COMMIT');
  } else {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, options.commit ? 'failed' : 'dry_run', summary);
  }
  if (failedPath) {
    writeFailedRows(failedPath, kept, rows, summary.errors);
  }
  const reportPath = writeReport(options.reportDir, batchId, summary, counters.rows);
  return { batchId, summary, reportPath, ...(failedPath ? { failedRowsPath: failedPath } : {}) };
}
