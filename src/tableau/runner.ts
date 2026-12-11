import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { tableauActor } from '../commands/tableau-rm.ts';
import { todayIn } from '../dates.ts';
import { configuredTimeZone, utcToLocalInput } from '../domain/time-zone.ts';
import { TableauError, createTableauClient, tableauOrigin } from './client.ts';
import type { TableauClient, TableauConfig } from './client.ts';
import { listFeeds } from './feeds.ts';
import type { FeedRow } from './feeds.ts';
import { syncFeed } from './sync.ts';

/** What the app needs to talk to Tableau: its settings and the fetch to use (the fake one in the demo). */
export type TableauRuntime = { config: TableauConfig; fetch: typeof fetch };

const TICK_MS = 60_000;

export function clientFor(runtime: TableauRuntime): TableauClient {
  return createTableauClient(runtime.config, runtime.fetch);
}

function isWorkingDay(db: DatabaseSync, date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const holiday = db.prepare('SELECT 1 FROM holidays WHERE on_date = ?').get(date);
  return weekday !== 0 && weekday !== 6 && !holiday;
}

const RETRY_AFTER_MS = 60 * 60_000;

type ScheduledRun = { status: string; started_at: string };

/** A scheduled run that failed is retried once, an hour later; one that finished (or is running) is done for the day. */
function dueAgain(runs: ScheduledRun[], now: Date): boolean {
  if (runs.length === 0) {
    return true;
  }
  const [latest] = runs;
  const finished = runs.some((run) => run.status !== 'failed');
  if (finished || runs.length > 1 || !latest) {
    return false;
  }
  return now.getTime() - Date.parse(latest.started_at) >= RETRY_AFTER_MS;
}

/** Whether the feed's daily sync is due: its time has passed and today's scheduled runs call for another. */
export function isDue(db: DatabaseSync, feed: FeedRow, now: Date): boolean {
  const zone = configuredTimeZone();
  const today = todayIn(zone, now);
  const clock = utcToLocalInput(now.toISOString(), zone).slice(11);
  if (!feed.active || !feed.sync_daily || clock < feed.sync_time) {
    return false;
  }
  if (feed.skip_non_working && !isWorkingDay(db, today)) {
    return false;
  }
  const recent = db
    .prepare(
      `SELECT status, started_at FROM tableau_runs
       WHERE feed_id = ? AND trigger = 'schedule' ORDER BY started_at DESC LIMIT 5`,
    )
    .all(feed.id) as ScheduledRun[];
  const todays = recent.filter((run) => todayIn(zone, new Date(run.started_at)) === today);
  return dueAgain(todays, now);
}

/** Marks runs left `running` by a restart as failed. Called once at startup, before anything syncs. */
export function abandonStaleRuns(db: DatabaseSync): void {
  const request = { command: 'tableau.abandonRuns', idempotencyKey: randomUUID(), input: {} };
  runCommand(db, tableauActor('', ''), request);
}

/** Runs every feed that is due, one after another. */
export async function syncDueFeeds(db: DatabaseSync, runtime: TableauRuntime, now = new Date()) {
  for (const feed of listFeeds(db).filter((item) => isDue(db, item, now))) {
    await syncFeed(db, clientFor(runtime), feed.id, 'schedule');
  }
}

/** Checks the schedule every minute. Returns a function that stops it and waits for a run in progress. */
export function startTableauSchedule(
  db: DatabaseSync,
  runtime: TableauRuntime,
): () => Promise<void> {
  let busy: Promise<void> | null = null;
  const timer = setInterval(() => {
    busy ??= syncDueFeeds(db, runtime)
      .catch((error: unknown) =>
        console.error('Tableau schedule failed', error instanceof Error ? error.message : ''),
      )
      .finally(() => {
        busy = null;
      });
  }, TICK_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await busy;
  };
}

/** One startup line: whether Tableau is on and answers. No secret is logged. */
export async function tableauStartupLine(runtime: TableauRuntime | null): Promise<string> {
  if (!runtime) {
    return 'Tableau: off';
  }
  const client = clientFor(runtime);
  try {
    await client.listViews('');
    return `Tableau: on, reachable at ${tableauOrigin(runtime.config)}`;
  } catch (error) {
    const why = error instanceof TableauError ? error.message : 'it did not answer';
    return `Tableau: on, NOT reachable at ${tableauOrigin(runtime.config)}. ${why}`;
  } finally {
    await client.signOut();
  }
}
