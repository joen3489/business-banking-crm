import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { KINDS, MAPPINGS } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { runImport } from './run.ts';
import type { ImportResult } from './run.ts';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** An uploaded file waits this long for its commit; the raw file may hold cells the CRM never stores. */
export const UPLOAD_KEEP_HOURS = 24;
/** Batch reports and failed-row files are kept this long for the admin to fix and rerun. */
export const REPORT_KEEP_DAYS = 7;
const HOUR_MS = 3_600_000;

/** Reports, failed-row files and uploads live here, under the ignored `data/`. */
export function importDir(): string {
  return process.env.CRM_IMPORT_DIR ?? 'data/imports';
}

export function isKind(value: string): value is Kind {
  return (KINDS as readonly string[]).includes(value);
}

/** A name safe to keep on disk and show: no folders, only plain characters. */
function safeName(fileName: string): string {
  const name = basename(fileName.replaceAll('\\', '/')).replaceAll(/[^\w.() -]/g, '_');
  return name.length > 0 && name !== '.' && name !== '..' ? name.slice(0, 120) : 'upload.csv';
}

export type StoredUpload = { path: string; fileName: string; sha256: string };

/** Streams the file to disk, refusing it at once when it passes the size limit. */
export async function storeUpload(
  body: AsyncIterable<Uint8Array>,
  fileName: string,
): Promise<StoredUpload> {
  const name = safeName(fileName);
  const directory = join(importDir(), 'uploads', randomUUID());
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  const out = createWriteStream(path);
  const hash = createHash('sha256');
  let total = 0;
  try {
    for await (const chunk of body) {
      total += chunk.length;
      if (total > MAX_UPLOAD_BYTES) {
        throw new AppError(413, 'This file is over 10 MB. Split it and upload the parts.');
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise((resolve) => out.end(resolve));
  } catch (error) {
    out.destroy();
    rmSync(join(path, '..'), { recursive: true, force: true });
    throw error;
  }
  if (total === 0) {
    rmSync(join(path, '..'), { recursive: true, force: true });
    throw new AppError(400, 'Choose a CSV file to upload.');
  }
  return { path, fileName: name, sha256: hash.digest('hex') };
}

/** A fingerprint of every mapping, so a commit can tell the lists changed after the dry run. */
export function mappingsDigest(db: DatabaseSync): string {
  const rows = db
    .prepare('SELECT kind, source_value, target FROM import_mappings ORDER BY kind, source_value')
    .all();
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function fileDigest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** The dry run of an uploaded file, as the signed-in admin. It keeps the file for the commit. */
export function dryRunUpload(
  db: DatabaseSync,
  adminId: string,
  kind: Kind,
  stored: StoredUpload,
): ImportResult {
  try {
    const result = runImport(db, {
      system: MAPPINGS[kind].system,
      kind,
      file: stored.path,
      commit: false,
      actor: adminId,
      reportDir: importDir(),
    });
    db.prepare(
      `INSERT INTO import_uploads
         (batch_id, kind, file_name, stored_path, file_sha256, mappings_sha256, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      result.batchId,
      kind,
      stored.fileName,
      stored.path,
      stored.sha256,
      mappingsDigest(db),
      adminId,
      new Date().toISOString(),
    );
    return result;
  } catch (error) {
    rmSync(join(stored.path, '..'), { recursive: true, force: true });
    throw error;
  }
}

type UploadRow = {
  batch_id: string;
  kind: Kind;
  stored_path: string;
  file_sha256: string;
  mappings_sha256: string;
  committed_batch_id: string | null;
  deleted_at: string | null;
};

/** The stored upload behind a dry run that has not been committed or deleted, or null. */
export function openUpload(db: DatabaseSync, batchId: string): UploadRow | null {
  const row = db.prepare('SELECT * FROM import_uploads WHERE batch_id = ?').get(batchId) as
    UploadRow | undefined;
  return row && !row.committed_batch_id && !row.deleted_at ? row : null;
}

function discard(db: DatabaseSync, row: UploadRow): void {
  rmSync(join(row.stored_path, '..'), { recursive: true, force: true });
  db.prepare('UPDATE import_uploads SET deleted_at = ? WHERE batch_id = ?').run(
    new Date().toISOString(),
    row.batch_id,
  );
}

function fileIntact(row: UploadRow): boolean {
  try {
    return fileDigest(row.stored_path) === row.file_sha256;
  } catch {
    return false;
  }
}

const STALE = 'The file or the mappings changed since the dry run. Upload the file again.';

/** Commits the stored file, only if it and the mappings are what the dry run read. Deletes the file. */
export function commitUpload(
  db: DatabaseSync,
  adminId: string,
  batchId: string,
  leaveOutRefused = false,
): ImportResult {
  const row = openUpload(db, batchId);
  if (!row) {
    throw new AppError(409, 'This dry run is no longer open. Upload the file again.');
  }
  if (!fileIntact(row) || mappingsDigest(db) !== row.mappings_sha256) {
    throw new AppError(409, STALE);
  }
  const result = runImport(db, {
    system: MAPPINGS[row.kind].system,
    kind: row.kind,
    file: row.stored_path,
    commit: true,
    actor: adminId,
    reportDir: importDir(),
    leaveOutRefused,
  });
  if (result.summary.errors.length === 0 || result.summary.leftOutRows) {
    db.prepare('UPDATE import_uploads SET committed_batch_id = ? WHERE batch_id = ?').run(
      result.batchId,
      batchId,
    );
    discard(db, row);
  }
  return result;
}

/** Uploads nobody committed within a day are deleted from disk. */
export function sweepUploads(db: DatabaseSync, now = Date.now()): void {
  const cutoff = new Date(now - UPLOAD_KEEP_HOURS * HOUR_MS).toISOString();
  const old = db
    .prepare('SELECT * FROM import_uploads WHERE deleted_at IS NULL AND created_at < ?')
    .all(cutoff) as UploadRow[];
  for (const row of old) {
    discard(db, row);
  }
}

const BATCH_FILE = /^[0-9a-f-]{36}(?:\.json|-failed-rows\.csv)$/;

/** Daily housekeeping: stale uploads, then batch reports and failed-row files past their week. */
export function sweepImportFiles(db: DatabaseSync, now = Date.now()): void {
  sweepUploads(db, now);
  const directory = importDir();
  const cutoff = now - REPORT_KEEP_DAYS * 24 * HOUR_MS;
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names.filter((entry) => BATCH_FILE.test(entry))) {
    const path = join(directory, name);
    if (statSync(path).mtimeMs < cutoff) {
      rmSync(path, { force: true });
    }
  }
}
