import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { runCommandWithin } from '../commands/index.ts';
import { isEmail, normalizeEmail, normalizeName } from '../domain/normalize.ts';
import { AppError } from '../errors.ts';
import { findAdmin } from './admin.ts';
import { finishBatch, insertBatch, sha256, writeReport } from './batch.ts';
import { readTable } from './csv.ts';
import type { CsvRow } from './csv.ts';

export type ProspectImportOptions = {
  listName: string;
  file: string;
  commit: boolean;
  /** The admin who runs the import: a user id or Entra object id. */
  actor: string;
  /** Email of the user who will own the list. */
  asEmail: string;
  reportDir?: string;
};

type RowNote = { row: number; message: string };

export type ProspectSummary = {
  system: 'prospects';
  kind: 'prospects';
  file: string;
  mode: 'dry_run' | 'commit';
  listName: string;
  listCreated: boolean;
  rowsRead: number;
  /** Records created: companies and contacts. */
  created: number;
  companiesCreated: number;
  contactsCreated: number;
  companiesMatched: number;
  contactsMatched: number;
  entriesAdded: number;
  alreadyOnList: number;
  skippedAlreadyImported: number;
  duplicates: never[];
  errors: RowNote[];
  warnings: RowNote[];
  droppedColumns: string[];
};

const HEADERS = { company: 'Company name', contact: 'Contact name', email: 'Contact email' };

type Job = {
  db: DatabaseSync;
  actor: Actor;
  batchId: string;
  file: string;
  ownerId: string;
  listId: string;
  summary: ProspectSummary;
};

function ids(rows: unknown[]): string[] {
  return (rows as { id: string }[]).map((row) => row.id);
}

function run(job: Job, command: string, input: Record<string, unknown>, key: string): unknown {
  const idempotencyKey = `${job.batchId}:${key}`;
  return runCommandWithin(job.db, job.actor, { command, idempotencyKey, input });
}

/** Records the row as a source record, then has `import.row` create the record and link it. */
function createRecord(job: Job, row: CsvRow, kind: 'companies' | 'contacts', data: unknown) {
  const type = kind === 'companies' ? 'company' : 'contact';
  const sourceRecordId = randomUUID();
  const payload = JSON.stringify(row.cells);
  job.db
    .prepare(
      `INSERT INTO source_records
         (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256,
          payload, record_type, record_id, created_at)
       VALUES (?, ?, 'prospects', ?, ?, ?, ?, ?, ?, '', ?)`,
    )
    .run(
      sourceRecordId,
      job.batchId,
      job.file,
      `row ${row.number}`,
      `${type}:${job.batchId}:${row.number}`,
      sha256(payload),
      payload,
      type,
      new Date().toISOString(),
    );
  const input = { kind, sourceRecordId, data };
  const made = run(job, 'import.row', input, `${row.number}:${type}`) as { id: string };
  return made.id;
}

/** The only existing company with this normalized name; none or several means a new one. */
function matchCompany(db: DatabaseSync, name: string): string | null {
  const found = ids(
    db.prepare('SELECT id FROM companies WHERE name_normalized = ?').all(normalizeName(name)),
  );
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** The only existing contact with this email, else (without an email) with this name. */
function matchContact(db: DatabaseSync, name: string, email: string | null): string | null {
  const found = email
    ? ids(
        db
          .prepare(
            "SELECT DISTINCT contact_id AS id FROM contact_methods WHERE kind = 'email' AND value_normalized = ?",
          )
          .all(email),
      )
    : ids(db.prepare('SELECT id FROM contacts WHERE name_normalized = ?').all(normalizeName(name)));
  return found.length === 1 ? (found[0] ?? null) : null;
}

function splitName(name: string): { firstName: string | null; lastName: string } {
  const parts = name.trim().split(/\s+/);
  const lastName = parts.pop() ?? '';
  return { firstName: parts.length ? parts.join(' ') : null, lastName };
}

type Cells = { company: string; contact: string; email: string | null };

function readCells(row: CsvRow): Cells {
  const company = (row.cells[HEADERS.company] ?? '').trim();
  const contact = (row.cells[HEADERS.contact] ?? '').trim();
  const email = (row.cells[HEADERS.email] ?? '').trim();
  if (!company) {
    throw new AppError(400, `Missing ${HEADERS.company}`);
  }
  if (email && !isEmail(email)) {
    throw new AppError(400, `"${email}" is not an email address`);
  }
  if (email && !contact) {
    throw new AppError(400, `${HEADERS.email} needs a ${HEADERS.contact}`);
  }
  return { company, contact, email: email ? normalizeEmail(email) : null };
}

function companyFor(job: Job, row: CsvRow, name: string): string {
  const existing = matchCompany(job.db, name);
  if (existing) {
    job.summary.companiesMatched += 1;
    return existing;
  }
  job.summary.companiesCreated += 1;
  return createRecord(job, row, 'companies', { legalName: name, ownerId: job.ownerId });
}

function contactFor(job: Job, row: CsvRow, cells: Cells, companyId: string): string {
  const existing = matchContact(job.db, cells.contact, cells.email);
  if (existing) {
    job.summary.contactsMatched += 1;
    return existing;
  }
  job.summary.contactsCreated += 1;
  const data = { ...splitName(cells.contact), email: cells.email, companyId };
  return createRecord(job, row, 'contacts', data);
}

function addEntry(job: Job, row: CsvRow, target: { contactId?: string; companyId?: string }) {
  const input = {
    listId: job.listId,
    contactIds: target.contactId ? [target.contactId] : [],
    companyIds: target.companyId ? [target.companyId] : [],
  };
  try {
    run(job, 'prospectEntry.add', input, `${row.number}:entry`);
    job.summary.entriesAdded += 1;
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 409) {
      throw error;
    }
    job.summary.alreadyOnList += 1;
    job.summary.warnings.push({ row: row.number, message: 'Already on the list' });
  }
}

function processRow(job: Job, row: CsvRow): void {
  const cells = readCells(row);
  const companyId = companyFor(job, row, cells.company);
  if (cells.contact) {
    addEntry(job, row, { contactId: contactFor(job, row, cells, companyId) });
  } else {
    addEntry(job, row, { companyId });
  }
}

function attemptRow(job: Job, row: CsvRow): void {
  if (row.error) {
    job.summary.errors.push({ row: row.number, message: row.error });
    return;
  }
  job.db.exec('SAVEPOINT prospect_row');
  try {
    processRow(job, row);
    job.db.exec('RELEASE prospect_row');
  } catch (error) {
    job.db.exec('ROLLBACK TO prospect_row');
    job.db.exec('RELEASE prospect_row');
    if (!(error instanceof AppError)) {
      throw error;
    }
    job.summary.errors.push({ row: row.number, message: error.message });
  }
}

function findOwner(db: DatabaseSync, email: string): string {
  const user = db
    .prepare("SELECT id, role FROM users WHERE email = ? AND status = 'active'")
    .get(normalizeEmail(email)) as { id: string; role: string } | undefined;
  if (!user || user.role === 'analyst') {
    throw new AppError(400, `No active admin, manager or banker has the email ${email}`);
  }
  return user.id;
}

/** The owner's active list of this name, or a new one made through `prospectList.create`. */
function listFor(job: Job, name: string): boolean {
  const lists = job.db
    .prepare(
      `SELECT l.id, l.archived_at FROM prospect_lists l
       WHERE l.owner_user_id = ? AND l.name = ? COLLATE NOCASE
         AND ${visibleSql(sightOf(job.db, job.actor), 'prospect_lists', 'l')}`,
    )
    .all(job.ownerId, name) as { id: string; archived_at: string | null }[];
  const active = lists.find((list) => !list.archived_at);
  if (!active && lists.length > 0) {
    throw new AppError(409, `The list "${name}" is archived; restore it first`);
  }
  if (active) {
    job.listId = active.id;
    return false;
  }
  const made = run(job, 'prospectList.create', { name, ownerId: job.ownerId }, 'list') as {
    id: string;
  };
  job.listId = made.id;
  return true;
}

function newSummary(options: ProspectImportOptions, rowsRead: number, dropped: string[]) {
  const summary: ProspectSummary = {
    system: 'prospects',
    kind: 'prospects',
    file: basename(options.file),
    mode: options.commit ? 'commit' : 'dry_run',
    listName: options.listName,
    listCreated: false,
    rowsRead,
    created: 0,
    companiesCreated: 0,
    contactsCreated: 0,
    companiesMatched: 0,
    contactsMatched: 0,
    entriesAdded: 0,
    alreadyOnList: 0,
    skippedAlreadyImported: 0,
    duplicates: [],
    errors: [],
    warnings: [],
    droppedColumns: dropped,
  };
  return summary;
}

export type ProspectImportResult = {
  batchId: string;
  summary: ProspectSummary;
  reportPath: string;
};

/** Adds the companies and contacts of a CSV to a prospect list. A dry run rolls everything back but the batch. */
export function runProspectImport(
  db: DatabaseSync,
  options: ProspectImportOptions,
): ProspectImportResult {
  const admin = findAdmin(db, options.actor);
  const ownerId = findOwner(db, options.asEmail);
  const table = readTable(readFileSync(options.file, 'utf8'));
  const known = new Set(Object.values(HEADERS));
  const dropped = table.headers.filter((name) => !known.has(name));
  const summary = newSummary(options, table.rows.length, dropped);
  const label = `prospects ${options.listName}`;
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
  const job: Job = { db, actor, batchId, file: summary.file, ownerId, listId: '', summary };
  db.exec('BEGIN IMMEDIATE');
  try {
    summary.listCreated = listFor(job, options.listName);
    table.rows.forEach((row) => attemptRow(job, row));
  } catch (error) {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, 'failed', summary);
    if (error instanceof AppError) {
      summary.errors.push({ row: 0, message: error.message });
      return { batchId, summary, reportPath: writeReport(options.reportDir, batchId, summary, []) };
    }
    throw error;
  }
  summary.created = summary.companiesCreated + summary.contactsCreated;
  const keep = options.commit && summary.errors.length === 0;
  if (keep) {
    finishBatch(db, batchId, 'committed', summary);
    db.exec('COMMIT');
  } else {
    db.exec('ROLLBACK');
    finishBatch(db, batchId, options.commit ? 'failed' : 'dry_run', summary);
  }
  return { batchId, summary, reportPath: writeReport(options.reportDir, batchId, summary, []) };
}
