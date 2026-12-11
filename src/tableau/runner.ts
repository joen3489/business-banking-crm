import type { DatabaseSync } from 'node:sqlite';
import { todayIn } from '../dates.ts';
import { configuredTimeZone, utcToLocalInput } from '../domain/time-zone.ts';
import { TableauError, createTableauClient } from './client.ts';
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

/** Whether the feed's daily sync is due: its time has passed today and no scheduled run started today. */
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
  const runs = db
    .prepare(
      "SELECT started_at FROM tableau_runs WHERE feed_id = ? AND trigger = 'schedule' ORDER BY started_at DESC LIMIT 1",
    )
    .get(feed.id) as { started_at: string } | undefined;
  return !runs || todayIn(zone, new Date(runs.started_at)) !== today;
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
    return `Tableau: on, reachable at ${runtime.config.baseUrl}`;
  } catch (error) {
    const why = error instanceof TableauError ? error.message : 'it did not answer';
    return `Tableau: on, NOT reachable at ${runtime.config.baseUrl}. ${why}`;
  } finally {
    await client.signOut();
  }
}
