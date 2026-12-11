import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { apolloGuardSentence, notReadyReason, planEnrollment } from '../sequences/plan.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry } from './gateway.ts';
import { ownEnrollment, stopEnrollment } from './sequence-store.ts';
import { usableSequence } from './sequences.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalId,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

const TABLE = 'sequence_enrollments';

function requireConnection(db: DatabaseSync, actor: Actor): void {
  const row = db
    .prepare("SELECT 1 FROM mail_connections WHERE user_id = ? AND status = 'active'")
    .get(actor.id);
  if (!row) {
    throw new AppError(
      400,
      'Connect Outlook before enrolling anyone: sequences send from your mailbox',
    );
  }
}

const enrollSchema = z.strictObject({
  sequenceId: idField,
  contactIds: z.array(idField).min(1).max(500),
  dealId: optionalId,
  companyId: optionalId,
});

/** Enrolls the contacts the plan does not skip; the same plan the preview showed. */
export const sequenceEnroll = defineCommand({
  schema: enrollSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const sequence = usableSequence(db, actor, input.sequenceId);
    if (sequence.archived_at) {
      throw new AppError(409, 'This sequence is archived');
    }
    const notReady = notReadyReason(db, sequence.id);
    if (notReady) {
      throw new AppError(400, notReady);
    }
    requireConnection(db, actor);
    if (input.dealId) {
      requireRow(db, 'deals', input.dealId, 'Deal');
    }
    const plan = planEnrollment(db, sequence.id, actor, input.contactIds);
    // A contact Apollo found is refused outright, not skipped: the sentence names the ways forward.
    const guarded = plan.find((entry) => entry.skip === apolloGuardSentence(entry.name));
    if (guarded?.skip) {
      throw new AppError(409, guarded.skip);
    }
    const related: AuditEntry[] = [];
    for (const entry of plan.filter((candidate) => candidate.skip === null)) {
      const id = insertRow(db, TABLE, now, {
        sequence_id: sequence.id,
        contact_id: entry.contactId,
        email: entry.email,
        enrolled_by: actor.id,
        deal_id: input.dealId,
        company_id: input.companyId,
        status: 'active',
        current_step: 1,
        next_send_at: now,
        started_at: now,
      });
      related.push(reload(db, TABLE, 'sequence_enrollment', id, null));
    }
    const enrolled = related.length;
    const skipped = plan.length - enrolled;
    const after = { id: sequence.id, version: sequence.version };
    return {
      recordType: 'sequence',
      recordId: sequence.id,
      before: after,
      after,
      result: { id: sequence.id, version: sequence.version, enrolled, skipped },
      related,
    };
  },
});

export const sequenceEnrollmentStop = defineCommand({
  schema: z.strictObject({
    id: idField,
    reason: z.enum(['unenrolled', 'bounced']).default('unenrolled'),
  }),
  roles: WRITERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) =>
    stopEnrollment(db, actor, now, ownEnrollment(db, actor, input.id), input.reason),
});

export const sequenceEnrollmentPause = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownEnrollment(db, actor, input.id);
    if (before.status !== 'active') {
      throw new AppError(409, 'Only an active enrollment can be paused');
    }
    updateRow(db, TABLE, before.id, now, { status: 'paused', pause_reason: 'manual' });
    return reload(db, TABLE, 'sequence_enrollment', before.id, before);
  },
});

/** The sender must still be able to send; the next step goes out when it is due. */
export const sequenceEnrollmentResume = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownEnrollment(db, actor, input.id);
    if (before.status !== 'paused' || before.pause_reason === 'review_send') {
      throw new AppError(
        409,
        'Only a paused enrollment can resume; a send to check needs "Resolve"',
      );
    }
    updateRow(db, TABLE, before.id, now, {
      status: 'active',
      pause_reason: null,
      next_send_at: before.next_send_at && before.next_send_at > now ? before.next_send_at : now,
    });
    return reload(db, TABLE, 'sequence_enrollment', before.id, before);
  },
});

export const sequenceEnrollmentCommands = {
  'sequence.enroll': sequenceEnroll,
  'sequenceEnrollment.stop': sequenceEnrollmentStop,
  'sequenceEnrollment.pause': sequenceEnrollmentPause,
  'sequenceEnrollment.resume': sequenceEnrollmentResume,
};
