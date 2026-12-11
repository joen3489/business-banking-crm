import { randomUUID } from 'node:crypto';
import { runCommand } from '../src/commands/index.ts';
import { MAIL_ACTOR } from '../src/commands/mail.ts';
import { runSequences } from '../src/sequences/runner.ts';
import { enroll, makeDue, makeSequence } from './sequence-harness.ts';
import type { World } from './sequence-harness.ts';

export type Incoming = {
  from: string;
  subject: string;
  body?: string;
  headers?: Record<string, string>;
};

export function deliver(w: World, user: string, message: Incoming): void {
  const connection = w.db
    .prepare("SELECT id FROM mail_connections WHERE user_id = ? AND status = 'active'")
    .get(user) as { id: string };
  // After the fake clock and after real time: enrolling stamps real time, so a reply dated only by the
  // fake clock would look older than its enrollment once the real day passed the pinned hour.
  const stamp = new Date(Math.max(w.clock.now.getTime(), Date.now()) + 60_000).toISOString();
  runCommand(w.db, MAIL_ACTOR, {
    command: 'mail.storeMessages',
    idempotencyKey: randomUUID(),
    input: {
      connectionId: connection.id,
      folder: 'inbox',
      deltaLink: 'https://graph.microsoft.com/v1.0/delta-token',
      nextLink: null,
      staffDomains: [],
      messages: [
        {
          graphId: randomUUID(),
          internetMessageId: `<${randomUUID()}@in.test>`,
          conversationId: null,
          subject: message.subject,
          from: { address: message.from, name: null },
          to: [],
          cc: [],
          sentAt: stamp,
          receivedAt: stamp,
          body: message.body ?? '',
          categories: [],
          isDraft: false,
          isInvitation: false,
          headers: message.headers ?? {},
        },
      ],
    },
  });
}

export function flaggedCount(w: World): number {
  const row = w.db
    .prepare('SELECT count(*) AS n FROM contact_methods WHERE bounced_at IS NOT NULL')
    .get() as { n: number };
  return row.n;
}

export function addressOf(w: World, contactId: string): string {
  return (
    w.db
      .prepare(
        "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
      )
      .get(contactId) as { v: string }
  ).v;
}

export async function firstStepSent(w: World, contact: string) {
  const sequence = makeSequence(w, [0, 1]);
  enroll(w, sequence, [contact]);
  makeDue(w);
  await runSequences(w.db, w.deps);
  const send = w.db
    .prepare(
      `SELECT s.internet_message_id AS id FROM sequence_sends s
       JOIN sequence_enrollments e ON e.id = s.enrollment_id WHERE e.contact_id = ?`,
    )
    .get(contact) as { id: string };
  return { sequence, messageId: send.id };
}
