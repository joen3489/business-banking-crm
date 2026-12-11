import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import type { FeedRow } from '../tableau/feeds.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, requireRow } from './shared.ts';
import type { Row } from './shared.ts';
import { applyRow, plannedRowSchema } from './tableau-rows.ts';
import { setOfficialRm } from './tableau-rm.ts';

type RunRow = Row & { feed_id: string; batch_id: string; status: string };

const touchSchema = z.strictObject({
  keyText: z.string().min(1),
  companyId: z.string().nullable(),
  rmUserId: z.string().nullable(),
});

/** Starts a run: an import batch for the trail and a run row for the feed page. */
export const tableauStartRun = defineCommand({
  schema: z.strictObject({
    feedId: idField,
    trigger: z.enum(['manual', 'schedule']),
    requestedBy: z.string().nullable(),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const feed = requireRow<FeedRow>(db, 'tableau_feeds', input.feedId, 'Feed');
    const batchId = randomUUID();
    const runId = randomUUID();
    db.prepare(
      `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
       VALUES (?, ?, 'tableau', ?, 'failed', 'system:tableau')`,
    ).run(batchId, `Tableau: ${feed.name}`, now);
    db.prepare(
      `INSERT INTO tableau_runs (id, feed_id, batch_id, trigger, status, started_at)
       VALUES (?, ?, ?, ?, 'running', ?)`,
    ).run(runId, feed.id, batchId, input.trigger, now);
    return {
      recordType: 'tableau_run',
      recordId: runId,
      before: null,
      after: { feedId: feed.id, feed: feed.name, trigger: input.trigger, by: input.requestedBy },
      result: { id: runId, version: 1, batchId },
    };
  },
});

/** Stores one chunk of sanitized rows, then sets official relationship managers where the feed is their source. */
export const tableauApplyRows = defineCommand({
  schema: z.strictObject({
    runId: idField,
    rows: z.array(plannedRowSchema).max(500),
    touched: z.array(touchSchema).max(2000),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    const run = requireRow<RunRow>(db, 'tableau_runs', input.runId, 'Run');
    const feed = requireRow<FeedRow>(db, 'tableau_feeds', run.feed_id, 'Feed');
    if (run.status !== 'running') {
      throw new AppError(409, 'That run has finished');
    }
    const batch = { id: run.id, batchId: run.batch_id, by: actor.id };
    const people = [...input.rows, ...input.touched];
    input.rows.forEach((row) => applyRow(db, feed, batch, row, now));
    const touch = db.prepare(
      'UPDATE tableau_rows SET last_seen_run_id = ?, last_seen_at = ? WHERE feed_id = ? AND key_text = ?',
    );
    input.touched.forEach((row) => touch.run(run.id, now, feed.id, row.keyText));
    const related: AuditEntry[] = [];
    for (const row of feed.role === 'rm_source' ? people : []) {
      const entry =
        row.companyId && row.rmUserId
          ? setOfficialRm(db, {
              feed,
              runId: run.id,
              companyId: row.companyId,
              userId: row.rmUserId,
              now,
            })
          : null;
      if (entry) {
        related.push(entry);
      }
    }
    return {
      recordType: 'tableau_run',
      recordId: run.id,
      before: null,
      after: {
        stored: input.rows.length,
        touched: input.touched.length,
        rmChanged: related.length,
      },
      result: { id: run.id, version: run.version, rmChanged: related.length },
      related,
    };
  },
});

const counts = {
  rowsRead: z.number().int().min(0),
  matched: z.number().int().min(0),
  changed: z.number().int().min(0),
  unchanged: z.number().int().min(0),
  unmatched: z.number().int().min(0),
  rmUnknown: z.number().int().min(0),
  rmChanged: z.number().int().min(0),
  errors: z.number().int().min(0),
};

export const tableauFinishRun = defineCommand({
  schema: z.strictObject({
    runId: idField,
    status: z.enum(['ok', 'failed']),
    message: z.string().max(2000),
    ...counts,
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const run = requireRow<RunRow>(db, 'tableau_runs', input.runId, 'Run');
    db.prepare(
      `UPDATE tableau_runs SET status = ?, finished_at = ?, message = ?, rows_read = ?, matched = ?,
         changed = ?, unchanged = ?, unmatched = ?, rm_unknown = ?, rm_changed = ?, errors = ?,
         version = version + 1 WHERE id = ?`,
    ).run(
      input.status,
      now,
      input.message,
      input.rowsRead,
      input.matched,
      input.changed,
      input.unchanged,
      input.unmatched,
      input.rmUnknown,
      input.rmChanged,
      input.errors,
      run.id,
    );
    const status = input.status === 'ok' ? 'committed' : 'failed';
    const summary = JSON.stringify({
      rows: input.rowsRead,
      created: input.changed,
      skipped: input.unchanged,
      duplicates: 0,
      errors: [],
    });
    db.prepare(
      'UPDATE import_batches SET status = ?, finished_at = ?, summary = ? WHERE id = ?',
    ).run(status, now, summary, run.batch_id);
    const { runId, ...after } = input;
    return {
      recordType: 'tableau_run',
      recordId: runId,
      before: null,
      after,
      result: { id: runId, version: run.version + 1 },
    };
  },
});

export const tableauRunCommands: CommandRegistry = {
  'tableau.startRun': tableauStartRun,
  'tableau.applyRows': tableauApplyRows,
  'tableau.finishRun': tableauFinishRun,
};
