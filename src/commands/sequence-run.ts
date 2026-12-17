import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { nextSendAt, sendRuleOf } from '../sequences/schedule.ts';
import { nextStepOf, stopReasonFor } from '../sequences/rules.ts';
import type { EnrollmentRow, StepRow } from '../sequences/rules.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { SEQUENCE_ACTOR, ownEnrollment, stopEnrollment } from './sequence-store.ts';
import type { SequenceRow } from './sequences.ts';
import {
  ADMIN_ONLY,
  WRITERS,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'sequence_enrollments';
const SENDS = 'sequence_sends';
const when = z.string().min(10).max(40);

function load(db: DatabaseSync, id: string): EnrollmentRow {
  return requireRow<EnrollmentRow>(db, TABLE, id, 'Enrollment');
}

/**
 * Written and committed before a message goes to Microsoft: it re-checks every stop rule in the same
 * transaction, then records the intent. The (enrollment, step) key is unique, so a step is claimed
 * once; a second claim fails with 409 and nothing is sent.
 */
export const sequenceStepClaim = defineCommand({
  schema: z.strictObject({ enrollmentId: idField, at: when }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    const enrollment = load(db, input.enrollmentId);
    const step = nextStepOf(db, enrollment);
    if (enrollment.status !== 'active' || !step) {
      throw new AppError(409, 'This enrollment has nothing to send');
    }
    const reason = stopReasonFor(db, enrollment, step.stop_on_reply === 1);
    if (reason) {
      const stopped = stopEnrollment(db, actor, input.at, enrollment, reason);
      return { ...stopped, result: { outcome: 'stopped', reason } };
    }
    const id = insertRow(db, SENDS, now, {
      enrollment_id: enrollment.id,
      step_id: step.id,
      state: 'intent',
      intent_at: input.at,
    });
    const after = { id, enrollment_id: enrollment.id, step_id: step.id, state: 'intent' };
    return {
      recordType: 'sequence_send',
      recordId: id,
      before: null,
      after,
      result: { outcome: 'claimed', stepId: step.id },
    };
  },
});

/** The next step's due moment, or completion when the sent step was the last. */
function advance(
  db: DatabaseSync,
  now: string,
  at: string,
  enrollment: EnrollmentRow,
  step: StepRow,
) {
  const following = db
    .prepare(`SELECT ${SIGHT_CHECKED} * FROM sequence_steps WHERE sequence_id = ? AND position = ?`)
    .get(step.sequence_id, step.position + 1) as StepRow | undefined;
  if (!following) {
    updateRow(db, TABLE, enrollment.id, now, {
      status: 'completed',
      next_send_at: null,
      ended_at: at,
      current_step: step.position + 1,
    });
    return;
  }
  const sequence = requireRow<SequenceRow>(db, 'sequences', step.sequence_id, 'Sequence');
  const rule = sendRuleOf(db, sequence);
  updateRow(db, TABLE, enrollment.id, now, {
    current_step: following.position,
    next_send_at: nextSendAt(new Date(at), following.delay_business_days, rule),
  });
}

function senderOf(db: DatabaseSync, userId: string): Actor {
  const row = db.prepare('SELECT display_name, role FROM users WHERE id = ?').get(userId) as
    { display_name: string; role: Actor['role'] } | undefined;
  return { id: userId, name: row?.display_name ?? 'Banker', role: row?.role ?? 'analyst' };
}

type Logged = { activityId: string; related: AuditEntry[] } | null;

/** Logs the sent message as the banker would; a failure here never undoes the record of the send. */
function logSend(
  context: { db: DatabaseSync; registry?: CommandRegistry; now: string },
  enrollment: EnrollmentRow,
  message: { subject: string; body: string; internetMessageId: string },
): Logged {
  const { db, registry, now } = context;
  db.exec('SAVEPOINT sequence_log');
  try {
    const outcome = runNested(
      db,
      senderOf(db, enrollment.enrolled_by),
      'email.logSent',
      registry!,
      {
        object: 'contact',
        recordId: enrollment.contact_id,
        to: [enrollment.email],
        subject: message.subject,
        body: message.body,
        internetMessageId: message.internetMessageId,
      },
      undefined,
      now,
    );
    db.exec('RELEASE sequence_log');
    return { activityId: outcome.recordId, related: [outcome, ...(outcome.related ?? [])] };
  } catch {
    db.exec('ROLLBACK TO sequence_log');
    db.exec('RELEASE sequence_log');
    return null;
  }
}

/** After Microsoft accepted the message: marks the step sent, schedules the next one and logs the email. */
export const sequenceStepRecord = defineCommand({
  schema: z.strictObject({
    enrollmentId: idField,
    stepId: idField,
    internetMessageId: z.string().min(3).max(998),
    subject: z.string().min(1).max(1000),
    body: z.string().min(1).max(100_000),
    at: when,
  }),
  roles: ADMIN_ONLY,
  handler: (context) => {
    const { db, input, now } = context;
    const send = db
      .prepare(`SELECT ${SIGHT_CHECKED} * FROM ${SENDS} WHERE enrollment_id = ? AND step_id = ?`)
      .get(input.enrollmentId, input.stepId) as (Row & { state: string }) | undefined;
    if (send?.state !== 'intent') {
      throw new AppError(409, 'There is no send waiting to be recorded');
    }
    const enrollment = load(db, input.enrollmentId);
    const step = requireRow<StepRow>(db, 'sequence_steps', input.stepId, 'Step');
    updateRow(db, SENDS, send.id, now, {
      state: 'sent',
      sent_at: input.at,
      internet_message_id: input.internetMessageId,
    });
    advance(db, now, input.at, enrollment, step);
    const logged = logSend(context, enrollment, input);
    if (logged) {
      updateRow(db, SENDS, send.id, now, { activity_id: logged.activityId });
    }
    const outcome = reload(db, SENDS, 'sequence_send', send.id, send);
    const progressed = reload(db, TABLE, 'sequence_enrollment', enrollment.id, enrollment);
    return { ...outcome, related: [progressed, ...(logged?.related ?? [])] };
  },
});

/** Keeps an enrollment from sending without ending it: retry later, or wait for a person. */
export const sequenceEnrollmentHold = defineCommand({
  schema: z.strictObject({
    id: idField,
    reason: z.enum(['review_send', 'merge_field', 'sender_unavailable', 'retry']),
    releaseIntent: z.boolean().default(false),
    retryAt: z.string().min(10).max(40).nullish(),
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    const before = load(db, input.id);
    if (before.status !== 'active') {
      throw new AppError(409, 'Only an active enrollment can be held');
    }
    if (input.releaseIntent) {
      db.prepare(
        `DELETE ${SIGHT_CHECKED} FROM ${SENDS} WHERE enrollment_id = ? AND state = 'intent'`,
      ).run(before.id);
    }
    if (input.reason === 'retry') {
      updateRow(db, TABLE, before.id, now, { next_send_at: input.retryAt ?? now });
    } else {
      updateRow(db, TABLE, before.id, now, { status: 'paused', pause_reason: input.reason });
    }
    return reload(db, TABLE, 'sequence_enrollment', before.id, before);
  },
});

/**
 * A banker (or the runner, finding the message in Sent Items) settles a send whose outcome was
 * unknown: it did go, so move on; or it did not, so the step is tried again.
 */
export const sequenceEnrollmentResolve = defineCommand({
  schema: z.strictObject({
    id: idField,
    sent: z.boolean(),
    internetMessageId: z.string().min(3).max(998).nullish(),
    at: when.nullish(),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const before = ownEnrollment(db, actor, input.id);
    const step = nextStepOf(db, before);
    if (before.pause_reason !== 'review_send' && actor.id !== SEQUENCE_ACTOR.id) {
      throw new AppError(409, 'Nothing is waiting to be checked on this enrollment');
    }
    const send = step
      ? (db
          .prepare(
            `SELECT ${SIGHT_CHECKED} id FROM ${SENDS} WHERE enrollment_id = ? AND step_id = ? AND state = 'intent'`,
          )
          .get(before.id, step.id) as { id: string } | undefined)
      : undefined;
    if (!step || !send) {
      throw new AppError(409, 'There is no unfinished send to settle');
    }
    const at = input.at ?? now;
    if (input.sent) {
      const given = input.internetMessageId ?? `confirmed-by-banker:${before.id}:${step.id}`;
      updateRow(db, SENDS, send.id, now, {
        state: 'sent',
        sent_at: at,
        internet_message_id: given,
      });
      updateRow(db, TABLE, before.id, now, { status: 'active', pause_reason: null });
      advance(db, now, at, { ...before, status: 'active' }, step);
    } else {
      db.prepare(`DELETE ${SIGHT_CHECKED} FROM ${SENDS} WHERE id = ?`).run(send.id);
      updateRow(db, TABLE, before.id, now, {
        status: 'active',
        pause_reason: null,
        next_send_at: now,
      });
    }
    return reload(db, TABLE, 'sequence_enrollment', before.id, before);
  },
});

/** The sweep and the sender's checks end an enrollment for a rule, as the system. */
export const sequenceEnrollmentAutoStop = defineCommand({
  schema: z.strictObject({
    id: idField,
    reason: z.enum([
      'replied',
      'bounced',
      'meeting',
      'contact_archived',
      'do_not_email',
      'no_email',
      'sensitive',
      'send_failed',
    ]),
    at: when,
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input }) =>
    stopEnrollment(db, actor, input.at, load(db, input.id), input.reason),
});

export const sequenceRunCommands = {
  'sequenceStep.claim': sequenceStepClaim,
  'sequenceStep.record': sequenceStepRecord,
  'sequenceEnrollment.hold': sequenceEnrollmentHold,
  'sequenceEnrollment.resolve': sequenceEnrollmentResolve,
  'sequenceEnrollment.autoStop': sequenceEnrollmentAutoStop,
};
