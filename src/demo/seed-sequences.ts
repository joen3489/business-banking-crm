/**
 * The demo's shared sequence "Broker intro, 3 touches" (day 0, then +3 and +7 business days) and
 * three broker contacts enrolled by Priya a day ago. Step 1 has gone out to all three; one broker
 * replied, so the sweep, the same rule the runner uses, has stopped that enrollment as replied.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { insertActivity } from '../commands/activity-store.ts';
import { runCommand } from '../commands/index.ts';
import { recordBounce } from '../commands/mail-inbound.ts';
import { findBouncedSend } from '../sequences/inbound.ts';
import { mergeTemplate } from '../sequences/plan.ts';
import { sweepStops } from '../sequences/runner.ts';
import { nextSendAt, sendRuleOf } from '../sequences/schedule.ts';

const HOUR_MS = 3_600_000;
const STEPS: readonly [template: string, delay: number][] = [
  ['Intro to business banking', 0],
  ['Follow-up after intro', 3],
  ['Closing the loop', 4],
];

function exec(db: DatabaseSync, actor: Actor, command: string, input: Record<string, unknown>) {
  return runCommand(db, actor, { command, idempotencyKey: randomUUID(), input }) as {
    id: string;
  };
}

function templateId(db: DatabaseSync, name: string): string {
  return (db.prepare('SELECT id FROM email_templates WHERE name = ?').get(name) as { id: string })
    .id;
}

function addressOf(db: DatabaseSync, contactId: string): string {
  const row = db
    .prepare(
      "SELECT value_normalized AS v FROM contact_methods WHERE contact_id = ? AND kind = 'email'",
    )
    .get(contactId) as { v: string };
  return row.v;
}

function storeMessage(
  db: DatabaseSync,
  at: string,
  from: string,
  to: string,
  text: [string, string],
  autoReply = false,
) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at, auto_reply)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    `<demo-seq-${id}@mail.cu-demo.test>`,
    at,
    from,
    text[0],
    text[1],
    at,
    autoReply ? 1 : 0,
  );
  db.prepare("INSERT INTO mail_recipients (message_id, address, role) VALUES (?, ?, 'to')").run(
    id,
    to,
  );
  return id;
}

export type Seeding = { db: DatabaseSync; banker: Actor; sequenceId: string; startedAt: Date };

type FirstStep = { id: string; template_id: string };

function firstStepOf(db: DatabaseSync, sequenceId: string): FirstStep {
  return db
    .prepare('SELECT id, template_id FROM sequence_steps WHERE sequence_id = ? AND position = 1')
    .get(sequenceId) as FirstStep;
}

/** When step 2 is due, counted from the first send. */
function secondStepDue(db: DatabaseSync, sequenceId: string, startedAt: Date): string {
  const sequence = db.prepare('SELECT * FROM sequences WHERE id = ?').get(sequenceId) as {
    send_window_start: string;
    send_window_end: string;
  };
  const next = db
    .prepare(
      'SELECT delay_business_days AS d FROM sequence_steps WHERE sequence_id = ? AND position = 2',
    )
    .get(sequenceId) as { d: number };
  return nextSendAt(startedAt, next.d, sendRuleOf(db, { ...sequence, business_days_only: 1 }));
}

function insertEnrollment(
  seeding: Seeding,
  contactId: string,
  step: FirstStep,
  activityId: string,
) {
  const { db, banker, sequenceId, startedAt } = seeding;
  const stamp = startedAt.toISOString();
  const enrollmentId = randomUUID();
  const due = secondStepDue(db, sequenceId, startedAt);
  db.prepare(
    `INSERT INTO sequence_enrollments (id, sequence_id, contact_id, email, enrolled_by, status,
       current_step, next_send_at, started_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', 2, ?, ?, ?, ?)`,
  ).run(
    enrollmentId,
    sequenceId,
    contactId,
    addressOf(db, contactId),
    banker.id,
    due,
    stamp,
    stamp,
    stamp,
  );
  const sent = `<demo-seq-step1-${enrollmentId}@mail.cu-demo.test>`;
  db.prepare(
    `INSERT INTO sequence_sends (id, enrollment_id, step_id, state, intent_at, internet_message_id,
       sent_at, activity_id, created_at, updated_at)
     VALUES (?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), enrollmentId, step.id, stamp, sent, stamp, activityId, stamp, stamp);
}

/** Step 1 as sent from the banker's mailbox: the stored message, its timeline email and the send record. */
export function seedFirstSend(seeding: Seeding, contactId: string): string {
  const { db, banker, sequenceId, startedAt } = seeding;
  const stamp = startedAt.toISOString();
  const step = firstStepOf(db, sequenceId);
  const template = db
    .prepare('SELECT subject, body FROM email_templates WHERE id = ?')
    .get(step.template_id) as { subject: string; body: string };
  const target = { contactId, dealId: null, companyId: null };
  const merged = mergeTemplate(db, template, banker, target, stamp.slice(0, 10));
  const mailbox = (
    db.prepare('SELECT email FROM users WHERE id = ?').get(banker.id) as { email: string }
  ).email;
  const messageId = storeMessage(db, stamp, mailbox, addressOf(db, contactId), [
    merged.subject,
    merged.body,
  ]);
  const activityId = insertActivity(db, banker, stamp, {
    kind: 'email',
    occurredAt: stamp,
    subject: merged.subject,
    body: merged.body,
    direction: 'outbound',
    origin: 'outlook',
    linkSource: 'participant',
    mailMessageId: messageId,
    targets: { contactId },
  });
  insertEnrollment(seeding, contactId, step, activityId);
  return mailbox;
}

/** A reply from the first broker, a few hours after step 1, logged on their timeline. */
function seedReply(seeding: Seeding, contactId: string, mailbox: string): void {
  const { db, banker, startedAt } = seeding;
  const at = new Date(startedAt.getTime() + 3 * HOUR_MS).toISOString();
  const from = addressOf(db, contactId);
  const messageId = storeMessage(db, at, from, mailbox, [
    'Re: Introduction from Priya Nair, business banking',
    'Thanks for reaching out. Let us talk next week.',
  ]);
  insertActivity(db, banker, at, {
    kind: 'email',
    occurredAt: at,
    subject: 'Re: Introduction from Priya Nair, business banking',
    body: 'Thanks for reaching out. Let us talk next week.',
    direction: 'inbound',
    origin: 'outlook',
    linkSource: 'participant',
    mailMessageId: messageId,
    targets: { contactId },
  });
}

/** The second broker's automatic out-of-office reply: a timeline note, and the enrollment stays active. */
function seedOutOfOffice(seeding: Seeding, contactId: string, mailbox: string): void {
  const { db, banker, startedAt } = seeding;
  const at = new Date(startedAt.getTime() + 2 * HOUR_MS).toISOString();
  const messageId = storeMessage(
    db,
    at,
    addressOf(db, contactId),
    mailbox,
    ['Automatic reply: Introduction from Priya Nair, business banking', ''],
    true,
  );
  insertActivity(db, banker, at, {
    kind: 'email',
    occurredAt: at,
    subject: 'Out of office reply',
    direction: 'inbound',
    origin: 'outlook',
    linkSource: 'participant',
    mailMessageId: messageId,
    targets: { contactId },
  });
}

/** The third broker's address bounced: the same detection the mail sync runs stops the enrollment. */
function seedBounce(seeding: Seeding, contactId: string): void {
  const { db, banker, startedAt } = seeding;
  const sent = db
    .prepare(
      `SELECT s.internet_message_id AS id FROM sequence_sends s
       JOIN sequence_enrollments e ON e.id = s.enrollment_id WHERE e.contact_id = ?`,
    )
    .get(contactId) as { id: string };
  const hit = findBouncedSend(db, banker.id, {
    from: { address: 'mailer-daemon@mail.cu-demo.test' },
    subject: 'Undeliverable: Introduction from Priya Nair, business banking',
    body: '',
    headers: { 'in-reply-to': sent.id },
  });
  const at = new Date(startedAt.getTime() + HOUR_MS).toISOString();
  recordBounce({ db, actor: banker, now: at, related: [] }, hit!);
}

export function seedSequences(
  db: DatabaseSync,
  manager: Actor,
  banker: Actor,
  brokerContactIds: string[],
): void {
  const sequence = exec(db, manager, 'sequence.create', {
    name: 'Broker intro, 3 touches',
    scope: 'shared',
  });
  for (const [name, delay] of STEPS) {
    exec(db, manager, 'sequenceStep.add', {
      sequenceId: sequence.id,
      templateId: templateId(db, name),
      delayBusinessDays: delay,
    });
  }
  const seeding: Seeding = {
    db,
    banker,
    sequenceId: sequence.id,
    startedAt: new Date(Date.now() - 24 * HOUR_MS),
  };
  const mailbox = brokerContactIds.map((contactId) => seedFirstSend(seeding, contactId));
  seedReply(seeding, brokerContactIds[0]!, mailbox[0]!);
  seedOutOfOffice(seeding, brokerContactIds[1]!, mailbox[1]!);
  seedBounce(seeding, brokerContactIds[2]!);
  sweepStops(db);
}
