import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { SEQUENCE_ACTOR } from '../commands/sequence-store.ts';
import type { SequenceRow } from '../commands/sequences.ts';
import { SendError, userSender } from '../microsoft/send.ts';
import type { MailSender } from '../microsoft/send.ts';
import { configuredTimeZone } from '../domain/time-zone.ts';
import { bodyToHtml } from '../http/email-html.ts';
import type { MailDeps } from '../mail/access-token.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { mergeTemplate } from './plan.ts';
import { nextStepOf, stopReasonFor } from './rules.ts';
import type { EnrollmentRow, StepRow } from './rules.ts';
import { inSendWindow, localDay, sendRuleOf } from './schedule.ts';

export type SequenceDeps = MailDeps & {
  /** Tests set the clock. */
  clock?: () => Date;
  /** Sending on; absent means `CRM_MS_SEND=1` decides. */
  send?: boolean;
  timeZone?: string;
};

export type RunSummary = { sent: number; stopped: number; held: number };

/** The runner works for the credit union: every team's enrollments are due, each from its sender. */
const EVERY_ENROLLMENT = visibleSql(SYSTEM_SIGHT, 'sequence_enrollments', 'e');

/** An intent younger than this may still be in flight in another run, so it is left alone. */
const STALE_INTENT_MS = 2 * 60 * 1000;
const BUSY_RETRY_MS = 30 * 60 * 1000;
const DAY_LOOKBACK_MS = 36 * 60 * 60 * 1000;

type Base = { db: DatabaseSync; now: Date; summary: RunSummary };
type Context = Base & { deps: SequenceDeps };

function command(context: Base, name: string, input: Record<string, unknown>): unknown {
  return runCommand(context.db, SEQUENCE_ACTOR, {
    command: name,
    idempotencyKey: randomUUID(),
    input: { ...input, at: context.now.toISOString() },
  });
}

function stopWith(context: Base, id: string, reason: string): void {
  command(context, 'sequenceEnrollment.autoStop', { id, reason });
  context.summary.stopped += 1;
}

function hold(context: Base, id: string, reason: string, extra: Record<string, unknown> = {}) {
  runCommand(context.db, SEQUENCE_ACTOR, {
    command: 'sequenceEnrollment.hold',
    idempotencyKey: randomUUID(),
    input: { id, reason, ...extra },
  });
  context.summary.held += 1;
}

/** Ends every open enrollment whose contact replied, met, was archived or lost the address. */
export function sweepStops(db: DatabaseSync, now: Date = new Date()): number {
  const context: Base = { db, now, summary: { sent: 0, stopped: 0, held: 0 } };
  const open = db
    .prepare(
      `SELECT * FROM sequence_enrollments e
       WHERE ${EVERY_ENROLLMENT} AND status IN ('active', 'paused') ORDER BY id`,
    )
    .all() as EnrollmentRow[];
  for (const enrollment of open) {
    const step = nextStepOf(db, enrollment);
    const reason = stopReasonFor(db, enrollment, step ? step.stop_on_reply === 1 : true);
    if (reason) {
      stopWith(context, enrollment.id, reason);
    }
  }
  return context.summary.stopped;
}

function sendersToday(context: Context, userId: string): number {
  const { db, now, deps } = context;
  const zone = deps.timeZone ?? configuredTimeZone();
  const since = new Date(now.getTime() - DAY_LOOKBACK_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} s.intent_at FROM sequence_sends s
       JOIN sequence_enrollments e ON e.id = s.enrollment_id
       WHERE e.enrolled_by = ? AND s.intent_at >= ?`,
    )
    .all(userId, since) as { intent_at: string }[];
  const today = localDay(now, zone);
  return rows.filter((row) => localDay(row.intent_at, zone) === today).length;
}

function activeSender(db: DatabaseSync, userId: string): Actor | null {
  const row = db
    .prepare("SELECT display_name, role FROM users WHERE id = ? AND status = 'active'")
    .get(userId) as { display_name: string; role: Actor['role'] } | undefined;
  return row && row.role !== 'analyst'
    ? { id: userId, name: row.display_name, role: row.role }
    : null;
}

type Due = { enrollment: EnrollmentRow; step: StepRow; sequence: SequenceRow; sender: Actor };

function templateOf(db: DatabaseSync, id: string) {
  return db.prepare('SELECT subject, body FROM email_templates WHERE id = ?').get(id) as {
    subject: string;
    body: string;
  };
}

/** A step whose intent was recorded but never recorded as sent: look in Sent Items, else ask a person. */
function settleUnknown(context: Context, due: Due, intentAt: string): void {
  if (context.now.getTime() - Date.parse(intentAt) < STALE_INTENT_MS) {
    return;
  }
  const { enrollment, sender } = due;
  const merged = mergeTemplate(
    context.db,
    templateOf(context.db, due.step.template_id),
    sender,
    {
      contactId: enrollment.contact_id,
      dealId: enrollment.deal_id,
      companyId: enrollment.company_id,
    },
    localDay(intentAt, context.deps.timeZone ?? configuredTimeZone()),
  );
  const found = context.db
    .prepare(
      `SELECT m.internet_message_id AS id, m.sent_at FROM mail_messages m
       JOIN mail_recipients r ON r.message_id = m.id
       JOIN mail_connections c ON lower(c.mailbox) = lower(m.from_address)
       WHERE c.user_id = ? AND r.address = ? AND m.subject = ? AND m.sent_at >= ? LIMIT 1`,
    )
    .get(enrollment.enrolled_by, enrollment.email, merged.subject, intentAt) as
    { id: string; sent_at: string } | undefined;
  if (!found) {
    hold(context, enrollment.id, 'review_send');
    return;
  }
  runCommand(context.db, SEQUENCE_ACTOR, {
    command: 'sequenceEnrollment.resolve',
    idempotencyKey: randomUUID(),
    input: { id: enrollment.id, sent: true, internetMessageId: found.id, at: found.sent_at },
  });
}

async function deliver(context: Context, due: Due, sender: MailSender): Promise<void> {
  const { db } = context;
  const { enrollment, step } = due;
  const template = templateOf(db, step.template_id);
  const day = localDay(context.now, context.deps.timeZone ?? configuredTimeZone());
  const target = {
    contactId: enrollment.contact_id,
    dealId: enrollment.deal_id,
    companyId: enrollment.company_id,
  };
  const merged = mergeTemplate(db, template, due.sender, target, day);
  if (merged.flagged.length > 0) {
    hold(context, enrollment.id, 'merge_field');
    return;
  }
  if (sensitiveReason(`${merged.subject}\n${merged.body}`)) {
    stopWith(context, enrollment.id, 'sensitive');
    return;
  }
  const claim = command(context, 'sequenceStep.claim', { enrollmentId: enrollment.id }) as {
    outcome: string;
  };
  if (claim.outcome !== 'claimed') {
    context.summary.stopped += 1;
    return;
  }
  const mail = {
    subject: merged.subject,
    htmlBody: bodyToHtml(merged.body),
    to: [enrollment.email],
    cc: [],
  };
  let sent: { internetMessageId: string };
  try {
    sent = await sender.send(mail);
  } catch (error) {
    failedSend(context, enrollment.id, error);
    return;
  }
  command(context, 'sequenceStep.record', {
    enrollmentId: enrollment.id,
    stepId: step.id,
    internetMessageId: sent.internetMessageId,
    subject: merged.subject,
    body: merged.body,
  });
  context.summary.sent += 1;
}

/** A refusal that proves nothing was sent releases the step; anything unclear waits for a person. */
function failedSend(context: Context, id: string, error: unknown): void {
  if (error instanceof SendError && error.kind === 'busy') {
    const retryAt = new Date(context.now.getTime() + BUSY_RETRY_MS).toISOString();
    hold(context, id, 'retry', { releaseIntent: true, retryAt });
  } else if (error instanceof SendError && error.kind === 'no-access') {
    hold(context, id, 'sender_unavailable', { releaseIntent: true });
  } else {
    hold(context, id, 'review_send');
  }
}

function loadDue(context: Context, enrollment: EnrollmentRow): Due | null {
  const { db } = context;
  const step = nextStepOf(db, enrollment);
  const sequence = db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM sequences WHERE id = ?`)
    .get(enrollment.sequence_id) as SequenceRow;
  const sender = activeSender(db, enrollment.enrolled_by);
  if (!step || sequence.archived_at) {
    return null;
  }
  if (!sender) {
    hold(context, enrollment.id, 'sender_unavailable');
    return null;
  }
  return { enrollment, step, sequence, sender };
}

function withinLimits(context: Context, due: Due): boolean {
  const { sequence, enrollment } = due;
  const rule = sendRuleOf(context.db, sequence);
  const zone = context.deps.timeZone ?? configuredTimeZone();
  return (
    inSendWindow(context.now, rule, zone) &&
    sendersToday(context, enrollment.enrolled_by) < sequence.daily_limit
  );
}

async function processOne(context: Context, enrollment: EnrollmentRow): Promise<void> {
  const due = loadDue(context, enrollment);
  if (!due || !withinLimits(context, due)) {
    return;
  }
  const existing = context.db
    .prepare(
      `SELECT ${SIGHT_CHECKED} state, intent_at FROM sequence_sends WHERE enrollment_id = ? AND step_id = ?`,
    )
    .get(enrollment.id, due.step.id) as { state: string; intent_at: string } | undefined;
  if (existing) {
    settleUnknown(context, due, existing.intent_at);
    return;
  }
  const ready = await userSender(context.db, context.deps, enrollment.enrolled_by);
  if (ready.status === 'ok') {
    await deliver(context, due, ready.sender);
  } else if (ready.status !== 'unavailable') {
    hold(context, enrollment.id, 'sender_unavailable');
  }
}

/**
 * One pass of the sequence runner: end enrollments that met a stop rule, then send every step that
 * is due, inside the sender's window and under their daily limit. Safe to run any number of times.
 */
export async function runSequences(db: DatabaseSync, deps: SequenceDeps): Promise<RunSummary> {
  const summary: RunSummary = { sent: 0, stopped: 0, held: 0 };
  if (!(deps.send ?? process.env.CRM_MS_SEND === '1')) {
    return summary;
  }
  const now = deps.clock?.() ?? new Date();
  const context: Context = { db, deps, now, summary };
  summary.stopped += sweepStops(db, now);
  const due = db
    .prepare(
      `SELECT e.* FROM sequence_enrollments e
       WHERE ${EVERY_ENROLLMENT} AND e.status = 'active' AND e.next_send_at <= ? ORDER BY e.next_send_at, e.id`,
    )
    .all(now.toISOString()) as EnrollmentRow[];
  for (const enrollment of due) {
    try {
      await processOne(context, enrollment);
    } catch (error) {
      console.error('Sequence step failed', error instanceof Error ? error.message : '');
    }
  }
  return summary;
}
