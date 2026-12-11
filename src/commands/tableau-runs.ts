import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import type { FeedRow } from '../tableau/feeds.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, requireRow } from './shared.ts';
import type { Row } from './shared.ts';
import { applyRow, plannedRowSchema } from './tableau-rows.ts';
import { setOfficialRm } from './tableau-rm.ts';
import { tableauPruneCommands } from './tableau-prune.ts';

type RunRow = Row & { feed_id: string; batch_id: string; status: string };

const touchSchema = z.strictObject({
  keyText: z.string().min(1),
  companyId: z.string().nullable(),
  rmUserId: z.string().nullable(),
  rmApply: z.boolean(),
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
      'UPDATE tableau_rows SET last_seen_run_id = ?, last_seen_at = ?, stale_at = NULL WHERE feed_id = ? AND key_text = ?',
    );
    input.touched.forEach((row) => touch.run(run.id, now, feed.id, row.keyText));
    const related: AuditEntry[] = [];
    for (const row of feed.role === 'rm_source' ? people : []) {
      const entry =
        row.rmApply && row.companyId && row.rmUserId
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

/** A run that would leave less than half of a feed's live rows is held back: a broken or filtered report is more likely than half the book leaving. */
export const STALE_GUARD_MIN_ROWS = 10;

export const STALE_HELD_NOTE =
  'rows were not in the report; none were marked stale because the report lost more than half its rows. Check the report in Tableau.';

type StaleOutcome = { stale: number; held: number };

/** A successful run marks the rows of its feed that it did not see as stale; they stop showing in pages and reports. */
function markStaleRows(db: DatabaseSync, run: RunRow, now: string): StaleOutcome {
  const counts = db
    .prepare(
      `SELECT count(*) AS live, sum(CASE WHEN last_seen_run_id <> ? THEN 1 ELSE 0 END) AS unseen
       FROM tableau_rows WHERE feed_id = ? AND stale_at IS NULL`,
    )
    .get(run.id, run.feed_id) as { live: number; unseen: number | null };
  const unseen = counts.unseen ?? 0;
  if (unseen >= STALE_GUARD_MIN_ROWS && unseen * 2 > counts.live) {
    return { stale: 0, held: unseen };
  }
  const marked = db
    .prepare(
      `UPDATE tableau_rows SET stale_at = ?, version = version + 1, updated_at = ?
       WHERE feed_id = ? AND last_seen_run_id <> ? AND stale_at IS NULL`,
    )
    .run(now, now, run.feed_id, run.id);
  return { stale: Number(marked.changes), held: 0 };
}

function staleNote(outcome: StaleOutcome): string {
  if (outcome.held > 0) {
    return ` ${outcome.held} ${STALE_HELD_NOTE}`;
  }
  return outcome.stale > 0
    ? ` ${outcome.stale} rows were not in the report and are now stale.`
    : '';
}

export const tableauFinishRun = defineCommand({
  schema: z.strictObject({
    runId: idField,
    status: z.enum(['ok', 'partial', 'failed']),
    message: z.string().max(2000),
    ...counts,
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const run = requireRow<RunRow>(db, 'tableau_runs', input.runId, 'Run');
    const outcome = input.status === 'ok' ? markStaleRows(db, run, now) : { stale: 0, held: 0 };
    const note = staleNote(outcome);
    db.prepare(
      `UPDATE tableau_runs SET status = ?, finished_at = ?, message = ?, rows_read = ?, matched = ?,
         changed = ?, unchanged = ?, unmatched = ?, rm_unknown = ?, rm_changed = ?, errors = ?,
         version = version + 1 WHERE id = ?`,
    ).run(
      input.status,
      now,
      `${input.message}${note}`.trim().slice(0, 2000),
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
    const status = input.status === 'failed' ? 'failed' : 'committed';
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
    const { runId, ...counted } = input;
    const after = { ...counted, stale: outcome.stale, staleHeld: outcome.held };
    return {
      recordType: 'tableau_run',
      recordId: runId,
      before: null,
      after,
      result: { id: runId, version: run.version + 1 },
    };
  },
});

export const RESTART_MESSAGE = 'Stopped when the CRM restarted';

/** A run still marked running when the CRM starts was cut off; it is marked failed so the page tells the truth. */
export const tableauAbandonRuns = defineCommand({
  schema: z.strictObject({}),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, now }) => {
    const stale = db
      .prepare("SELECT * FROM tableau_runs WHERE status = 'running'")
      .all() as RunRow[];
    const entries = stale.map((run) => {
      db.prepare(
        `UPDATE tableau_runs SET status = 'failed', finished_at = ?, message = ?, version = version + 1
         WHERE id = ?`,
      ).run(now, RESTART_MESSAGE, run.id);
      db.prepare("UPDATE import_batches SET status = 'failed', finished_at = ? WHERE id = ?").run(
        now,
        run.batch_id,
      );
      const after = requireRow<RunRow>(db, 'tableau_runs', run.id, 'Run');
      return { recordType: 'tableau_run', recordId: run.id, before: run, after };
    });
    const [first, ...others] = entries;
    const result = { id: first?.recordId ?? 'none', version: 1, abandoned: entries.length };
    return first
      ? { ...first, result, related: others }
      : {
          recordType: 'tableau_run',
          recordId: 'none',
          before: null,
          after: null,
          result,
          skipAudit: true,
        };
  },
});

export const tableauRunCommands: CommandRegistry = {
  'tableau.abandonRuns': tableauAbandonRuns,
  'tableau.startRun': tableauStartRun,
  'tableau.applyRows': tableauApplyRows,
  'tableau.finishRun': tableauFinishRun,
  ...tableauPruneCommands,
};
