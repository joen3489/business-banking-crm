import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { runCommand } from '../commands/index.ts';
import { saveCursor } from '../commands/mail-store.ts';
import { ReconnectNeededError, accessTokenFor } from './access-token.ts';
import type { MailDeps } from './access-token.ts';
import { FOLDERS, GraphGoneError, GraphThrottledError, firstDeltaUrl, readDelta } from './graph.ts';
import type { Folder, GraphAuth } from './graph.ts';

export const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const LEASE_MS = 4 * 60 * 1000;

export type SyncDeps = MailDeps & {
  /** The credit union's own email domains: never matched to contacts. */
  staffDomains: string[];
  /** Tests set the clock. */
  clock?: () => Date;
};

export type SyncOutcome = 'synced' | 'busy' | 'not-due' | 'throttled' | 'reconnect' | 'failed';

type Due = { id: string; next_attempt_at: string | null };

/** The conditional UPDATE is the lease: only one runner sees a changed row. */
function takeLease(
  db: DatabaseSync,
  connectionId: string,
  now: Date,
): 'taken' | 'busy' | 'not-due' {
  const stamp = now.toISOString();
  const row = db
    .prepare("SELECT next_attempt_at FROM mail_connections WHERE id = ? AND status = 'active'")
    .get(connectionId) as Due | undefined;
  if (!row || (row.next_attempt_at && row.next_attempt_at > stamp)) {
    return 'not-due';
  }
  const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();
  const result = db
    .prepare(
      `UPDATE mail_connections SET lease_until = ?
       WHERE id = ? AND status = 'active' AND (lease_until IS NULL OR lease_until < ?)`,
    )
    .run(leaseUntil, connectionId, stamp);
  return result.changes === 1 ? 'taken' : 'busy';
}

function currentCursor(db: DatabaseSync, connectionId: string, folder: Folder): string | null {
  const row = db
    .prepare('SELECT delta_link FROM mail_cursors WHERE connection_id = ? AND folder = ?')
    .get(connectionId, folder) as { delta_link: string | null } | undefined;
  return row?.delta_link ?? null;
}

function storePageFor(db: DatabaseSync, connectionId: string, folder: Folder, deps: SyncDeps) {
  return (page: { messages: unknown[]; deltaLink: string | null }): void => {
    if (!page.messages.length && page.deltaLink) {
      saveCursor(db, connectionId, folder, page.deltaLink, new Date().toISOString());
      return;
    }
    runCommand(db, MAIL_ACTOR, {
      command: 'mail.storeMessages',
      idempotencyKey: randomUUID(),
      input: {
        connectionId,
        folder,
        messages: page.messages,
        deltaLink: page.deltaLink,
        staffDomains: deps.staffDomains,
      },
    });
  };
}

type FolderRun = { db: DatabaseSync; connectionId: string; auth: GraphAuth; deps: SyncDeps };

async function syncFolder(run: FolderRun, folder: Folder): Promise<void> {
  const { db, connectionId, auth, deps } = run;
  const now = deps.clock?.() ?? new Date();
  const onPage = storePageFor(db, connectionId, folder, deps);
  const saved = currentCursor(db, connectionId, folder);
  try {
    await readDelta(auth, saved ?? firstDeltaUrl(folder, now), onPage);
  } catch (error) {
    if (!(error instanceof GraphGoneError) || !saved) {
      throw error;
    }
    db.prepare('DELETE FROM mail_cursors WHERE connection_id = ? AND folder = ?').run(
      connectionId,
      folder,
    );
    await readDelta(auth, firstDeltaUrl(folder, now), onPage);
  }
}

function record(
  db: DatabaseSync,
  connectionId: string,
  result: { ok: boolean; error?: string; nextAttemptAt?: string },
): void {
  runCommand(db, MAIL_ACTOR, {
    command: 'mail.recordSync',
    idempotencyKey: randomUUID(),
    input: {
      id: connectionId,
      ok: result.ok,
      error: result.error ?? null,
      nextAttemptAt: result.nextAttemptAt ?? null,
      backfillDone: result.ok,
    },
  });
}

async function syncFolders(db: DatabaseSync, connectionId: string, deps: SyncDeps): Promise<void> {
  const renew = async () => (await accessTokenFor(db, connectionId, deps)).accessToken;
  const auth: GraphAuth = { fetch: deps.fetch, accessToken: await renew(), renew };
  for (const folder of FOLDERS) {
    await syncFolder({ db, connectionId, auth, deps }, folder);
  }
}

function failureOf(
  error: unknown,
  now: Date,
): { outcome: SyncOutcome; error: string; nextAttemptAt?: string } {
  if (error instanceof GraphThrottledError) {
    const wait = now.getTime() + error.retryAfterSeconds * 1000;
    return {
      outcome: 'throttled',
      error: error.message,
      nextAttemptAt: new Date(wait).toISOString(),
    };
  }
  const message = error instanceof Error ? error.message : 'Sync failed';
  return { outcome: 'failed', error: message.slice(0, 300) };
}

/**
 * One sync run for one connection: lease, both folders, then success or the last error. A
 * connection that needs reconnecting has already been paused, so that ends the run quietly.
 */
export async function syncConnection(
  db: DatabaseSync,
  connectionId: string,
  deps: SyncDeps,
): Promise<SyncOutcome> {
  const lease = takeLease(db, connectionId, deps.clock?.() ?? new Date());
  if (lease !== 'taken') {
    return lease;
  }
  try {
    await syncFolders(db, connectionId, deps);
    record(db, connectionId, { ok: true });
    return 'synced';
  } catch (error) {
    if (error instanceof ReconnectNeededError) {
      return 'reconnect';
    }
    const failure = failureOf(error, deps.clock?.() ?? new Date());
    record(db, connectionId, { ok: false, ...failure });
    return failure.outcome;
  }
}

/** Runs every active, due connection once; one connection's failure never stops the others. */
export async function syncAllDue(db: DatabaseSync, deps: SyncDeps): Promise<void> {
  const stamp = (deps.clock?.() ?? new Date()).toISOString();
  const due = db
    .prepare(
      `SELECT id FROM mail_connections
       WHERE status = 'active' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`,
    )
    .all(stamp) as { id: string }[];
  for (const connection of due) {
    await syncConnection(db, connection.id, deps).catch((error: unknown) => {
      console.error('Outlook sync failed', error);
    });
  }
}

/** Starts the five-minute timer. Returns a function that stops it. */
export function startMailSync(db: DatabaseSync, deps: SyncDeps): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    void syncAllDue(db, deps).finally(() => {
      running = false;
    });
  }, SYNC_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
