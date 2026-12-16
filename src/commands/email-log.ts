import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { currentCompanies, onlyOpenDeal } from '../mail/match.ts';
import { requireKnownRecipients } from '../mail/recipients.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { insertActivity, linkActivity, linkAudit } from './activity-store.ts';
import type { LinkKey } from './activity-store.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS } from './shared.ts';

export const SENSITIVE_SEND_MESSAGE =
  'Remove account, routing or Social Security numbers before sending';

const EXCERPT_CHARS = 20_000;
const TARGET_KEYS = { contact: 'contactId', company: 'companyId', deal: 'dealId' } as const;

const schema = z.strictObject({
  object: z.enum(['contact', 'company', 'deal']),
  recordId: z.string().min(1),
  to: z.array(z.string().min(3).max(320)).min(1).max(20),
  cc: z.array(z.string().min(3).max(320)).max(20).default([]),
  subject: z.string().trim().min(1).max(1000),
  body: z.string().min(1).max(100_000),
  /** The Internet message id Microsoft gave the message; mail sync recognises the sent copy by it. */
  internetMessageId: z.string().min(3).max(998),
});

type Input = z.infer<typeof schema>;

function mailboxOf(db: DatabaseSync, actor: Actor): string {
  const row = db
    .prepare("SELECT mailbox FROM mail_connections WHERE user_id = ? AND status = 'active'")
    .get(actor.id) as { mailbox: string } | undefined;
  if (!row) {
    throw new AppError(400, 'Connect Outlook before sending');
  }
  return row.mailbox;
}

function contactsOf(db: DatabaseSync, addresses: string[]): string[] {
  const lookup = db.prepare(
    `SELECT DISTINCT cm.contact_id AS id FROM contact_methods cm
     JOIN contacts c ON c.id = cm.contact_id
     WHERE cm.kind = 'email' AND cm.value_normalized = ? AND c.archived_at IS NULL`,
  );
  const found = new Set<string>();
  for (const address of addresses) {
    const rows = lookup.all(address) as { id: string }[];
    if (rows.length === 1) {
      found.add(rows[0]!.id);
    }
  }
  return [...found];
}

function insertMessage(db: DatabaseSync, input: Input, mailbox: string, actor: Actor, now: string) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO mail_messages
       (id, internet_message_id, sent_at, from_address, from_name, subject, body_text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.internetMessageId, now, mailbox, actor.name, input.subject, input.body, now);
  const recipient = db.prepare(
    'INSERT OR IGNORE INTO mail_recipients (message_id, address, name, role) VALUES (?, ?, NULL, ?)',
  );
  input.to.forEach((address) => recipient.run(id, address, 'to'));
  input.cc.forEach((address) => recipient.run(id, address, 'cc'));
  return id;
}

function linkRecipients(
  db: DatabaseSync,
  actor: Actor,
  now: string,
  activityId: string,
  contacts: string[],
) {
  const link = (key: LinkKey, recordId: string | null) => {
    if (recordId) {
      linkActivity(db, actor, now, activityId, key, recordId, 'participant');
    }
  };
  const sight = sightOf(db, actor);
  for (const contactId of contacts) {
    link('contactId', contactId);
    currentCompanies(db, contactId).forEach((companyId) => link('companyId', companyId));
    link('dealId', onlyOpenDeal(db, contactId, sight));
  }
}

/**
 * Logs an email the CRM just sent through the banker's own mailbox. The stored message carries the
 * internet message id, so the sync of Sent Items finds it and adds no second activity. Mail with
 * account, routing or Social Security numbers is refused here as well as before sending. Only the
 * send route and the sequence runner run it, after Microsoft accepted the message; the JSON command
 * API refuses it, so nobody can log an email that was never sent.
 */
export const emailLogSent = defineCommand({
  schema,
  roles: WRITERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    const mailbox = mailboxOf(db, actor);
    requireKnownRecipients(db, input.to, input.cc);
    if (sensitiveReason(`${input.subject}\n${input.body}`)) {
      throw new AppError(400, SENSITIVE_SEND_MESSAGE);
    }
    const messageId = insertMessage(db, input, mailbox, actor, now);
    const activityId = insertActivity(db, actor, now, {
      kind: 'email',
      occurredAt: now,
      subject: input.subject,
      body: input.body.slice(0, EXCERPT_CHARS),
      direction: 'outbound',
      origin: 'outlook',
      linkSource: 'participant',
      mailMessageId: messageId,
      targets: { [TARGET_KEYS[input.object]]: input.recordId },
    });
    linkRecipients(db, actor, now, activityId, contactsOf(db, [...input.to, ...input.cc]));
    return {
      recordType: 'activity',
      recordId: activityId,
      before: null,
      after: { id: activityId, kind: 'email', direction: 'outbound', mail_message_id: messageId },
      result: { id: activityId, version: 1 },
      related: [
        {
          recordType: 'mail_message',
          recordId: messageId,
          before: null,
          after: { id: messageId, sent_at: now },
        },
        ...linkAudit(db, activityId),
      ],
    };
  },
});

export const emailLogCommands = { 'email.logSent': emailLogSent };
