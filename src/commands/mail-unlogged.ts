import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { emailDomain } from '../domain/normalize.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS, idField, outcome, reload, updateRow } from './shared.ts';
import type { StoredMessageInput } from './mail-sync.ts';
import type { Row } from './shared.ts';

/** How long a kept sender and subject stay: the same window as skipped-mail counts. */
export const UNLOGGED_KEEP_DAYS = 14;

/** Exactly what is kept about a message from someone who is not a contact. Never a body or recipient. */
export type UnloggedMessage = {
  connectionId: string;
  internetMessageId: string;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  receivedAt: string;
};

/** Whether the connection's owner turned the private list on. */
export function keepsUnlogged(db: DatabaseSync, connectionId: string): boolean {
  const row = db
    .prepare('SELECT keep_unlogged AS keep FROM mail_connections WHERE id = ?')
    .get(connectionId) as { keep: number } | undefined;
  return row?.keep === 1;
}

/** Keeps one message once; a message seen again, or dismissed, is not added a second time. */
export function keepUnlogged(db: DatabaseSync, message: UnloggedMessage, now: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO mail_unlogged
       (id, connection_id, internet_message_id, from_address, from_name, subject, received_at,
        created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    message.connectionId,
    message.internetMessageId,
    message.fromAddress,
    message.fromName,
    message.subject,
    message.receivedAt,
    now,
  );
}

/** Deletes every kept row of a connection: on disconnect, when the setting goes off, and on disable. */
export function clearUnlogged(db: DatabaseSync, connectionId: string): void {
  db.prepare('DELETE FROM mail_unlogged WHERE connection_id = ?').run(connectionId);
}

/** Deletes rows kept or received more than 14 days before `asOf`; returns how many went. */
export function pruneUnlogged(db: DatabaseSync, asOf: string): number {
  const cutoff = new Date(Date.parse(asOf) - UNLOGGED_KEEP_DAYS * 86_400_000).toISOString();
  const result = db
    .prepare('DELETE FROM mail_unlogged WHERE created_at < ? OR received_at < ?')
    .run(cutoff, cutoff);
  return Number(result.changes);
}

/** What `keepForList` needs of a sync page. */
export type ListState = {
  db: DatabaseSync;
  now: string;
  connectionId: string;
  folder: string;
  ownDomains: Set<string>;
};

/** The sender's lowercase address when it is outside the credit union; otherwise nothing. */
function outsideSender(state: ListState, message: StoredMessageInput): string | null {
  const sender = message.from?.address.trim().toLowerCase() ?? '';
  const outside = sender.includes('@') && !state.ownDomains.has(emailDomain(sender));
  return outside ? sender : null;
}

/**
 * Keeps the sender, subject, received time and message id of an inbox message that matched no
 * contact, but only when the banker turned the private list on. Only a message that passed every
 * earlier check gets here, so one whose text fails `sensitiveReason` was already skipped. Never the
 * body or a recipient.
 */
export function keepForList(state: ListState, message: StoredMessageInput): void {
  const sender = outsideSender(state, message);
  const received = Date.parse(message.receivedAt);
  const oldest = Date.parse(state.now) - UNLOGGED_KEEP_DAYS * 86_400_000;
  const fresh = !Number.isNaN(received) && received >= oldest;
  if (!sender || !fresh || !message.internetMessageId || state.folder !== 'inbox') {
    return;
  }
  if (!keepsUnlogged(state.db, state.connectionId)) {
    return;
  }
  keepUnlogged(
    state.db,
    {
      connectionId: state.connectionId,
      internetMessageId: message.internetMessageId,
      fromAddress: sender,
      fromName: message.from?.name?.trim() || null,
      subject: message.subject,
      receivedAt: new Date(received).toISOString(),
    },
    state.now,
  );
}

type ConnectionRow = Row & { user_id: string };

function ownConnection(db: DatabaseSync, userId: string): ConnectionRow {
  const row = db
    .prepare("SELECT * FROM mail_connections WHERE user_id = ? AND status <> 'disconnected'")
    .get(userId) as ConnectionRow | undefined;
  if (!row) {
    throw new AppError(404, 'Outlook connection not found');
  }
  return row;
}

/** Turns the signed-in banker's private list on or off. Turning it off deletes what was kept. */
export const mailUnloggedSetting = defineCommand({
  schema: z.strictObject({ enabled: z.boolean() }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const before = ownConnection(db, actor.id);
    updateRow(db, 'mail_connections', before.id, now, { keep_unlogged: input.enabled ? 1 : 0 });
    if (!input.enabled) {
      clearUnlogged(db, before.id);
    }
    return reload(db, 'mail_connections', 'mail_connection', before.id, before);
  },
});

/**
 * Removes one row from the signed-in banker's own list. The sender, name and subject are blanked and
 * only the message id stays until the 14 days are over, so Outlook delivering the message again does
 * not bring it back. Another banker's row, and an admin's, read as missing.
 */
export const mailUnloggedDismiss = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const row = db
      .prepare(
        `SELECT u.id FROM mail_unlogged u JOIN mail_connections c ON c.id = u.connection_id
         WHERE u.id = ? AND c.user_id = ? AND u.dismissed_at IS NULL`,
      )
      .get(input.id, actor.id) as { id: string } | undefined;
    if (!row) {
      throw new AppError(404, 'Message not found');
    }
    db.prepare(
      `UPDATE mail_unlogged SET from_address = '', from_name = NULL, subject = '', dismissed_at = ?
       WHERE id = ?`,
    ).run(now, input.id);
    // Ids only: the audit row never carries an address or a subject.
    return outcome('mail_unlogged', input.id, { id: input.id, version: 1 }, null);
  },
});

export const mailUnloggedCommands = {
  'mailUnlogged.setting': mailUnloggedSetting,
  'mailUnlogged.dismiss': mailUnloggedDismiss,
};
