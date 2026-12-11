import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { configuredDateOf } from '../dates.ts';
import type { FeedRow } from '../tableau/feeds.ts';
import { KEY_KINDS } from '../tableau/feeds.ts';

export const plannedRowSchema = z.strictObject({
  keyText: z.string().min(1).max(200),
  keyDisplay: z.string().min(1).max(200),
  keyKind: z.enum(KEY_KINDS),
  last4: z.string().max(4),
  locator: z.string().max(40),
  companyId: z.string().nullable(),
  learn: z.strictObject({ kind: z.enum(KEY_KINDS), companyId: z.string() }).nullable(),
  rmValue: z.string().max(200).nullable(),
  rmUserId: z.string().nullable(),
  rmApply: z.boolean(),
  sha: z.string().length(64),
  status: z.enum(['new', 'changed', 'unchanged']),
  payload: z.record(z.string(), z.unknown()),
  facts: z.array(
    z.strictObject({
      columnKey: z.string(),
      text: z.string().max(500),
      sort: z.number().nullable(),
    }),
  ),
});
export type AppliedRow = z.infer<typeof plannedRowSchema>;

/** The source record of this version of the row; a row that returns to an earlier value reuses its record. */
function storeSource(
  db: DatabaseSync,
  feed: FeedRow,
  batchId: string,
  row: AppliedRow,
  now: string,
) {
  const system = `tableau:${feed.id}`;
  const existing = db
    .prepare(
      'SELECT id FROM source_records WHERE source_system = ? AND source_key = ? AND raw_sha256 = ?',
    )
    .get(system, row.keyText, row.sha) as { id: string } | undefined;
  if (existing) {
    return existing.id;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO source_records
       (id, batch_id, source_system, source_file, source_locator, source_key, raw_sha256, payload,
        record_type, record_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'tableau_row', ?, ?)`,
  ).run(
    id,
    batchId,
    system,
    feed.view_name,
    row.locator,
    row.keyText,
    row.sha,
    JSON.stringify(row.payload),
    row.companyId ?? '',
    now,
  );
  return id;
}

function writeRow(
  db: DatabaseSync,
  feed: FeedRow,
  run: string,
  row: AppliedRow,
  source: string,
  now: string,
) {
  db.prepare(
    `INSERT INTO tableau_rows
       (id, feed_id, key_text, key_display, company_id, rm_value, rm_user_id, row_sha,
        source_record_id, last_seen_run_id, last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (feed_id, key_text) DO UPDATE SET
       key_display = excluded.key_display, company_id = excluded.company_id,
       rm_value = excluded.rm_value, rm_user_id = excluded.rm_user_id, row_sha = excluded.row_sha,
       source_record_id = excluded.source_record_id, last_seen_run_id = excluded.last_seen_run_id,
       last_seen_at = excluded.last_seen_at, stale_at = NULL, version = version + 1, updated_at = excluded.updated_at`,
  ).run(
    randomUUID(),
    feed.id,
    row.keyText,
    row.keyDisplay,
    row.companyId,
    row.rmValue,
    row.rmUserId,
    row.sha,
    source,
    run,
    now,
    now,
    now,
  );
}

/** Teaches the matcher that a tax ID or account number belongs to a client, from a row that also names one. */
function learnKey(db: DatabaseSync, feed: FeedRow, row: AppliedRow, now: string, by: string) {
  if (!row.learn) {
    return;
  }
  db.prepare(
    `INSERT OR IGNORE INTO tableau_key_links
       (id, kind, key_value, last4, company_id, feed_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    row.learn.kind,
    row.keyText,
    row.last4,
    row.learn.companyId,
    feed.id,
    by,
    now,
  );
}

/** The latest value of each kept column of the row, and the one before it when it changed. */
function writeFacts(db: DatabaseSync, feed: FeedRow, row: AppliedRow, today: string, now: string) {
  const found = db.prepare(
    `SELECT value_text, as_of FROM client_facts
     WHERE feed_id = ? AND company_id = ? AND row_key = ? AND column_key = ?`,
  );
  const upsert = db.prepare(
    `INSERT INTO client_facts
       (feed_id, company_id, row_key, column_key, value_text, sort_value, as_of, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (feed_id, company_id, row_key, column_key) DO UPDATE SET
       previous_text = client_facts.value_text, previous_as_of = client_facts.as_of,
       value_text = excluded.value_text, sort_value = excluded.sort_value, as_of = excluded.as_of,
       version = client_facts.version + 1, updated_at = excluded.updated_at`,
  );
  for (const fact of row.facts) {
    const args = [feed.id, row.companyId, row.keyText, fact.columnKey] as const;
    const old = found.get(...args) as { value_text: string } | undefined;
    if (old?.value_text !== fact.text) {
      upsert.run(...args, fact.text, fact.sort, today, now);
    }
  }
  const kept = row.facts.map((fact) => fact.columnKey);
  const marks = kept.map(() => '?').join(', ');
  db.prepare(
    `DELETE FROM client_facts WHERE feed_id = ? AND company_id = ? AND row_key = ?
     AND column_key NOT IN (${marks || "''"})`,
  ).run(feed.id, row.companyId, row.keyText, ...kept);
}

export function applyRow(
  db: DatabaseSync,
  feed: FeedRow,
  run: { id: string; batchId: string; by: string },
  row: AppliedRow,
  now: string,
): void {
  const source = storeSource(db, feed, run.batchId, row, now);
  const before = db
    .prepare('SELECT company_id FROM tableau_rows WHERE feed_id = ? AND key_text = ?')
    .get(feed.id, row.keyText) as { company_id: string | null } | undefined;
  if (before?.company_id && before.company_id !== row.companyId) {
    db.prepare('DELETE FROM client_facts WHERE feed_id = ? AND company_id = ? AND row_key = ?').run(
      feed.id,
      before.company_id,
      row.keyText,
    );
  }
  writeRow(db, feed, run.id, row, source, now);
  if (row.companyId) {
    learnKey(db, feed, row, now, run.by);
    writeFacts(db, feed, row, configuredDateOf(now), now);
  }
}
