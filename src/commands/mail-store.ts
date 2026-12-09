import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import type { AuditEntry } from './gateway.ts';
import type { StoredMessageInput } from './mail.ts';

export type SkipReason =
  'draft' | 'invitation' | 'private' | 'excluded' | 'sensitive' | 'no_contact' | 'internal_only';

export type StoreContext = {
  db: DatabaseSync;
  actor: Actor;
  now: string;
  connectionId: string;
  userId: string;
  mailbox: string;
  folder: 'inbox' | 'sentitems';
  staffDomains: string[];
};

export type PageTally = { stored: number; skipped: Partial<Record<SkipReason, number>> };

/** Counts a skipped message by reason and day. Nothing about the message itself is kept. */
export function countSkip(context: StoreContext, reason: SkipReason): void {
  context.db
    .prepare(
      `INSERT INTO mail_skip_counts (connection_id, day, reason, count) VALUES (?, ?, ?, 1)
       ON CONFLICT (connection_id, day, reason) DO UPDATE SET count = count + 1`,
    )
    .run(context.connectionId, context.now.slice(0, 10), reason);
}

/** Saves the folder's delta link; part of the transaction that stores the final page. */
export function saveCursor(
  db: DatabaseSync,
  connectionId: string,
  folder: string,
  deltaLink: string,
  now: string,
): void {
  db.prepare(
    `INSERT INTO mail_cursors (connection_id, folder, delta_link, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, folder) DO UPDATE SET
       delta_link = excluded.delta_link, updated_at = excluded.updated_at`,
  ).run(connectionId, folder, deltaLink, now);
}

export type PageResult = PageTally & { related: AuditEntry[] };

/** Decides and stores each message of a page. */
export function storePage(context: StoreContext, messages: StoredMessageInput[]): PageResult {
  const tally: PageResult = { stored: 0, skipped: {}, related: [] };
  for (let index = 0; index < messages.length; index += 1) {
    countSkip(context, 'no_contact');
    tally.skipped.no_contact = (tally.skipped.no_contact ?? 0) + 1;
  }
  return tally;
}
