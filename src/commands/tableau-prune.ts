import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY } from './shared.ts';

type OldRun = { id: string; feed_id: string };

/** Stale rows past their time, with the facts they carried. Source records are left alone. */
function deleteStaleRows(db: DatabaseSync, cutoff: string) {
  const rows = db
    .prepare('SELECT id, feed_id, company_id, key_text FROM tableau_rows WHERE stale_at < ?')
    .all(cutoff) as Array<{
    id: string;
    feed_id: string;
    company_id: string | null;
    key_text: string;
  }>;
  const dropFacts = db.prepare(
    'DELETE FROM client_facts WHERE feed_id = ? AND company_id = ? AND row_key = ?',
  );
  let facts = 0;
  for (const row of rows) {
    if (row.company_id) {
      facts += Number(dropFacts.run(row.feed_id, row.company_id, row.key_text).changes);
    }
    db.prepare('DELETE FROM tableau_rows WHERE id = ?').run(row.id);
  }
  return { rows: rows.length, facts };
}

/**
 * Runs beyond the newest `keep` of each feed. A row or a manager source that still points at one is
 * moved to the oldest run kept, so the history can be trimmed without losing a client.
 */
function trimRuns(db: DatabaseSync, keep: number): number {
  const ranked = `SELECT id, feed_id, row_number() OVER (PARTITION BY feed_id
    ORDER BY started_at DESC, id) AS place FROM tableau_runs`;
  const old = db
    .prepare(`SELECT id, feed_id FROM (${ranked}) WHERE place > ?`)
    .all(keep) as OldRun[];
  const oldest = db
    .prepare(`SELECT id, feed_id FROM (${ranked}) WHERE place = ?`)
    .all(keep) as OldRun[];
  const keeper = new Map(oldest.map((run) => [run.feed_id, run.id]));
  for (const run of old) {
    const target = keeper.get(run.feed_id) ?? '';
    db.prepare('UPDATE tableau_rows SET last_seen_run_id = ? WHERE last_seen_run_id = ?').run(
      target,
      run.id,
    );
    db.prepare('UPDATE company_rm_source SET run_id = ? WHERE run_id = ?').run(target, run.id);
    db.prepare('DELETE FROM tableau_runs WHERE id = ?').run(run.id);
  }
  return old.length;
}

/** Daily housekeeping: stale rows past `staleDays` go, and each feed keeps its newest `keepRuns` runs. */
export const tableauPrune = defineCommand({
  schema: z.strictObject({
    staleDays: z.number().int().min(1).max(3650),
    keepRuns: z.number().int().min(1).max(100_000),
  }),
  roles: ADMIN_ONLY,
  internal: true,
  handler: ({ db, input, now }) => {
    const cutoff = new Date(Date.parse(now) - input.staleDays * 86_400_000).toISOString();
    const removed = deleteStaleRows(db, cutoff);
    const runs = trimRuns(db, input.keepRuns);
    const after = { staleRows: removed.rows, facts: removed.facts, runs };
    return {
      recordType: 'tableau_run',
      recordId: 'prune',
      before: null,
      after,
      result: { id: 'prune', version: 1, ...after },
    };
  },
});

export const tableauPruneCommands: CommandRegistry = { 'tableau.prune': tableauPrune };
