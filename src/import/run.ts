import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommandWithin } from '../commands/index.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { readTable } from './csv.ts';
import { customColumns, customObjectOf, customValueInputs } from './custom-columns.ts';
import type { CustomColumn } from './custom-columns.ts';
import { CellError, MAPPINGS, mapRow } from './mappings.ts';
import type { Kind, System } from './mappings.ts';
import { resolveRow } from './resolve.ts';
import type { ResolveContext } from './resolve.ts';

export type ImportOptions = {
  system: System;
  kind: Kind;
  file: string;
  commit: boolean;
  /** A user id or Entra object id; must be an active admin. */
  actor: string;
  /** Where the detailed report goes; `data/imports` by default. */
  reportDir?: string;
};

type RowNote = { row: number; message: string };
type DuplicateNote = {
  row: number;
  field: string;
  value: string;
  existingIds: string[];
  earlierRows: number[];
};

export type ImportSummary = {
  system: string;
  kind: string;
  file: string;
  mode: 'dry_run' | 'commit';
  rowsRead: number;
  /** Records created (or, in a dry run, that would be). */
  created: number;
  skippedAlreadyImported: number;
  duplicates: DuplicateNote[];
  errors: RowNote[];
  warnings: RowNote[];
  droppedColumns: string[];
};

type Outcome = 'created' | 'skipped' | 'error';
type Counters = { createdBy: Map<string, number>; rows: { row: number; outcome: Outcome }[] };

function findAdmin(db: DatabaseSync, reference: string) {
  const user = db
    .prepare(
      `SELECT id, display_name FROM users
       WHERE (id = ? OR entra_oid = ?) AND role = 'admin' AND status = 'active'`,
    )
    .get(reference, reference) as { id: string; display_name: string } | undefined;
  if (!user) {
    throw new AppError(403, 'The import actor must be an active admin');
  }
  return user;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** What the database already holds for this source key: the same content, other content, or nothing. */
function priorImport(db: DatabaseSync, system: string, key: string, sha: string) {
  const rows = db
    .prepare('SELECT raw_sha256 FROM source_records WHERE source_system = ? AND source_key = ?')
    .all(system, key) as { raw_sha256: string }[];
  if (!rows.length) {
    return 'none';
  }
  return rows.some((row) => row.raw_sha256 === sha) ? 'same' : 'changed';
}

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

function noteDuplicate(
  job: RowJob,
  row: number,
  found: NonNullable<ReturnType<typeof resolveRow>['duplicate']>,
) {
  const earlierRows = found.existingIds.flatMap((id) => job.counters.createdBy.get(id) ?? []);
  const existingIds = found.existingIds.filter((id) => !job.counters.createdBy.has(id));
  job.summary.duplicates.push({
    row,
    field: found.field,
    value: found.value,
    existingIds,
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

function processRow(job: RowJob, row: { number: number; cells: Record<string, string> }): Outcome {
  const { options, db, summary } = job;
  const mapping = MAPPINGS[options.kind];
  const mapped = mapRow(mapping, row.cells);
  const key = `${mapping.recordType}:${mapped.key}`;
  const payload = JSON.stringify(row.cells);
  const prior = priorImport(db, mapping.system, key, sha256(payload));
  if (prior === 'same') {
    summary.skippedAlreadyImported += 1;
    return 'skipped';
  }
  if (prior === 'changed') {
    throw new CellError('Already imported with different values; changes are not applied');
  }
  const resolved = resolveRow(job.context, options.kind, mapped.key, mapped.values);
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
function attemptRow(job: RowJob, row: { number: number; cells: Record<string, string> }): Outcome {
  job.db.exec('SAVEPOINT import_row');
  try {
    const outcome = processRow(job, row);
    job.db.exec('RELEASE import_row');
    return outcome;
  } catch (error) {
    job.db.exec('ROLLBACK TO import_row');
    job.db.exec('RELEASE import_row');
    if (error instanceof CellError || error instanceof AppError) {
      job.summary.errors.push({ row: row.number, message: error.message });
      return 'error';
    }
    throw error;
  }
}

function finishBatch(db: DatabaseSync, batchId: string, status: string, summary: ImportSummary) {
  db.prepare('UPDATE import_batches SET status = ?, finished_at = ?, summary = ? WHERE id = ?').run(
    status,
    new Date().toISOString(),
    JSON.stringify(summary),
    batchId,
  );
}

export type ImportResult = { batchId: string; summary: ImportSummary; reportPath: string };

function newSummary(options: ImportOptions, rowsRead: number, dropped: string[]): ImportSummary {
  return {
    system: options.system,
    kind: options.kind,
    file: basename(options.file),
    mode: options.commit ? 'commit' : 'dry_run',
    rowsRead,
    created: 0,
    skippedAlreadyImported: 0,
    duplicates: [],
    errors: [],
    warnings: [],
    droppedColumns: dropped,
  };
}

function insertBatch(db: DatabaseSync, options: ImportOptions, adminId: string): string {
  const batchId = randomUUID();
  db.prepare(
    `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    batchId,
    `${options.system} ${options.kind}`,
    basename(dirname(options.file)),
    new Date().toISOString(),
    options.commit ? 'failed' : 'dry_run',
    adminId,
  );
  return batchId;
}

/** Reads one CSV file. A dry run rolls everything back but the batch row; `commit` keeps it all or nothing. */
export function runImport(db: DatabaseSync, options: ImportOptions): ImportResult {
  const mapping = MAPPINGS[options.kind];
  if (mapping.system !== options.system) {
    throw new AppError(400, `${options.kind} come from ${mapping.system}, not ${options.system}`);
  }
  const admin = findAdmin(db, options.actor);
  const table = readTable(readFileSync(options.file, 'utf8'));
  const allowed = new Set([mapping.keyHeader, ...mapping.columns.map((column) => column.header)]);
  const custom = customColumns(db, options.kind, table.headers, allowed);
  for (const column of custom) {
    allowed.add(column.header);
  }
  const dropped = table.headers.filter((name) => !allowed.has(name));
  const summary = newSummary(options, table.rows.length, dropped);
  const batchId = insertBatch(db, options, admin.id);
  const actor: Actor = {
    id: `import:${admin.id}`,
    name: admin.display_name,
    role: 'admin',
    via: 'import',
  };
  const counters: Counters = { createdBy: new Map(), rows: [] };
  const context = { db, adminUserId: admin.id, today: configuredToday() };
  const file = summary.file;
  const job: RowJob = { db, actor, batchId, options, file, context, custom, summary, counters };
  const keptColumns = (name: string) => allowed.has(name);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of table.rows) {
      if (row.error) {
        summary.errors.push({ row: row.number, message: row.error });
        counters.rows.push({ row: row.number, outcome: 'error' });
        continue;
      }
      const cells = Object.fromEntries(
        Object.entries(row.cells).filter(([name]) => keptColumns(name)),
      );
      counters.rows.push({ row: row.number, outcome: attemptRow(job, { ...row, cells }) });
    }
  } catch (error) {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, 'failed', summary);
    throw error;
  }
  const keep = options.commit && summary.errors.length === 0;
  if (keep) {
    finishBatch(db, batchId, 'committed', summary);
    db.exec('COMMIT');
  } else {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, options.commit ? 'failed' : 'dry_run', summary);
  }
  return { batchId, summary, reportPath: writeReport(options, batchId, summary, counters) };
}

function writeReport(
  options: ImportOptions,
  batchId: string,
  summary: ImportSummary,
  counters: Counters,
) {
  const directory = options.reportDir ?? 'data/imports';
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${batchId}.json`);
  writeFileSync(path, JSON.stringify({ batchId, summary, rows: counters.rows }, null, 2));
  return path;
}
