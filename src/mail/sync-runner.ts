import { sweepPromises } from '../promises/runner.ts';
import { logError } from '../ops/log-error.ts';
import { randomUUID } from 'node:crypto';
import { snapshotOpenDeals } from '../forecast/snapshot-runner.ts';
import { sweepVendorReviews } from '../vendors/review-runner.ts';
import type { DatabaseSync } from 'node:sqlite';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { runCommand } from '../commands/index.ts';
import { messageSchema } from '../commands/mail-sync.ts';
import type { StoredMessageInput } from '../commands/mail-sync.ts';
import { saveCursor } from '../commands/mail-store.ts';
import { ReconnectNeededError, accessTokenFor } from './access-token.ts';
import type { MailDeps } from './access-token.ts';
import { runSequences } from '../sequences/runner.ts';
import { pruneRecordViews } from '../domain/record-views.ts';
import { clearOldMailBodies } from '../domain/retention.ts';
import { pruneTableau } from '../tableau/prune.ts';
import { calendarOn, syncCalendar } from '../calendar/sync.ts';
import { FOLDERS, GraphGoneError, GraphThrottledError, firstDeltaUrl, readDelta } from './graph.ts';
import type { DeltaPage, Folder, GraphAuth } from './graph.ts';

export const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const LEASE_MS = 4 * 60 * 1000;

export type SyncDeps = MailDeps & {
  /** The credit union's own email domains: never matched to contacts. */
  staffDomains: string[];
  /** Calendar sync on; absent means `CRM_MS_CALENDAR=1` decides. */
  calendar?: boolean;
  /** Sending on, for sequences; absent means `CRM_MS_SEND=1` decides. */
  send?: boolean;
  /** Tests set the clock. */
  clock?: () => Date;
};

export type SyncOutcome =
  'synced' | 'busy' | 'not-due' | 'paused' | 'throttled' | 'reconnect' | 'failed';

/** The run lost its lease or its connection was paused or disconnected: it stops without recording. */
class RunStoppedError extends Error {
  readonly outcome: 'busy' | 'paused';

  constructor(outcome: 'busy' | 'paused') {
    super('The sync run was stopped');
    this.name = 'RunStoppedError';
    this.outcome = outcome;
  }
}

const BACKOFF_FIRST_MINUTES = 5;
const BACKOFF_MAX_MINUTES = 6 * 60;

type Due = { status: string; next_attempt_at: string | null; failure_count: number };

function readDue(db: DatabaseSync, connectionId: string): Due | undefined {
  return db
    .prepare('SELECT status, next_attempt_at, failure_count FROM mail_connections WHERE id = ?')
    .get(connectionId) as Due | undefined;
}

/** The conditional UPDATE is the lease: only one runner sees a changed row, and it gets the token. */
function takeLease(
  db: DatabaseSync,
  connectionId: string,
  now: Date,
): { token: string } | 'busy' | 'not-due' | 'paused' {
  const stamp = now.toISOString();
  const row = readDue(db, connectionId);
  if (row?.status === 'paused') {
    return 'paused';
  }
  if (row?.status !== 'active' || (row.next_attempt_at && row.next_attempt_at > stamp)) {
    return 'not-due';
  }
  const token = randomUUID();
  const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();
  const result = db
    .prepare(
      `UPDATE mail_connections SET lease_until = ?, lease_token = ?
       WHERE id = ? AND status = 'active' AND (lease_until IS NULL OR lease_until < ?)`,
    )
    .run(leaseUntil, token, connectionId, stamp);
  return result.changes === 1 ? { token } : 'busy';
}

type RunContext = { db: DatabaseSync; connectionId: string; leaseToken: string; deps: SyncDeps };

/** Extends the lease for another page; stops the run if the lease was lost or the connection ended. */
function extendLease(run: RunContext): void {
  const { db, connectionId, leaseToken, deps } = run;
  const now = deps.clock?.() ?? new Date();
  const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();
  const result = db
    .prepare(
      `UPDATE mail_connections SET lease_until = ?
       WHERE id = ? AND lease_token = ? AND status = 'active'`,
    )
    .run(leaseUntil, connectionId, leaseToken);
  if (result.changes !== 1) {
    throw new RunStoppedError(readDue(db, connectionId)?.status === 'active' ? 'busy' : 'paused');
  }
}

type SavedPosition = { delta_link: string | null; next_link: string | null };

function currentCursor(db: DatabaseSync, connectionId: string, folder: Folder): SavedPosition {
  const row = db
    .prepare(
      'SELECT delta_link, next_link FROM mail_cursors WHERE connection_id = ? AND folder = ?',
    )
    .get(connectionId, folder) as SavedPosition | undefined;
  return row ?? { delta_link: null, next_link: null };
}

function splitValid(messages: unknown[]): { valid: StoredMessageInput[]; malformed: number } {
  const valid: StoredMessageInput[] = [];
  for (const message of messages) {
    const parsed = messageSchema.safeParse(message);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return { valid, malformed: messages.length - valid.length };
}

function storePageFor(run: RunContext, folder: Folder) {
  const { db, connectionId, deps } = run;
  return (page: DeltaPage): void => {
    extendLease(run);
    const { valid, malformed } = splitValid(page.messages);
    const position = { connectionId, folder, deltaLink: page.deltaLink, nextLink: page.nextLink };
    if (!valid.length && !malformed) {
      if (!saveCursor(db, position, new Date().toISOString())) {
        throw new RunStoppedError('paused');
      }
      return;
    }
    runCommand(db, MAIL_ACTOR, {
      command: 'mail.storeMessages',
      idempotencyKey: randomUUID(),
      input: {
        connectionId,
        folder,
        messages: valid,
        malformed,
        deltaLink: page.deltaLink,
        nextLink: page.nextLink,
        staffDomains: deps.staffDomains,
      },
    });
  };
}

type FolderRun = { run: RunContext; auth: GraphAuth };

async function syncFolder({ run, auth }: FolderRun, folder: Folder): Promise<void> {
  const { db, connectionId, deps } = run;
  const now = deps.clock?.() ?? new Date();
  const onPage = storePageFor(run, folder);
  const saved = currentCursor(db, connectionId, folder);
  const resumeFrom = saved.next_link ?? saved.delta_link;
  try {
    await readDelta(auth, resumeFrom ?? firstDeltaUrl(folder, now), onPage);
  } catch (error) {
    if (!(error instanceof GraphGoneError) || !resumeFrom) {
      throw error;
    }
    db.prepare('DELETE FROM mail_cursors WHERE connection_id = ? AND folder = ?').run(
      connectionId,
      folder,
    );
    await readDelta(auth, firstDeltaUrl(folder, now), onPage);
  }
}

type Failure = {
  outcome: SyncOutcome;
  error: string;
  nextAttemptAt: string;
  countFailure: boolean;
};

function backoffMinutes(failureCount: number): number {
  return Math.min(BACKOFF_FIRST_MINUTES * 2 ** failureCount, BACKOFF_MAX_MINUTES);
}

function failureOf(error: unknown, now: Date, failureCount: number): Failure {
  if (error instanceof GraphThrottledError) {
    const wait = now.getTime() + error.retryAfterSeconds * 1000;
    return {
      outcome: 'throttled',
      error: error.message,
      nextAttemptAt: new Date(wait).toISOString(),
      countFailure: false,
    };
  }
  const message = error instanceof Error ? error.message : 'Sync failed';
  const wait = now.getTime() + backoffMinutes(failureCount) * 60_000;
  return {
    outcome: 'failed',
    error: message.slice(0, 300),
    nextAttemptAt: new Date(wait).toISOString(),
    countFailure: true,
  };
}

type RecordResult = { ok: boolean; error?: string; nextAttemptAt?: string; countFailure?: boolean };

function record(run: RunContext, result: RecordResult): void {
  runCommand(run.db, MAIL_ACTOR, {
    command: 'mail.recordSync',
    idempotencyKey: randomUUID(),
    input: {
      id: run.connectionId,
      leaseToken: run.leaseToken,
      ok: result.ok,
      error: result.error ?? null,
      nextAttemptAt: result.nextAttemptAt ?? null,
      countFailure: result.countFailure ?? false,
      backfillDone: result.ok,
    },
  });
}

async function syncFolders(run: RunContext): Promise<void> {
  const { db, connectionId, deps } = run;
  const renew = async () => (await accessTokenFor(db, connectionId, deps)).accessToken;
  const auth: GraphAuth = { fetch: deps.fetch, accessToken: await renew(), renew };
  for (const folder of FOLDERS) {
    await syncFolder({ run, auth }, folder);
  }
}

function recordFailure(run: RunContext, error: unknown): SyncOutcome {
  const now = run.deps.clock?.() ?? new Date();
  const count = readDue(run.db, run.connectionId)?.failure_count ?? 0;
  const failure = failureOf(error, now, count);
  record(run, { ok: false, ...failure });
  return readDue(run.db, run.connectionId)?.status === 'paused' ? 'paused' : failure.outcome;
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
  if (typeof lease === 'string') {
    return lease;
  }
  const run: RunContext = { db, connectionId, leaseToken: lease.token, deps };
  try {
    await syncFolders(run);
    if (calendarOn(deps)) {
      extendLease(run);
      await syncCalendar(db, connectionId, deps);
    }
    record(run, { ok: true });
    return 'synced';
  } catch (error) {
    if (error instanceof ReconnectNeededError) {
      return 'reconnect';
    }
    if (error instanceof RunStoppedError) {
      return error.outcome;
    }
    return recordFailure(run, error);
  }
}

/** Connections synced at once: Graph fetches overlap, while SQLite writes stay serialized. */
export const SYNC_CONCURRENCY = 4;

/** Runs `work` over the items with at most `limit` in flight. */
async function inPool<Item>(
  items: Item[],
  limit: number,
  work: (item: Item) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** Each sync run drops receipts and skipped-mail counts past their keep time; never stops the run. */
function pruneOldRows(db: DatabaseSync, asOf: string): void {
  try {
    runCommand(db, MAIL_ACTOR, {
      command: 'mail.prune',
      idempotencyKey: randomUUID(),
      input: { asOf },
    });
  } catch (error) {
    logError('Housekeeping failed', error);
  }
}

/** Runs every active, due connection once; one connection's failure never stops the others. */
export async function syncAllDue(db: DatabaseSync, deps: SyncDeps): Promise<void> {
  const stamp = (deps.clock?.() ?? new Date()).toISOString();
  pruneOldRows(db, stamp);
  const due = db
    .prepare(
      `SELECT id FROM mail_connections
       WHERE status = 'active' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`,
    )
    .all(stamp) as { id: string }[];
  await inPool(due, SYNC_CONCURRENCY, (connection) =>
    syncConnection(db, connection.id, deps).then(
      () => undefined,
      (error: unknown) => {
        logError('Outlook sync failed', error);
      },
    ),
  );
}

/** Starts the five-minute timer. Returns a function that stops it and waits for the run in flight. */
export function startMailSync(db: DatabaseSync, deps: SyncDeps): () => Promise<void> {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = syncAllDue(db, deps)
      .then(() => runSequences(db, deps))
      .then(() => undefined)
      .catch((error: unknown) => {
        logError('Outlook sync failed', error);
      })
      .finally(() => {
        running = null;
      });
  }, SYNC_INTERVAL_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}

const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Prunes old receipts and skipped-mail counts, and runs the given sweeps, now and then daily. Returns a function that stops it. */
export function startDailyPrune(db: DatabaseSync, sweeps: (() => void)[] = []): () => void {
  const prune = () => {
    try {
      runCommand(db, MAIL_ACTOR, {
        command: 'mail.prune',
        idempotencyKey: randomUUID(),
        input: {},
      });
      sweepVendorReviews(db);
      sweepPromises(db);
      snapshotOpenDeals(db);
      pruneTableau(db);
      pruneRecordViews(db);
      clearOldMailBodies(db);
      sweeps.forEach((sweep) => sweep());
    } catch (error) {
      logError('Housekeeping failed', error);
    }
  };
  prune();
  const timer = setInterval(prune, PRUNE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
