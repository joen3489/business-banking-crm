import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { saveCursor, storePage } from './mail-store.ts';
import { pruneUnlogged } from './mail-unlogged.ts';
import type { StoreContext } from './mail-store.ts';
import { WRITERS, idField, outcome, reload, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The system actor of `src/commands/mail.ts`; only it may store synced mail. */
const SYSTEM_MAIL = 'system:mail';

type ConnectionRow = Row & {
  user_id: string;
  mailbox: string;
  backfill_done_at: string | null;
  last_success_at: string | null;
  status: string;
  lease_token: string | null;
  failure_count: number;
};

function requireConnection(db: DatabaseSync, id: string): ConnectionRow {
  const row = db.prepare('SELECT * FROM mail_connections WHERE id = ?').get(id) as
    ConnectionRow | undefined;
  if (!row) {
    throw new AppError(404, 'Outlook connection not found');
  }
  return row;
}

const personSchema = z.strictObject({ address: z.string().max(320), name: z.string().nullable() });

export const messageSchema = z.strictObject({
  graphId: z.string().min(1).max(500),
  internetMessageId: z.string().max(998).nullable(),
  conversationId: z.string().max(500).nullable(),
  subject: z.string().max(1000),
  from: personSchema.nullable(),
  to: z.array(personSchema).max(500),
  cc: z.array(personSchema).max(500),
  sentAt: z.string().min(1),
  receivedAt: z.string().min(1),
  body: z.string().max(100_000),
  categories: z.array(z.string().max(200)).max(100),
  isDraft: z.boolean(),
  isInvitation: z.boolean(),
  headers: z.record(z.string().max(100), z.string().max(2000)).default({}),
});

export type StoredMessageInput = z.infer<typeof messageSchema>;

const storeSchema = z.strictObject({
  connectionId: idField,
  folder: z.enum(['inbox', 'sentitems']),
  messages: z.array(messageSchema).max(500),
  /** Messages the runner dropped because they did not parse; counted as skipped. */
  malformed: z.number().int().min(0).max(500).default(0),
  /** Set on a page that is not the last: where a stopped backfill resumes. */
  nextLink: z.string().nullable().default(null),
  /** Set on the final page of a delta query: saved in this same transaction. */
  deltaLink: z.string().nullable(),
  staffDomains: z.array(z.string().max(255)).max(100),
});

/**
 * Stores one page of a mailbox delta query as the system actor. The audited outcome holds counts and
 * message ids only: never a subject, an address or a body.
 */
export const mailStoreMessages = defineCommand({
  schema: storeSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync stores messages');
    }
    const connection = requireConnection(db, input.connectionId);
    if (connection.status !== 'active') {
      throw new AppError(409, 'The Outlook connection is not active');
    }
    const context: StoreContext = {
      db,
      actor,
      now,
      connectionId: connection.id,
      userId: connection.user_id,
      mailbox: connection.mailbox,
      folder: input.folder,
      staffDomains: input.staffDomains,
    };
    const { related, ...counts } = storePage(context, input.messages, input.malformed);
    saveCursor(db, { ...input, connectionId: connection.id }, now);
    const after = {
      id: connection.id,
      version: connection.version,
      folder: input.folder,
      ...counts,
    };
    return { ...outcome('mail_sync_page', connection.id, null, after), related };
  },
});

const recordSchema = z.strictObject({
  id: idField,
  /** The token of the lease this run took; a run that lost its lease records nothing. */
  leaseToken: z.string().min(1),
  ok: z.boolean(),
  error: z.string().trim().max(300).nullable(),
  /** No attempt before this time: Microsoft's Retry-After, or the failure backoff. */
  nextAttemptAt: z.string().nullable(),
  /** False for a throttle: waiting is not a failure. */
  countFailure: z.boolean(),
  backfillDone: z.boolean(),
});

/** Consecutive failures after which the connection is paused with a reason the banker can read. */
export const MAX_FAILURES = 8;

type RecordInput = z.infer<typeof recordSchema>;

/** The eighth failure in a row pauses the connection and deletes its token, like any pause. */
function pauseAfterFailures(db: DatabaseSync, row: ConnectionRow, input: RecordInput, now: string) {
  updateRow(db, 'mail_connections', row.id, now, {
    status: 'paused',
    paused_reason:
      `Sync failed ${MAX_FAILURES} times in a row: ${input.error ?? 'unknown error'}`.slice(0, 500),
    last_error: input.error,
    failure_count: 0,
    lease_until: null,
    lease_token: null,
  });
  db.prepare('DELETE FROM mail_tokens WHERE connection_id = ?').run(row.id);
}

/** The columns a finished run changes: the lease is released whatever the result. */
function recordedColumns(before: ConnectionRow, input: RecordInput, failures: number, now: string) {
  const backfill = input.ok && !before.backfill_done_at && input.backfillDone;
  return {
    lease_until: null,
    lease_token: null,
    failure_count: failures,
    next_attempt_at: input.nextAttemptAt,
    last_error: input.ok ? null : input.error,
    ...(input.ok ? { last_success_at: now } : {}),
    ...(backfill ? { backfill_done_at: now } : {}),
  };
}

/** Ends a sync run: releases the lease and records success, the last error and the failure count. */
export const mailRecordSync = defineCommand({
  schema: recordSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync records a sync');
    }
    const before = requireConnection(db, input.id);
    if (before.lease_token !== input.leaseToken || before.status !== 'active') {
      return { ...outcome('mail_connection', before.id, before, before), skipAudit: true };
    }
    const failures = input.ok ? 0 : before.failure_count + (input.countFailure ? 1 : 0);
    if (failures >= MAX_FAILURES) {
      pauseAfterFailures(db, before, input, now);
    } else {
      updateRow(
        db,
        'mail_connections',
        input.id,
        now,
        recordedColumns(before, input, failures, now),
      );
    }
    const result = reload(db, 'mail_connections', 'mail_connection', input.id, before);
    return isRoutineSuccess(before, input) ? { ...result, skipAudit: true } : result;
  },
});

/** A success after a success, with the backfill done and no failures to clear: only the lease changed. */
function isRoutineSuccess(before: ConnectionRow, input: RecordInput): boolean {
  const first = before.last_success_at === null || before.backfill_done_at === null;
  return input.ok && !first && before.failure_count === 0;
}

/** Receipts are kept for a week, skipped-mail counts for two. */
export const RECEIPT_KEEP_DAYS = 7;
export const SKIP_COUNT_KEEP_DAYS = 14;

/** Housekeeping: deletes old receipts and skipped-mail counts, as of `asOf` (default now). No audit row. */
export const mailPrune = defineCommand({
  schema: z.strictObject({ asOf: z.iso.datetime().optional() }),
  roles: WRITERS,
  handler: ({ db, actor, now, input }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync prunes');
    }
    const day = (keep: number) => new Date(Date.parse(input.asOf ?? now) - keep * 86_400_000);
    const receipts = db
      .prepare('DELETE FROM receipts WHERE created_at < ?')
      .run(day(RECEIPT_KEEP_DAYS).toISOString());
    const skips = db
      .prepare('DELETE FROM mail_skip_counts WHERE day < ?')
      .run(day(SKIP_COUNT_KEEP_DAYS).toISOString().slice(0, 10));
    const unlogged = pruneUnlogged(db, input.asOf ?? now);
    return {
      recordType: 'mail_housekeeping',
      recordId: 'prune',
      before: null,
      after: null,
      result: { receipts: Number(receipts.changes), skipCounts: Number(skips.changes), unlogged },
      skipAudit: true,
    };
  },
});

export const mailSyncCommands = {
  'mail.prune': mailPrune,
  'mail.storeMessages': mailStoreMessages,
  'mail.recordSync': mailRecordSync,
};
