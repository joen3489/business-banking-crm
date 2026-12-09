import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { saveCursor, storePage } from './mail-store.ts';
import type { StoreContext } from './mail-store.ts';
import { WRITERS, idField, outcome, reload, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The system actor of `src/commands/mail.ts`; only it may store synced mail. */
const SYSTEM_MAIL = 'system:mail';

type ConnectionRow = Row & {
  user_id: string;
  mailbox: string;
  backfill_done_at: string | null;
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

const messageSchema = z.strictObject({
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
});

export type StoredMessageInput = z.infer<typeof messageSchema>;

const storeSchema = z.strictObject({
  connectionId: idField,
  folder: z.enum(['inbox', 'sentitems']),
  messages: z.array(messageSchema).max(500),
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
    const { related, ...counts } = storePage(context, input.messages);
    if (input.deltaLink) {
      saveCursor(db, connection.id, input.folder, input.deltaLink, now);
    }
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
  ok: z.boolean(),
  error: z.string().trim().max(300).nullable(),
  /** Throttled by Microsoft: no attempt before this time. */
  nextAttemptAt: z.string().nullable(),
  backfillDone: z.boolean(),
});

/** Ends a sync run: releases the lease and records success or the last error. */
export const mailRecordSync = defineCommand({
  schema: recordSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== SYSTEM_MAIL) {
      throw new AppError(403, 'Only mail sync records a sync');
    }
    const before = requireConnection(db, input.id);
    const backfill = input.ok && !before.backfill_done_at && input.backfillDone;
    updateRow(db, 'mail_connections', input.id, now, {
      lease_until: null,
      next_attempt_at: input.nextAttemptAt,
      last_error: input.ok ? null : input.error,
      ...(input.ok ? { last_success_at: now } : {}),
      ...(backfill ? { backfill_done_at: now } : {}),
    });
    return reload(db, 'mail_connections', 'mail_connection', input.id, before);
  },
});

export const mailSyncCommands = {
  'mail.storeMessages': mailStoreMessages,
  'mail.recordSync': mailRecordSync,
};
