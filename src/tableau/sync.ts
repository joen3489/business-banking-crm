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
import type { Plan, PlannedRow } from './plan.ts';

const CHUNK = 400;
const TOUCH_CHUNK = 2000;
const ZERO: Counts = {
  rowsRead: 0,
  matched: 0,
  changed: 0,
  unchanged: 0,
  unmatched: 0,
  rmUnknown: 0,
  rmChanged: 0,
  errors: 0,
};
export const PARTIAL_MESSAGE = 'Stopped partway; the rows before the problem were applied.';

type Counts = {
  rowsRead: number;
  matched: number;
  changed: number;
  unchanged: number;
  unmatched: number;
  rmUnknown: number;
  rmChanged: number;
  errors: number;
};

export type SyncResult = {
  runId: string | null;
  status: 'ok' | 'partial' | 'failed';
  message: string;
};
type Sent = { id: string; batchId?: string; rmChanged?: number };

/** What a run has committed so far, so a failure partway can report the rows already applied. */
type Progress = { rowsRead: number; errors: number; applied: PlannedRow[]; rmChanged: number };

/** Feeds being pulled now, so a scheduled run and a Sync now click never overlap. */
const running = new Set<string>();

function send(db: DatabaseSync, feedId: string, runId: string, name: string, input: unknown): Sent {
  const request = { command: name, idempotencyKey: randomUUID(), input };
  return runCommand(db, tableauActor(feedId, runId), request) as Sent;
}

function countsOf(progress: Progress): Counts {
  const { applied } = progress;
  const changed = applied.filter((row) => row.status !== 'unchanged').length;
  const matched = applied.filter((row) => row.companyId).length;
  return {
    rowsRead: progress.rowsRead,
    matched,
    changed,
    unchanged: applied.length - changed,
    unmatched: applied.length - matched,
    rmUnknown: applied.filter((row) => row.rmValue !== null && row.rmUserId === null).length,
    rmChanged: progress.rmChanged,
    errors: progress.errors,
  };
}

/** The columns the feed reads, by their names in the report. */
function readNames(feed: FeedRow, columns: ColumnRow[]): string[] {
  const wanted = [feed.key_column, feed.rm_column, feed.link_column];
  const names = [...wanted, ...columns.map((column) => column.source_name)];
  return names.filter((name): name is string => !!name);
}

/** A renamed column stops the run, naming it; so does a column that appears twice (which one to read?). */
function checkHeaders(headers: string[], feed: FeedRow, columns: ColumnRow[]): void {
  const names = readNames(feed, columns);
  const missing = names.find((name) => !headers.includes(name));
  if (missing !== undefined) {
    throw new TableauError(`The report no longer has the column "${missing}". Edit the feed.`);
  }
  const twice = names.find((name) => headers.filter((header) => header === name).length > 1);
  if (twice !== undefined) {
    throw new TableauError(
      `The report has the column "${twice}" more than once, so the CRM cannot tell which to read. Fix the report in Tableau.`,
    );
  }
}

function chunks<Item>(items: Item[], size: number): Item[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_unused, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

function touchOf(row: PlannedRow) {
  const { keyText, companyId, rmUserId, rmApply } = row;
  return { keyText, companyId, rmUserId, rmApply };
}

/** Stores the plan in chunks, one command each; every committed chunk is added to `progress`. */
function applyPlan(
  db: DatabaseSync,
  feed: FeedRow,
  runId: string,
  plan: Plan,
  progress: Progress,
): void {
  const changing = plan.rows.filter((row) => row.status !== 'unchanged');
  const touching = plan.rows.filter((row) => row.status === 'unchanged');
  const rowBatches = chunks(changing, CHUNK);
  const touchBatches = chunks(touching, TOUCH_CHUNK);
  for (let index = 0; index < Math.max(rowBatches.length, touchBatches.length); index += 1) {
    const rows = rowBatches[index] ?? [];
    const touched = touchBatches[index] ?? [];
    const input = { runId, rows, touched: touched.map(touchOf) };
    const sent = send(db, feed.id, runId, 'tableau.applyRows', input);
    progress.rmChanged += sent.rmChanged ?? 0;
    progress.applied.push(...rows, ...touched);
  }
}

async function pull(
  db: DatabaseSync,
  client: TableauClient,
  feed: FeedRow,
  runId: string,
  progress: Progress,
): Promise<string> {
  const columns = feedColumns(db, feed.id);
  const table = readTable(await client.viewCsv(feed.view_id, feedFilters(feed)));
  checkHeaders(table.headers, feed, columns);
  const plan = planRows(db, feed, columns, table.rows);
  progress.rowsRead = table.rows.length;
  progress.errors = plan.errors;
  applyPlan(db, feed, runId, plan, progress);
  return plan.problems.slice(0, 5).join(' ');
}

function failureMessage(error: unknown): string {
  if (error instanceof TableauError) {
    return error.message;
  }
  // The log gets the error's kind and text only; report cells never reach an error message.
  console.error('Tableau sync failed:', error instanceof Error ? error.message.slice(0, 200) : '');
  return 'The sync stopped because of an internal problem. See the server log.';
}

/** Ends a run that stopped: `partial` with the true counts when chunks were already committed. */
function finishStopped(
  db: DatabaseSync,
  feedId: string,
  runId: string,
  error: unknown,
  progress: Progress,
): SyncResult {
  const reason = failureMessage(error);
  const partial = progress.applied.length > 0;
  const status = partial ? 'partial' : 'failed';
  const message = partial ? `${PARTIAL_MESSAGE} ${reason}` : reason;
  const counts = partial ? countsOf(progress) : ZERO;
  send(db, feedId, runId, 'tableau.finishRun', { runId, status, message, ...counts });
  return { runId, status, message };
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
  const progress: Progress = { rowsRead: 0, errors: 0, applied: [], rmChanged: 0 };
  let runId: string | null = null;
  running.add(feedId);
  try {
    runId = send(db, feedId, '', 'tableau.startRun', { feedId, trigger, requestedBy }).id;
    const message = await pull(db, client, feed, runId, progress);
    const counts = countsOf(progress);
    send(db, feedId, runId, 'tableau.finishRun', { runId, status: 'ok', message, ...counts });
    return { runId, status: 'ok', message };
  } catch (error) {
    if (runId === null) {
      return { runId, status: 'failed', message: failureMessage(error) };
    }
    return finishStopped(db, feedId, runId, error, progress);
  } finally {
    running.delete(feedId);
    await client.signOut();
  }
}
