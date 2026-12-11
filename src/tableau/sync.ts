import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { tableauActor } from '../commands/tableau-rm.ts';
import { readTable } from '../import/csv.ts';
import { TableauError } from './client.ts';
import type { TableauClient } from './client.ts';
import { feedColumns, feedFilters, findFeed } from './feeds.ts';
import type { ColumnRow, FeedRow } from './feeds.ts';
import { planRows } from './plan.ts';
import type { Plan } from './plan.ts';

const CHUNK = 400;
const TOUCH_CHUNK = 2000;
const ZERO = {
  rowsRead: 0,
  matched: 0,
  changed: 0,
  unchanged: 0,
  unmatched: 0,
  rmUnknown: 0,
  rmChanged: 0,
  errors: 0,
};

export type SyncResult = { runId: string | null; status: 'ok' | 'failed'; message: string };
type Sent = { id: string; batchId?: string; rmChanged?: number };

/** Feeds being pulled now, so a scheduled run and a Sync now click never overlap. */
const running = new Set<string>();

function send(db: DatabaseSync, feedId: string, runId: string, name: string, input: unknown): Sent {
  const request = { command: name, idempotencyKey: randomUUID(), input };
  return runCommand(db, tableauActor(feedId, runId), request) as Sent;
}

/** The report must still have the columns the feed reads; a renamed one stops the run, naming it. */
function missingColumn(headers: string[], feed: FeedRow, columns: ColumnRow[]): string | undefined {
  const wanted = [feed.key_column, feed.rm_column, feed.link_column];
  const names = [...wanted, ...columns.map((column) => column.source_name)];
  return names.find((name): name is string => !!name && !headers.includes(name));
}

function chunks<Item>(items: Item[], size: number): Item[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_unused, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

/** Stores the plan in chunks, one command each; returns how many relationship managers changed. */
function applyPlan(db: DatabaseSync, feed: FeedRow, runId: string, plan: Plan): number {
  const changing = plan.rows.filter((row) => row.status !== 'unchanged');
  const touching = plan.rows
    .filter((row) => row.status === 'unchanged')
    .map((row) => ({ keyText: row.keyText, companyId: row.companyId, rmUserId: row.rmUserId }));
  const rowBatches = chunks(changing, CHUNK);
  const touchBatches = chunks(touching, TOUCH_CHUNK);
  let rmChanged = 0;
  for (let index = 0; index < Math.max(rowBatches.length, touchBatches.length); index += 1) {
    const input = { runId, rows: rowBatches[index] ?? [], touched: touchBatches[index] ?? [] };
    rmChanged += send(db, feed.id, runId, 'tableau.applyRows', input).rmChanged ?? 0;
  }
  return rmChanged;
}

async function pull(db: DatabaseSync, client: TableauClient, feed: FeedRow, runId: string) {
  const columns = feedColumns(db, feed.id);
  const table = readTable(await client.viewCsv(feed.view_id, feedFilters(feed)));
  const missing = missingColumn(table.headers, feed, columns);
  if (missing !== undefined) {
    throw new TableauError(`The report no longer has the column "${missing}". Edit the feed.`);
  }
  const plan = planRows(db, feed, columns, table.rows);
  const rmChanged = applyPlan(db, feed, runId, plan);
  const changed = plan.rows.filter((row) => row.status !== 'unchanged').length;
  const counts = {
    rowsRead: table.rows.length,
    matched: plan.matched,
    changed,
    unchanged: plan.rows.length - changed,
    unmatched: plan.unmatched,
    rmUnknown: plan.rmUnknown,
    rmChanged,
    errors: plan.errors,
  };
  return { counts, message: plan.problems.slice(0, 5).join(' ') };
}

function failureMessage(error: unknown): string {
  if (error instanceof TableauError) {
    return error.message;
  }
  // The log gets the error's kind and text only; report cells never reach an error message.
  console.error('Tableau sync failed:', error instanceof Error ? error.message.slice(0, 200) : '');
  return 'The sync stopped because of an internal problem. See the server log.';
}

/** Pulls the feed's report and records the run; every failure is told as a sentence, never thrown. */
export async function syncFeed(
  db: DatabaseSync,
  client: TableauClient,
  feedId: string,
  trigger: 'manual' | 'schedule',
  requestedBy: string | null = null,
): Promise<SyncResult> {
  const feed = findFeed(db, feedId);
  if (!feed) {
    return { runId: null, status: 'failed', message: 'That feed no longer exists.' };
  }
  if (running.has(feedId)) {
    return { runId: null, status: 'failed', message: 'A sync of this feed is already running.' };
  }
  running.add(feedId);
  const input = { feedId, trigger, requestedBy };
  const runId = send(db, feedId, '', 'tableau.startRun', input).id;
  try {
    const { counts, message } = await pull(db, client, feed, runId);
    send(db, feedId, runId, 'tableau.finishRun', { runId, status: 'ok', message, ...counts });
    return { runId, status: 'ok', message };
  } catch (error) {
    const message = failureMessage(error);
    send(db, feedId, runId, 'tableau.finishRun', { runId, status: 'failed', message, ...ZERO });
    return { runId, status: 'failed', message };
  } finally {
    running.delete(feedId);
    await client.signOut();
  }
}
