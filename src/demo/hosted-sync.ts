/** A hosted demo syncs its fictional Tableau feeds once at start, so leadership sees figures without an admin step. */
import type { DatabaseSync } from 'node:sqlite';
import { listFeeds } from '../tableau/feeds.ts';
import { clientFor } from '../tableau/runner.ts';
import type { TableauRuntime } from '../tableau/runner.ts';
import { syncFeed } from '../tableau/sync.ts';

/** Runs every active feed once, one after another. Returns how many ran. */
export async function syncDemoFeeds(db: DatabaseSync, runtime: TableauRuntime): Promise<number> {
  const feeds = listFeeds(db).filter((feed) => feed.active);
  for (const feed of feeds) {
    await syncFeed(db, clientFor(runtime), feed.id, 'manual');
  }
  return feeds.length;
}
