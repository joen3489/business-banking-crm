import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import { ADMIN_ONLY, WRITERS, idField, reload, updateRow } from './shared.ts';
import { saveCursor, storePage } from './mail-store.ts';
import type { StoreContext } from './mail-store.ts';
import { WRITERS, idField, outcome, reload, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

/** The actor token refresh and sync run as; its admin role lets it pause any connection. */
export const MAIL_ACTOR: Actor = {
  id: 'system:mail',
  name: 'Mail sync',
  role: 'admin',
  via: 'system:mail',
};

/** The only actor that may run `mail.connect`: the consent callback, after its own checks. */
export const MAIL_CONNECT_ACTOR: Actor = {
  id: 'system:mail-connect',
  name: 'Mail consent',
  role: 'admin',
  via: 'system:mail-connect',
};

type ConnectionRow = Row & {
  user_id: string;
  mailbox: string;
  status: string;
  backfill_done_at: string | null;
};

/** Another banker's connection reads as missing, so its existence is not revealed. */
function ownConnection(db: DatabaseSync, actor: Actor, id: string): ConnectionRow {
  const row = db.prepare('SELECT * FROM mail_connections WHERE id = ?').get(id) as
    ConnectionRow | undefined;
  if (!row || (row.user_id !== actor.id && actor.role !== 'admin')) {
    throw new AppError(404, 'Outlook connection not found');
  }
  return row;
}

function requireConnection(db: DatabaseSync, id: string): ConnectionRow {
  const row = db.prepare('SELECT * FROM mail_connections WHERE id = ?').get(id) as
    ConnectionRow | undefined;
  if (!row) {
    throw new AppError(404, 'Outlook connection not found');
  }
  return row;
}

const connectSchema = z.strictObject({
  id: idField,
  userId: idField,
  mailbox: z.string().trim().toLowerCase().min(3).max(320),
  entraOid: idField,
  /** Sealed by the caller under the user and connection ids; the plain token never reaches a command. */
  sealedRefreshToken: z.string().startsWith('v1:'),
});

function requireBoundOid(db: DatabaseSync, userId: string, entraOid: string): void {
  const owner = db
    .prepare("SELECT 1 FROM users WHERE id = ? AND entra_oid = ? AND status = 'active'")
    .get(userId, entraOid);
  if (!owner) {
    throw new AppError(403, 'Connect your own mailbox');
  }
}

/**
 * Records a consented mailbox. Only the consent callback may run it, as `system:mail-connect`, and
 * the oid must be the one bound to the user. The sealed token goes to `mail_tokens`; the audited
 * outcome is the connection row alone.
 */
export const mailConnect = defineCommand({
  schema: connectSchema,
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== MAIL_CONNECT_ACTOR.id) {
      throw new AppError(403, 'Only the Outlook consent flow may run mail.connect');
    }
    requireBoundOid(db, input.userId, input.entraOid);
    const before = db
      .prepare('SELECT * FROM mail_connections WHERE user_id = ?')
      .get(input.userId) as ConnectionRow | undefined;
    if (before && before.id !== input.id) {
      throw new AppError(409, 'This user already has an Outlook connection');
    }
    if (before) {
      const backfill = before.status === 'disconnected' ? null : before.backfill_done_at;
      updateRow(db, 'mail_connections', before.id, now, {
        backfill_done_at: backfill,
        mailbox: input.mailbox,
        entra_oid: input.entraOid,
        status: 'active',
        paused_reason: null,
        last_error: null,
        connected_at: now,
      });
    } else {
      db.prepare(
        `INSERT INTO mail_connections
           (id, user_id, mailbox, entra_oid, status, connected_at, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      ).run(input.id, input.userId, input.mailbox, input.entraOid, now, now, now);
    }
    db.prepare(
      `INSERT INTO mail_tokens (connection_id, sealed_refresh_token, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (connection_id) DO UPDATE SET
         sealed_refresh_token = excluded.sealed_refresh_token, updated_at = excluded.updated_at`,
    ).run(input.id, input.sealedRefreshToken, now);
    return reload(db, 'mail_connections', 'mail_connection', input.id, before ?? null);
  },
});

/** Stops sync for good: the secret and the delta links are deleted with it. */
export const mailDisconnect = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const before = ownConnection(db, actor, input.id);
    updateRow(db, 'mail_connections', input.id, now, {
      status: 'disconnected',
      paused_reason: null,
      lease_until: null,
    });
    db.prepare('DELETE FROM mail_tokens WHERE connection_id = ?').run(input.id);
    db.prepare('DELETE FROM mail_cursors WHERE connection_id = ?').run(input.id);
    return reload(db, 'mail_connections', 'mail_connection', input.id, before);
  },
});

/** Pauses a connection (admins and `system:mail`) with a reason shown to the banker; the token that no longer works is deleted. */
export const mailPause = defineCommand({
  schema: z.strictObject({ id: idField, reason: z.string().trim().min(1).max(200) }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const before = ownConnection(db, actor, input.id);
    if (before.status === 'disconnected') {
      throw new AppError(409, 'This Outlook connection is disconnected');
    }
    updateRow(db, 'mail_connections', input.id, now, {
      status: 'paused',
      paused_reason: input.reason,
      lease_until: null,
    });
    db.prepare('DELETE FROM mail_tokens WHERE connection_id = ?').run(input.id);
    return reload(db, 'mail_connections', 'mail_connection', input.id, before);
  },
});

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
    if (actor.id !== MAIL_ACTOR.id) {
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
    if (actor.id !== MAIL_ACTOR.id) {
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

export const mailCommands = {
  'mail.storeMessages': mailStoreMessages,
  'mail.recordSync': mailRecordSync,
  'mail.connect': mailConnect,
  'mail.disconnect': mailDisconnect,
  'mail.pause': mailPause,
};
