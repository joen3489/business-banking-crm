import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Starts an import batch; a commit run is `failed` until it is kept. */
export function insertBatch(
  db: DatabaseSync,
  batch: { label: string; file: string; commit: boolean; adminId: string },
): string {
  const batchId = randomUUID();
  db.prepare(
    `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    batchId,
    batch.label,
    dirname(batch.file).split('/').pop() ?? '',
    new Date().toISOString(),
    batch.commit ? 'failed' : 'dry_run',
    batch.adminId,
  );
  return batchId;
}

export function finishBatch(db: DatabaseSync, batchId: string, status: string, summary: unknown) {
  db.prepare('UPDATE import_batches SET status = ?, finished_at = ?, summary = ? WHERE id = ?').run(
    status,
    new Date().toISOString(),
    JSON.stringify(summary),
    batchId,
  );
}

/** The detailed report for one batch, written to `data/imports` unless a directory is given. */
export function writeReport(
  reportDir: string | undefined,
  batchId: string,
  summary: unknown,
  rows: unknown,
): string {
  const directory = reportDir ?? 'data/imports';
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${batchId}.json`);
  writeFileSync(path, JSON.stringify({ batchId, summary, rows }, null, 2));
  return path;
}
